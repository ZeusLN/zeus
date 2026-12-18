// Contract test for tools/regtest-rig: the app names the rig's scripts call
// over CDP, the setting values they write, and the rig's pure helpers. A
// PR that renames one of these app internals fails here instead of on the
// next device test.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');
const { bech32 } = require('bech32');

// Native and network dependencies of SettingsStore, as in
// stores/SettingsStore.test.ts; storage is an in-memory keychain
jest.mock('react-native-biometrics', () => ({ BiometryType: {} }));
jest.mock('react-native-blob-util', () => ({
    fs: { dirs: { LibraryDir: '/lib', DocumentDir: '/docs' } }
}));
jest.mock('react-native-encrypted-storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        clearCachedCalls: jest.fn(),
        initLNC: jest.fn(),
        connect: jest.fn(),
        isConnected: jest.fn()
    }
}));
jest.mock('../../utils/BiometricUtils', () => ({
    getSupportedBiometryType: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/MigrationUtils', () => ({
    keychainDesyncMigration: jest.fn().mockResolvedValue(undefined),
    keychainCloudSyncMigration: jest.fn().mockResolvedValue(undefined),
    purgeRescueKeyFiles: jest.fn().mockResolvedValue(undefined),
    purgeNodeConfigStagingFiles: jest.fn().mockResolvedValue(undefined),
    purgeChannelExportFiles: jest.fn().mockResolvedValue(undefined),
    checkLegacyExportFiles: jest.fn().mockResolvedValue(undefined),
    runSettingsMigrations: jest.fn().mockImplementation(async (s) => s),
    legacySettingsMigrations: jest.fn().mockResolvedValue({}),
    storageMigrationV2: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: {}
}));
jest.mock('../../stores/Stores', () => ({ settingsStore: { settings: {} } }));
jest.mock('../../utils/LdkNodeUtils', () => ({
    DEFAULT_SCORER_URL: 'https://scorer.default',
    DEFAULT_VSS_SERVER: '',
    getDefaultEsploraServer: jest.fn().mockReturnValue(''),
    getDefaultRgsServer: jest.fn().mockReturnValue('')
}));
jest.mock('../../storage', () => {
    const backing = {};
    return {
        _backing: backing,
        getItem: jest.fn(async (key) => backing[key] ?? false),
        setItem: jest.fn(async (key, value) => {
            backing[key] =
                typeof value === 'string' ? value : JSON.stringify(value);
            return true;
        }),
        removeItem: jest.fn(async (key) => {
            delete backing[key];
            return true;
        }),
        KEY_PREFIX: 'zeus:',
        getRawItem: jest.fn(async () => null)
    };
});

const { jitAmountMsat } = require('./lib/stub-lsp-amount');
const {
    default: SettingsStore,
    DEFAULT_VIEW_KEYS_POS,
    POS_CONF_PREF_KEYS,
    PosEnabled,
    STORAGE_KEY
} = require('../../stores/SettingsStore');
const { verifyWrappedInvoice } = require('../../utils/LspUtils');
const { createLnurlAuth } = require('./lib/lnurla-routes');
const { verifyLnurlAuthCallback } = require('../../utils/LnurlPayUtils');
const {
    ecdsaSignDERHex,
    getCompressedPublicKeyHex
} = require('../../utils/SigningUtils');
const { secp256k1 } = require('@noble/curves/secp256k1.js');

const StorageMock = jest.requireMock('../../storage');

const RIG = __dirname;
const ROOT = path.join(RIG, '..', '..');
const read = (p) => fs.readFileSync(path.join(RIG, p), 'utf8');
const zeusScript = read('bin/zeus');

// Loads lib/prelude.js the way cdp.js does, in a fresh context, with
// Z.S() returning the given stores.
const loadZ = (stores) => {
    const ctx = vm.createContext({ setTimeout });
    vm.runInContext(read('lib/prelude.js'), ctx);
    ctx.Z.S = () => stores;
    return ctx.Z;
};

// A real SettingsStore whose persisted settings are `stored` and whose
// in-memory settings have not been loaded, the state right after an app
// restart.
const unloadedSettingsStore = (stored) => {
    for (const key of Object.keys(StorageMock._backing)) {
        delete StorageMock._backing[key];
    }
    StorageMock._backing[STORAGE_KEY] = JSON.stringify(stored);
    const store = new SettingsStore();
    expect(store.settingsLoaded).toBe(false);
    return store;
};
const persisted = () => JSON.parse(StorageMock._backing[STORAGE_KEY]);

beforeEach(() => {
    // getSettings logs every load
    jest.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

describe('regtest rig: app internals it calls', () => {
    const sources = ['lib/prelude.js', 'lib/cdp.js', 'lib/nwc.js']
        .map(read)
        .concat(
            fs
                .readdirSync(path.join(RIG, 'bin'))
                .map((f) => read(path.join('bin', f)))
        )
        .join('\n');

    it('every module path passed to Z.mod/Z.def/Z.modId exists', () => {
        const paths = [
            ...sources.matchAll(/Z\.(?:mod|def|modId)\('([^']+)'\)/g)
        ]
            .map((m) => m[1])
            // usage examples in comments
            .filter((p) => !p.startsWith('path/'));
        expect(paths.length).toBeGreaterThan(0);
        for (const p of new Set(paths)) {
            expect([p, fs.existsSync(path.join(ROOT, p))]).toEqual([p, true]);
        }
    });

    const declares = (file, member) =>
        new RegExp(
            `^\\s*(@\\w+(\\([^)]*\\))?\\s+)*(public |private )?(async )?(get )?${member}\\b`,
            'm'
        ).test(fs.readFileSync(path.join(ROOT, file), 'utf8'));

    it.each([
        ['stores/SettingsStore.ts', 'settings'],
        ['stores/SettingsStore.ts', 'settingsLoaded'],
        ['stores/SettingsStore.ts', 'updateSettings'],
        ['stores/SettingsStore.ts', 'implementation'],
        ['stores/NodeInfoStore.ts', 'nodeInfo'],
        ['stores/BalanceStore.ts', 'lightningBalance'],
        ['stores/BalanceStore.ts', 'totalBlockchainBalance'],
        ['stores/CashuStore.ts', 'addMint'],
        ['stores/CashuStore.ts', 'createInvoice'],
        ['stores/CashuStore.ts', 'checkInvoicePaid'],
        ['stores/CashuStore.ts', 'mintUrls'],
        ['stores/CashuStore.ts', 'selectedMintUrl'],
        ['stores/CashuStore.ts', 'totalBalanceSats'],
        ['stores/InvoicesStore.ts', 'createUnifiedInvoice'],
        ['stores/NostrWalletConnectStore.ts', 'createConnection']
    ])('%s declares %s', (file, member) => {
        expect(declares(file, member)).toBe(true);
    });

    it('Stores.ts exports the stores the rig uses', () => {
        const stores = fs.readFileSync(
            path.join(ROOT, 'stores/Stores.ts'),
            'utf8'
        );
        for (const name of [
            'settingsStore',
            'nodeInfoStore',
            'balanceStore',
            'cashuStore',
            'invoicesStore',
            'nostrWalletConnectStore'
        ]) {
            expect([name, stores.includes(`export const ${name} =`)]).toEqual([
                name,
                true
            ]);
        }
    });

    it('LdkNodeUtils exports createLdkNodeWallet', () => {
        expect(
            declares('utils/LdkNodeUtils.ts', 'createLdkNodeWallet') ||
                /export async function createLdkNodeWallet\b/.test(
                    fs.readFileSync(
                        path.join(ROOT, 'utils/LdkNodeUtils.ts'),
                        'utf8'
                    )
                )
        ).toBe(true);
    });
});

describe('regtest rig: settings values bin/zeus writes', () => {
    const posLine = zeusScript
        .split('\n')
        .find((l) => l.includes('standalone) cdp'));
    const field = (name) => posLine.match(new RegExp(`${name}: '([^']+)'`))[1];

    it('pos standalone uses a POS tab name for defaultView', () => {
        expect(DEFAULT_VIEW_KEYS_POS.map((k) => k.value)).toContain(
            field('defaultView')
        );
    });

    it('pos standalone uses valid posEnabled and confirmation values', () => {
        expect(Object.values(PosEnabled)).toContain(field('posEnabled'));
        expect(POS_CONF_PREF_KEYS.map((k) => k.value)).toContain(
            field('confirmationPreference')
        );
    });
});

describe('regtest rig: Z.mergeSettings / Z.settings', () => {
    it('merges nested groups one level and keeps sibling fields', () => {
        const Z = loadZ({});
        expect(
            Z.mergeSettings(
                { pos: { posEnabled: 'disabled', disableTips: false } },
                { pos: { disableTips: true }, enableLSP: true }
            )
        ).toEqual({
            pos: { posEnabled: 'disabled', disableTips: true },
            enableLSP: true
        });
    });

    it('replaces arrays and primitives instead of merging them', () => {
        const Z = loadZ({});
        expect(
            Z.mergeSettings(
                { nodes: [{ a: 1 }], fiat: 'USD' },
                {
                    nodes: [],
                    fiat: 'EUR'
                }
            )
        ).toEqual({ nodes: [], fiat: 'EUR' });
    });

    it('merges against the stored settings, not the in-memory copy', async () => {
        const ss = unloadedSettingsStore({
            nodes: [{ nickname: 'alice' }],
            invoices: { memo: 'm', routeHints: true }
        });
        const Z = loadZ({ settingsStore: ss });
        await Z.settings({ invoices: { routeHints: false } });
        expect(persisted().nodes).toEqual([{ nickname: 'alice' }]);
        expect(persisted().invoices).toEqual({ memo: 'm', routeHints: false });
    });
});

describe('regtest rig: Z.upsertNodes / Z.upsertNode', () => {
    const LND_KEYS = { matchKeys: ['implementation', 'host', 'port'] };
    const lnd = (nickname, port, extra) => ({
        nickname,
        implementation: 'lnd',
        host: 'https://localhost',
        port,
        ...extra
    });

    it('replaces an existing node in place and keeps the selection', () => {
        const Z = loadZ({});
        const cur = {
            nodes: [lnd('alice', '24610'), lnd('bob', '24620')],
            selectedNode: 0
        };
        const r = Z.upsertNodes(
            cur,
            lnd('alice', '24610', { macaroonHex: 'new' }),
            LND_KEYS
        );
        expect(r.index).toBe(0);
        expect(r.patch.nodes.map((n) => n.nickname)).toEqual(['alice', 'bob']);
        expect(r.patch.nodes[0].macaroonHex).toBe('new');
        expect(r.patch).not.toHaveProperty('selectedNode');
    });

    it('matches ports given as numbers or strings', () => {
        const Z = loadZ({});
        const r = Z.upsertNodes(
            { nodes: [lnd('bob', 24620)] },
            lnd('bob', '24620'),
            LND_KEYS
        );
        expect(r.index).toBe(0);
        expect(r.patch.nodes).toHaveLength(1);
    });

    it('appends a new node and selects it only with select', () => {
        const Z = loadZ({});
        const cur = { nodes: [lnd('alice', '24610')], selectedNode: 0 };
        const plain = Z.upsertNodes(cur, lnd('carol', '24630'), LND_KEYS);
        expect(plain.index).toBe(1);
        expect(plain.patch).not.toHaveProperty('selectedNode');

        const selected = Z.upsertNodes(cur, lnd('carol', '24630'), {
            ...LND_KEYS,
            select: true
        });
        expect(selected.patch.selectedNode).toBe(1);
        // the stored settings object is not mutated
        expect(cur.nodes).toHaveLength(1);
    });

    it('always appends without matchKeys (LDK wallets)', () => {
        const Z = loadZ({});
        const ldk = { nickname: 'LDK', implementation: 'ldk-node' };
        const r = Z.upsertNodes({ nodes: [ldk] }, { ...ldk }, {});
        expect(r.index).toBe(1);
        expect(r.patch.nodes).toHaveLength(2);
    });

    it('keeps stored wallets when the in-memory settings are not loaded', async () => {
        const ldk = {
            nickname: 'LDK',
            implementation: 'ldk-node',
            ldkMnemonic: 'abandon'
        };
        const ss = unloadedSettingsStore({
            nodes: [ldk, lnd('alice', '24610')],
            selectedNode: 0
        });
        const Z = loadZ({ settingsStore: ss });
        const index = await Z.upsertNode(
            lnd('alice', '24610', { macaroonHex: 'new' }),
            LND_KEYS
        );
        expect(index).toBe(1);
        expect(persisted().nodes).toEqual([
            ldk,
            lnd('alice', '24610', { macaroonHex: 'new' })
        ]);
        expect(persisted().selectedNode).toBe(0);
    });
});

describe('regtest rig: bin/zeus invoices value parsing', () => {
    const filter = zeusScript.match(
        /jq -n --arg k "\$k" --arg v "\$v" '([^']+)'/
    )[1];
    let hasJq = true;
    try {
        execFileSync('jq', ['--version']);
    } catch (e) {
        hasJq = false;
    }
    const parse = (v) =>
        JSON.parse(
            execFileSync('jq', [
                '-cn',
                '--arg',
                'k',
                'k',
                '--arg',
                'v',
                v,
                filter
            ]).toString()
        ).k;

    (hasJq ? it : it.skip).each([
        ['false', false],
        ['true', true],
        ['null', null],
        ['0', 0],
        ['3600', 3600],
        ['lightning', 'lightning'],
        ['"quoted"', 'quoted']
    ])('%s -> %p', (input, expected) => {
        expect(parse(input)).toEqual(expected);
    });
});

describe('regtest rig: stub LSP wrapped-invoice amount', () => {
    // INNER fixture from utils/LspUtils.test.ts. Only the amount in the
    // human-readable part changes; verifyWrappedInvoice does not check the
    // signature, so re-encoding the checksum is enough.
    const BASE =
        'lnbc990u1pj48ugqpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygsdqgd9hxuetjxqyz5vqcqpj9qypqsqdf53ayr0meh6f8uxhzpz4wzlt3kss4uzw49w968dcsaudvndkk8zk076rgp0ygfxvwqzdf4d4agpwxrrsm2cahg6rj0j5lfct8spz2gqtdet4r';
    // 1 msat = 10 pico-BTC
    const withMsat = (msat) =>
        bech32.encode(`lnbc${msat}0p`, bech32.decode(BASE, 2000).words, 2000);

    const INNER_MSAT = '1000500';

    it('adds the fee in msat', () => {
        expect(jitAmountMsat('1000500', 3000500)).toBe('4001000');
        expect(jitAmountMsat('1000500', null)).toBe('1000500');
    });

    it('passes verification for an msat inner invoice with no fee', () => {
        const wrapped = withMsat(jitAmountMsat(INNER_MSAT, 0));
        expect(verifyWrappedInvoice(withMsat(INNER_MSAT), wrapped, 0)).toEqual({
            valid: true
        });
    });

    it('passes verification for an msat inner invoice with a fee', () => {
        const feeMsat = 3000500;
        const wrapped = withMsat(jitAmountMsat(INNER_MSAT, feeMsat));
        expect(
            verifyWrappedInvoice(
                withMsat(INNER_MSAT),
                wrapped,
                Math.floor(feeMsat / 1000)
            )
        ).toEqual({ valid: true });
    });

    it('the old whole-sat sum fails for an msat inner invoice', () => {
        // num_satoshis + floor(fee / 1000) with no fee: 1000 sat < 1000.5
        expect(
            verifyWrappedInvoice(withMsat(INNER_MSAT), withMsat('1000000'), 0)
        ).toEqual({ valid: false, error: 'amount_mismatch' });
    });
});

describe('regtest rig: bin/up against a fake docker', () => {
    // each bin/up run takes about a second
    jest.setTimeout(30000);
    const os = require('os');
    const hasTools = ['jq', 'shasum', 'xxd'].every((t) => {
        try {
            execFileSync('sh', ['-c', `command -v ${t}`]);
            return true;
        } catch (e) {
            return false;
        }
    });
    const maybe = hasTools ? it : it.skip;

    let dir;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-up-'));
        fs.mkdirSync(path.join(dir, 'state/tls/alice'), { recursive: true });
        // present so bin/up skips bin/ca
        fs.writeFileSync(path.join(dir, 'state/tls/alice/tls.cert'), '');
        fs.writeFileSync(path.join(dir, 'rig.env'), '');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    // A funded stack: no funding needed, bob's channels as given
    const up = (channels, env = {}) => {
        const statePath = path.join(dir, 'docker.json');
        if (channels) {
            fs.writeFileSync(
                statePath,
                JSON.stringify({
                    blocks: 200,
                    utxos: { alice: 2, bob: 4, carol: 2 },
                    active: { bob: channels.active },
                    pending: { bob: channels.pending }
                })
            );
        }
        const logPath = path.join(dir, 'docker.log');
        fs.writeFileSync(logPath, '');
        execFileSync('bash', [path.join(RIG, 'bin/up')], {
            env: {
                ...process.env,
                PATH: `${path.join(RIG, 'test-fixtures')}:${process.env.PATH}`,
                RIG_ENV: path.join(dir, 'rig.env'),
                RIG_STATE: path.join(dir, 'state'),
                RIG_NAME: 'zrigtest',
                PROFILES: '',
                FAKE_DOCKER_STATE: statePath,
                FAKE_DOCKER_LOG: logPath,
                ...env
            },
            stdio: 'pipe'
        });
        return fs
            .readFileSync(logPath, 'utf8')
            .trim()
            .split('\n')
            .map((l) => JSON.parse(l));
    };
    const BOTH_ACTIVE = { active: ['alicepk', 'carolpk'], pending: [] };
    const has = (calls, ...parts) =>
        calls.some((c) => parts.every((p) => c.includes(p)));
    const mined = (calls) => has(calls, 'generatetoaddress');
    const opened = (calls, pk) =>
        calls.some((c) => c.includes('openchannel') && c.includes(pk));
    const mintRestarted = (calls) => has(calls, 'restart', 'mint');
    const mintWaited = (calls) =>
        calls.some(
            (c) =>
                c[0] === 'compose' &&
                c.includes('--wait') &&
                c.at(-1) === 'mint'
        );

    maybe('mines for a channel a previous run left pending', () => {
        const calls = up({ active: ['carolpk'], pending: ['alicepk'] });
        expect(opened(calls, 'alicepk')).toBe(false);
        expect(opened(calls, 'carolpk')).toBe(false);
        expect(mined(calls)).toBe(true);
    });

    maybe('opens only the missing channel next to a pending one', () => {
        const calls = up({ active: [], pending: ['alicepk'] });
        expect(opened(calls, 'alicepk')).toBe(false);
        expect(opened(calls, 'carolpk')).toBe(true);
        expect(mined(calls)).toBe(true);
    });

    maybe('does not mine when both channels are active', () => {
        const calls = up(BOTH_ACTIVE);
        expect(mined(calls)).toBe(false);
        expect(calls.some((c) => c.includes('openchannel'))).toBe(false);
    });

    maybe('restarts the mint only when its config changed', () => {
        const cashu = { PROFILES: 'cashu', MINT_MAX_DELAY: '3' };
        // first run records the config the new container started with
        let calls = up(BOTH_ACTIVE, cashu);
        expect(mintRestarted(calls)).toBe(false);

        calls = up(null, cashu);
        expect(mintRestarted(calls)).toBe(false);

        calls = up(null, { ...cashu, MINT_MAX_DELAY: '9' });
        expect(mintRestarted(calls)).toBe(true);
        expect(mintWaited(calls)).toBe(true);

        calls = up(null, { ...cashu, MINT_MAX_DELAY: '9' });
        expect(mintRestarted(calls)).toBe(false);
    });

    maybe('a run without cashu does not hide a mint config change', () => {
        const cashu = { PROFILES: 'cashu', MINT_MAX_DELAY: '3' };
        up(BOTH_ACTIVE, cashu);

        let calls = up(null, { PROFILES: '', MINT_MAX_DELAY: '9' });
        expect(mintRestarted(calls)).toBe(false);

        calls = up(null, { ...cashu, MINT_MAX_DELAY: '9' });
        expect(mintRestarted(calls)).toBe(true);
    });
});

// These tests fake Git Bash (uname, cygpath, netstat) on a POSIX host and
// compare Node paths with what bash prints, so they do not run on Windows,
// where paths, PATH separators and symlinks differ. The scripts themselves
// are checked on Windows by hand.
const describePosix = process.platform === 'win32' ? describe.skip : describe;

describePosix('regtest rig: Windows (Git Bash) handling', () => {
    const os = require('os');
    const which = (t) => {
        try {
            return execFileSync('sh', ['-c', `command -v ${t}`])
                .toString()
                .trim();
        } catch (e) {
            return null;
        }
    };
    const BASH = which('bash');
    const maybe = which('jq') ? it : it.skip;

    let dir, fakeBin;
    beforeEach(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rig-win-'));
        fakeBin = path.join(dir, 'bin');
        fs.mkdirSync(fakeBin);
        fs.writeFileSync(path.join(dir, 'rig.env'), '');
    });
    afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

    const fake = (name, body) =>
        fs.writeFileSync(path.join(fakeBin, name), `#!/bin/sh\n${body}\n`, {
            mode: 0o755
        });
    // uname -s prints `system`; cygpath logs its arguments and returns the
    // path unchanged, so converted paths stay usable on this host
    const fakeHost = (system) => {
        fake('uname', `echo ${system}`);
        fake('cygpath', 'echo "$@" >>"$FAKE_CYGPATH_LOG"; echo "$2"');
    };
    const cygpathCalls = () => {
        const f = path.join(dir, 'cygpath.log');
        return fs.existsSync(f)
            ? fs.readFileSync(f, 'utf8').trim().split('\n')
            : [];
    };
    const rigEnv = (extra = {}) => {
        const env = {
            ...process.env,
            PATH: `${fakeBin}:${process.env.PATH}`,
            RIG_ENV: path.join(dir, 'rig.env'),
            RIG_STATE: path.join(dir, 'state'),
            RIG_NAME: 'zrigtest',
            FAKE_CYGPATH_LOG: path.join(dir, 'cygpath.log'),
            ...extra
        };
        for (const k of Object.keys(env)) {
            if (env[k] === undefined) delete env[k];
        }
        return env;
    };
    // sources env.sh and prints the named variables, one per line
    const sourceEnv = (vars, extra) =>
        execFileSync(
            BASH,
            [
                '-c',
                `. "$1/env.sh"; for v in ${vars.join(
                    ' '
                )}; do printf '%s\\n' "\${!v:-}"; done`,
                '_',
                RIG
            ],
            { env: rigEnv(extra) }
        )
            .toString()
            .split('\n')
            .slice(0, vars.length);

    // an SDK dir with the Windows avdmanager.bat
    const windowsSdk = () => {
        const sdk = path.join(dir, 'sdk');
        const b = path.join(sdk, 'cmdline-tools/latest/bin');
        fs.mkdirSync(b, { recursive: true });
        fs.writeFileSync(path.join(b, 'avdmanager.bat'), '');
        return sdk;
    };
    const EXCL = [
        '/CN=',
        '/data',
        '/home',
        '/tls',
        '/sdcard',
        '--tlscertpath=',
        '--macaroonpath='
    ];

    it('on Git Bash: avdmanager.bat, path exclusions, C:/ host paths', () => {
        fakeHost('MINGW64_NT-10.0-26100');
        const sdk = windowsSdk();
        const [avdmanager, excl, win, zeusDir] = sourceEnv(
            ['AVDMANAGER', 'MSYS2_ARG_CONV_EXCL', 'RIG_WINDOWS', 'ZEUS_DIR'],
            {
                ANDROID_HOME: sdk,
                MSYS2_ARG_CONV_EXCL: 'mine',
                ZEUS_DIR: undefined
            }
        );
        expect(avdmanager).toBe(
            path.join(sdk, 'cmdline-tools/latest/bin/avdmanager.bat')
        );
        expect(win).toBe('1');
        // appended to the user's own list
        expect(excl.split(';')).toEqual(['mine', ...EXCL]);
        // RIG_DIR, ZEUS_DIR and the state dir all go through cygpath -m
        const calls = cygpathCalls();
        expect(calls).toContain(`-m ${RIG}`);
        expect(calls).toContain(`-m ${zeusDir}`);
        expect(calls).toContain(`-m ${path.join(dir, 'state')}`);
    });

    it('on Git Bash: ANDROID_HOME defaults to %LOCALAPPDATA%/Android/Sdk', () => {
        fakeHost('MSYS_NT-10.0-26100');
        const [androidHome] = sourceEnv(['ANDROID_HOME'], {
            ANDROID_HOME: undefined,
            ANDROID_SDK_ROOT: undefined,
            LOCALAPPDATA: path.join(dir, 'appdata')
        });
        expect(androidHome).toBe(path.join(dir, 'appdata/Android/Sdk'));
    });

    it('on macOS: no .bat, no exclusions, no cygpath', () => {
        fakeHost('Darwin');
        const sdk = windowsSdk();
        const [avdmanager, excl, win] = sourceEnv(
            ['AVDMANAGER', 'MSYS2_ARG_CONV_EXCL', 'RIG_WINDOWS'],
            { ANDROID_HOME: sdk, MSYS2_ARG_CONV_EXCL: undefined }
        );
        expect(avdmanager).toBe(
            path.join(sdk, 'cmdline-tools/latest/bin/avdmanager')
        );
        expect(excl).toBe('');
        expect(win).toBe('0');
        expect(cygpathCalls()).toEqual([]);
    });

    maybe(
        'bin/metro start runs react-native/cli.js with a resolved projectRoot',
        () => {
            const zeus = path.join(dir, 'zeus');
            fs.mkdirSync(path.join(zeus, 'node_modules'), { recursive: true });
            fs.writeFileSync(
                path.join(zeus, 'metro.config.js'),
                'module.exports = { resolver: {} };\n'
            );
            const nodeLog = path.join(dir, 'node.log');
            // node records its argv; curl (the /status probe) succeeds once
            // node has started
            fake('node', `printf '%s\\n' "$@" >"${nodeLog}"`);
            fake('curl', `[ -s "${nodeLog}" ]`);
            execFileSync(BASH, [path.join(RIG, 'bin/metro'), 'start'], {
                // "/." stands in for a root that path.resolve rewrites (on
                // Windows, C:/... to C:\...)
                env: rigEnv({
                    ZEUS_DIR: `${zeus}/.`,
                    METRO_PORT: String(40000 + Math.floor(Math.random() * 9000))
                }),
                stdio: 'pipe'
            });
            const argv = fs.readFileSync(nodeLog, 'utf8').trim().split('\n');
            expect(path.resolve(argv[0])).toBe(
                path.join(zeus, 'node_modules/react-native/cli.js')
            );
            expect(argv[1]).toBe('start');
            const cfgPath = path.join(dir, 'state/metro.config.js');
            expect(argv[argv.indexOf('--config') + 1]).toBe(cfgPath);
            const cfg = require(cfgPath);
            expect(cfg.projectRoot).toBe(zeus);
            expect(cfg.resolver.useWatchman).toBe(false);
        }
    );

    const portListening = (port, env) => {
        try {
            execFileSync(
                BASH,
                [
                    '-c',
                    '. "$1/lib/common.sh"; port_listening "$2"',
                    '_',
                    RIG,
                    String(port)
                ],
                { env, stdio: 'pipe' }
            );
            return true;
        } catch (e) {
            return false;
        }
    };

    (which('lsof') ? it : it.skip)('port_listening with lsof', async () => {
        const server = require('net').createServer();
        await new Promise((r) => server.listen(0, '127.0.0.1', r));
        const { port } = server.address();
        let open;
        try {
            open = portListening(port, process.env);
        } finally {
            await new Promise((r) => server.close(r));
        }
        expect(open).toBe(true);
        expect(portListening(port, process.env)).toBe(false);
    });

    // Git Bash: no lsof on PATH; netstat -an in the Windows format, with
    // the State column in English or translated
    const NETSTAT = {
        english: `
Active Connections

  Proto  Local Address          Foreign Address        State
  TCP    0.0.0.0:135            0.0.0.0:0              LISTENING
  TCP    127.0.0.1:24690        0.0.0.0:0              LISTENING
  TCP    127.0.0.1:24611        127.0.0.1:5137         ESTABLISHED
  TCP    [::]:15640             [::]:0                 LISTENING
  UDP    0.0.0.0:5640           *:*
`,
        german: `
Aktive Verbindungen

  Proto  Lokale Adresse         Remoteadresse          Status
  TCP    0.0.0.0:135            0.0.0.0:0              ABHÖREN
  TCP    127.0.0.1:24690        0.0.0.0:0              ABHÖREN
  TCP    127.0.0.1:24611        127.0.0.1:5137         HERGESTELLT
  TCP    [::]:15640             [::]:0                 ABHÖREN
  UDP    0.0.0.0:5640           *:*
`
    };
    it.each(Object.keys(NETSTAT))(
        'port_listening with Windows netstat only (%s)',
        (lang) => {
            fake('netstat', `cat <<'EOF'${NETSTAT[lang]}EOF`);
            fs.symlinkSync(which('grep'), path.join(fakeBin, 'grep'));
            fs.symlinkSync(which('cat'), path.join(fakeBin, 'cat'));
            const env = { PATH: fakeBin };
            expect(portListening(24690, env)).toBe(true);
            expect(portListening(135, env)).toBe(true);
            expect(portListening(15640, env)).toBe(true);
            // both ends of a connection that does not listen
            expect(portListening(24611, env)).toBe(false);
            expect(portListening(5137, env)).toBe(false);
            // UDP only
            expect(portListening(5640, env)).toBe(false);
            // a suffix of a listening port
            expect(portListening(4690, env)).toBe(false);
        }
    );
});

describe('regtest rig: LNURL-auth service', () => {
    const ORIGIN = 'https://auth.lvh.me:24681';
    const newService = () =>
        createLnurlAuth({
            origin: ORIGIN,
            now: () => '2026-01-01T00:00:00.000Z',
            encodeLnurl: (u) =>
                bech32
                    .encode('lnurl', bech32.toWords(Buffer.from(u)), 2000)
                    .toUpperCase(),
            // same verifier as lib/lnurla.js
            verify: (sigHex, k1Hex, keyHex) =>
                secp256k1.verify(
                    Buffer.from(sigHex, 'hex'),
                    Buffer.from(k1Hex, 'hex'),
                    Buffer.from(keyHex, 'hex'),
                    { prehash: false, format: 'der', lowS: false }
                )
        });
    const linkingKey = new Uint8Array(32).fill(7);
    // what views/LnurlAuth.tsx sends: the linking key and a DER signature of
    // k1, from the app's own signing helpers
    const appCallback = (k1, priv = linkingKey) =>
        new URLSearchParams({
            tag: 'login',
            k1,
            key: getCompressedPublicKeyHex(priv),
            sig: ecdsaSignDERHex(Buffer.from(k1, 'hex'), priv)
        });

    it('issues a bech32 login link with a fresh 32-byte k1', () => {
        const service = newService();
        const { lnurl, url, k1 } = service.make();
        const decoded = Buffer.from(
            bech32.fromWords(bech32.decode(lnurl, 2000).words)
        ).toString();

        expect(decoded).toBe(url);
        expect(k1).toMatch(/^[0-9a-f]{64}$/);
        expect(url).toBe(`${ORIGIN}/login?tag=login&k1=${k1}&action=login`);
        expect(service.make().k1).not.toBe(k1);
    });

    it('uses a host the app accepts for LNURL-auth', () => {
        const { url } = newService().make();
        expect(verifyLnurlAuthCallback(url, 'auth.lvh.me')).toEqual({
            ok: true
        });
        // why the service is not on localhost like the LNURL-withdraw stub
        const local = url.replace('auth.lvh.me', 'localhost');
        expect(verifyLnurlAuthCallback(local, 'localhost').ok).toBe(false);
    });

    it('accepts a login signed by the app and records the key', () => {
        const service = newService();
        const { k1 } = service.make();

        expect(service.callback(appCallback(k1))).toEqual({ status: 'OK' });
        expect(service.logins()).toEqual([
            {
                at: '2026-01-01T00:00:00.000Z',
                action: 'login',
                k1,
                key: getCompressedPublicKeyHex(linkingKey)
            }
        ]);
    });

    it('accepts each k1 once', () => {
        const service = newService();
        const { k1 } = service.make();
        service.callback(appCallback(k1));

        expect(service.callback(appCallback(k1))).toEqual({
            status: 'ERROR',
            reason: 'unknown or already used k1'
        });
    });

    it('rejects a signature that is not by the given key', () => {
        const service = newService();
        const { k1 } = service.make();
        const query = appCallback(k1);
        query.set('key', getCompressedPublicKeyHex(new Uint8Array(32).fill(9)));

        expect(service.callback(query).status).toBe('ERROR');
        expect(service.logins()).toEqual([]);
    });

    it('rejects an unknown k1 and malformed key or sig', () => {
        const service = newService();
        const { k1 } = service.make();

        expect(service.callback(appCallback('ab'.repeat(32))).status).toBe(
            'ERROR'
        );
        const badKey = appCallback(k1);
        badKey.set('key', 'deadbeef');
        expect(service.callback(badKey).reason).toMatch(
            /compressed public key/
        );
        const badSig = appCallback(k1);
        badSig.set('sig', 'not-hex');
        expect(service.callback(badSig).reason).toMatch(/DER signature/);
    });
});
