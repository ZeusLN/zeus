// Regression coverage for the updateSettings lost-update race (KEY-006
// review follow-up): updateSettings is a read-merge-write against the
// persisted settings blob, so two concurrent callers could each read the
// same snapshot and the later write would clobber the earlier one. The
// worst case is a background settings write straddling a wallet deletion:
// its stale snapshot still contains the deleted node, so committing it
// resurrects the node config, seed phrase and wallet password included,
// after the wallet's keychain material and data directories are gone.
// updateSettings now serializes updates through an internal queue and
// accepts a functional updater so deletion computes the new nodes array
// inside the critical section.

jest.mock('react-native-biometrics', () => ({ BiometryType: {} }));
const mockKeychainSurvivedReinstall = jest.fn(async () => false);
jest.mock('../utils/KeychainReinstallUtils', () => ({
    keychainSurvivedReinstall: () => mockKeychainSurvivedReinstall()
}));
jest.mock('react-native-blob-util', () => ({
    fs: {
        dirs: { LibraryDir: '/lib', DocumentDir: '/docs' }
    }
}));
jest.mock('react-native-encrypted-storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined)
}));

jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        clearCachedCalls: jest.fn(),
        initLNC: jest.fn(),
        connect: jest.fn(),
        isConnected: jest.fn()
    }
}));
jest.mock('../utils/BiometricUtils', () => ({
    getSupportedBiometryType: jest.fn().mockResolvedValue(undefined),
    createBiometryKey: jest.fn(),
    deleteBiometryKey: jest.fn(),
    verifyBiometry: jest.fn()
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/MigrationUtils', () => ({
    keychainDesyncMigration: jest.fn().mockResolvedValue(undefined),
    keychainCloudSyncMigration: jest.fn().mockResolvedValue(undefined),
    purgeRescueKeyFiles: jest.fn().mockResolvedValue(undefined),
    purgeNodeConfigStagingFiles: jest.fn().mockResolvedValue(undefined),
    purgeChannelExportFiles: jest.fn().mockResolvedValue(undefined),
    retireWalletSeedRescueKey: jest.fn().mockResolvedValue(undefined),
    // getSettings adopts the return value (the queue's authoritative
    // object when consolidation routes through updateSettings), so the
    // stub must hand the settings back rather than resolve undefined
    runSettingsMigrations: jest
        .fn()
        .mockImplementation(async (settings: any) => settings),
    // adopted the same way as runSettingsMigrations
    migrateLockCredentialsToVerifiers: jest
        .fn()
        .mockImplementation(async (settings: any) => settings),
    restampKeychainAccessibility: jest
        .fn()
        .mockImplementation(async (settings: any) => settings),
    migrateScbBackupFormat: jest.fn().mockResolvedValue(undefined),
    legacySettingsMigrations: jest.fn().mockResolvedValue({}),
    storageMigrationV2: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: {}
}));
// utils/ThemeUtils reads the selected theme from the settingsStore
// singleton; a stand-in keeps the real Stores graph out of this suite
jest.mock('./Stores', () => ({
    settingsStore: { settings: {} }
}));
jest.mock('../utils/LdkNodeUtils', () => ({
    DEFAULT_SCORER_URL: 'https://scorer.default',
    DEFAULT_VSS_SERVER: '',
    getDefaultEsploraServer: jest.fn().mockReturnValue(''),
    getDefaultRgsServer: jest.fn().mockReturnValue('')
}));

// In-memory keychain-backed storage: getItem returns the persisted string
// or false, setItem stringifies objects, matching storage/index.ts. Every
// call resolves through the microtask queue, so unserialized concurrent
// read-merge-write cycles genuinely interleave (both reads complete before
// either write) and the lost update reproduces without the queue.
jest.mock('../storage', () => {
    const backing: Record<string, string> = {};
    return {
        _backing: backing,
        getItem: jest.fn(async (key: string) => backing[key] ?? false),
        setItem: jest.fn(async (key: string, value: any) => {
            backing[key] =
                typeof value === 'string' ? value : JSON.stringify(value);
            return true;
        }),
        removeItem: jest.fn(async (key: string) => {
            delete backing[key];
            return true;
        }),
        KEY_PREFIX: 'zeus:',
        getRawItem: jest.fn(async () => null)
    };
});

import { reaction } from 'mobx';

import SettingsStore, {
    DEFAULT_SETTINGS,
    PosEnabled,
    DEFAULT_LSP_MAINNET,
    DEFAULT_LSP_MUTINYNET,
    DEFAULT_LSP_TESTNET,
    DEFAULT_LSPS1_HOST_MAINNET,
    DEFAULT_LSPS1_HOST_MUTINYNET,
    DEFAULT_LSPS1_HOST_TESTNET,
    DEFAULT_LSPS1_PUBKEY_MAINNET,
    DEFAULT_LSPS1_PUBKEY_MUTINYNET,
    DEFAULT_LSPS1_PUBKEY_TESTNET,
    DEFAULT_LSPS1_REST_MAINNET,
    DEFAULT_LSPS1_REST_MUTINYNET,
    DEFAULT_LSPS1_REST_TESTNET,
    DEFAULT_THEME,
    RETIRED_THEMES,
    SETTINGS_WRITE_DEBOUNCE_MS,
    STORAGE_KEY,
    THEME_KEYS,
    getLspConfigForNetwork,
    getTrustedZeroConfPeers,
    isOlympusPeer
} from './SettingsStore';
import { themeColor } from '../utils/ThemeUtils';
import isEqual from 'lodash/isEqual';

const StorageMock: any = jest.requireMock('../storage');
const MigrationsUtils: any = jest.requireMock('../utils/MigrationUtils');
const BiometricMock: any = jest.requireMock('../utils/BiometricUtils');

const seedSettings = (settings: any) => {
    StorageMock._backing[STORAGE_KEY] = JSON.stringify(settings);
};

const persistedSettings = () => JSON.parse(StorageMock._backing[STORAGE_KEY]);

let logSpy: jest.SpyInstance;
let warnSpy: jest.SpyInstance;
let errorSpy: jest.SpyInstance;

beforeEach(() => {
    for (const key of Object.keys(StorageMock._backing)) {
        delete StorageMock._backing[key];
    }
    logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    warnSpy = jest.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    // getSettings swallows load failures (console.error, then falls
    // through with defaults), which has repeatedly let a stale
    // MigrationUtils mock pass this suite without ever completing the
    // load path; fail loudly instead
    expect(
        errorSpy.mock.calls.filter(
            ([message]) => message === 'Could not load settings'
        )
    ).toEqual([]);
    errorSpy.mockRestore();
    warnSpy.mockRestore();
    logSpy.mockRestore();
});

describe('SettingsStore DEFAULT_SETTINGS', () => {
    // Object-valued top-level groups DEFAULT_SETTINGS is expected to have.
    // MigrationUtils.test.ts hand-copies these groups into its own mock, so
    // a group added here without updating that mock would go unexercised by
    // the migration backfill tests. Pin the list so that drift fails CI.
    const EXPECTED_GROUP_KEYS = [
        'privacy',
        'display',
        'pos',
        'payments',
        'invoices',
        'channels',
        'swaps',
        'lightningAddress',
        'bolt12Address',
        'ecash',
        'networking'
    ];

    it('has exactly the expected object-valued top-level groups', () => {
        const groupKeys = Object.keys(DEFAULT_SETTINGS).filter((key) => {
            const value = (DEFAULT_SETTINGS as any)[key];
            return (
                value !== null &&
                typeof value === 'object' &&
                !Array.isArray(value)
            );
        });
        expect(groupKeys.sort()).toEqual([...EXPECTED_GROUP_KEYS].sort());
    });

    it('initializes settings equal to DEFAULT_SETTINGS', () => {
        const store = new SettingsStore();
        // supportedBiometryType is set to `undefined` in the DEFAULT_SETTINGS
        // literal, which JSON.parse(JSON.stringify(...)) drops entirely from
        // the clone; toEqual treats an absent key the same as an undefined
        // one, so this still holds.
        expect(store.settings).toEqual(DEFAULT_SETTINGS);
    });

    it('does not let mutating a store instance affect the shared default', () => {
        const store = new SettingsStore();
        store.settings.privacy.lurkerMode = true;
        expect(DEFAULT_SETTINGS.privacy.lurkerMode).toBe(false);

        const otherStore = new SettingsStore();
        expect(otherStore.settings.privacy.lurkerMode).toBe(false);
    });

    it('does not request simple taproot channels from the LSP', () => {
        // a simple taproot channel's funding output is P2TR, which shows
        // its key on chain while the channel is open
        expect(DEFAULT_SETTINGS.requestSimpleTaproot).toBe(false);
    });
});

// The native LNC dial retries on its own until it connects and cannot be
// cancelled, so connect() must not init or dial a second time when its
// budget runs out: a second client on the same mailbox session evicts the
// first, and neither connects until the app restarts.
describe('SettingsStore.connect (LNC)', () => {
    const BackendUtilsMock: any = jest.requireMock(
        '../utils/BackendUtils'
    ).default;

    beforeEach(() => {
        jest.useFakeTimers();
        BackendUtilsMock.initLNC.mockReset().mockResolvedValue(undefined);
        BackendUtilsMock.connect.mockReset().mockResolvedValue(undefined);
        BackendUtilsMock.isConnected.mockReset().mockResolvedValue(false);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    const settle = async (ms: number) => {
        await jest.advanceTimersByTimeAsync(ms);
    };

    it('resolves once the session is up', async () => {
        const store = new SettingsStore();
        BackendUtilsMock.isConnected
            .mockResolvedValueOnce(false)
            .mockResolvedValueOnce(true);

        const result = store.connect();
        await settle(1000);

        expect(await result).toBeUndefined();
        expect(store.error).toBe(false);
        expect(store.loading).toBe(false);
    });

    it.each([true, false])(
        'does not publish a stale dial result (connected: %s)',
        async (connected) => {
            const store = new SettingsStore();
            store.pairingPhrase = 'phrase-a';
            const result = store.connect();
            await settle(0);
            store.pairingPhrase = 'phrase-b';
            store.setConnectingStatus(true);
            store.errorMsg = 'new wallet state';
            BackendUtilsMock.isConnected.mockResolvedValue(connected);
            await settle(61000);
            await result;
            expect(store.errorMsg).toBe('new wallet state');
            expect(store.error).toBe(false);
            expect(store.loading).toBe(true);
            expect(store.connecting).toBe(true);
        }
    );

    it('reports a timeout without dialing again', async () => {
        const store = new SettingsStore();

        const result = store.connect();
        await settle(61000);

        expect(await result).toBe('stores.SettingsStore.lncConnectError');
        expect(store.error).toBe(true);
        expect(store.loading).toBe(false);
        expect(BackendUtilsMock.initLNC).toHaveBeenCalledTimes(1);
        expect(BackendUtilsMock.connect).toHaveBeenCalledTimes(1);
    });

    it.each(['implementation', 'mailbox', 'selection', 'reconnect'])(
        'invalidates an LNC owner when %s changes',
        async (change) => {
            const store = new SettingsStore();
            store.implementation = 'lightning-node-connect';
            const isCurrent = store.getConnectionGuard();
            expect(isCurrent()).toBe(true);
            if (change === 'implementation') store.implementation = 'lnd';
            if (change === 'mailbox') store.customMailboxServer = 'other:443';
            if (change === 'selection') store.settings.selectedNode = 3;
            if (change === 'reconnect') store.setConnectingStatus(true);
            expect(isCurrent()).toBe(false);
        }
    );

    it('ignores a selection change when asked to, but not a reconnect', () => {
        const store = new SettingsStore();
        store.settings.selectedNode = 2;
        const isCurrent = store.getConnectionGuard({
            ignoreSelectedNode: true
        });

        store.settings.selectedNode = 1;
        expect(isCurrent()).toBe(true);

        store.setConnectingStatus(true);
        expect(isCurrent()).toBe(false);
    });

    it('does not connect a new backend after selection changes during initialization', async () => {
        const store = new SettingsStore();
        BackendUtilsMock.initLNC.mockImplementation(async () => {
            store.implementation = 'lnd';
            store.setConnectingStatus(true);
        });
        await store.connect();
        expect(BackendUtilsMock.connect).not.toHaveBeenCalled();
        expect(store.loading).toBe(true);
    });

    it('ignores a connection probe that finishes after selection changes', async () => {
        const store = new SettingsStore();
        let finish!: (connected: boolean) => void;
        BackendUtilsMock.isConnected.mockImplementation(
            () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        );
        const pending = store.connect();
        await settle(500);
        store.setConnectingStatus(true);
        store.errorMsg = 'new wallet state';
        finish(true);
        await pending;
        expect(store.errorMsg).toBe('new wallet state');
        expect(store.loading).toBe(true);
    });

    it('waits the full minute before giving up', async () => {
        const store = new SettingsStore();
        let done = false;
        store.connect().then(() => (done = true));

        await settle(59000);
        expect(done).toBe(false);
        await settle(2000);
        expect(done).toBe(true);
    });

    it('returns a dial rejection without waiting', async () => {
        const store = new SettingsStore();
        BackendUtilsMock.connect.mockResolvedValue('invalid mailbox');

        expect(await store.connect()).toBe('invalid mailbox');
        expect(store.errorMsg).toBe('invalid mailbox');
        expect(BackendUtilsMock.isConnected).not.toHaveBeenCalled();
    });

    it('surfaces an initLNC failure as the error', async () => {
        const store = new SettingsStore();
        BackendUtilsMock.initLNC.mockRejectedValue(
            new Error('keychain read failed')
        );

        expect(await store.connect()).toBe('keychain read failed');
        expect(store.error).toBe(true);
        expect(BackendUtilsMock.connect).not.toHaveBeenCalled();
    });

    it('clears a timeout error once the session comes up later', async () => {
        const store = new SettingsStore();

        const result = store.connect();
        await settle(61000);
        await result;
        expect(store.error).toBe(true);

        store.clearConnectError();

        expect(store.error).toBe(false);
        expect(store.errorMsg).toBe('');
        expect(BackendUtilsMock.connect).toHaveBeenCalledTimes(1);
    });
});

// The error screen's retry calls setConnectingStatus(true) while an earlier
// fetchData may still be running, so a reconnect must clear the error and
// free the lock, and the earlier run must not free the retry's lock.
describe('SettingsStore reconnect and fetch lock', () => {
    const BackendUtilsMock: any = jest.requireMock(
        '../utils/BackendUtils'
    ).default;

    beforeEach(() => {
        BackendUtilsMock.clearCachedCalls.mockReset();
    });

    it('does not hand out the lock twice', () => {
        const store = new SettingsStore();

        expect(store.acquireFetchLock()).not.toBeNull();
        expect(store.acquireFetchLock()).toBeNull();
    });

    it('frees the lock for the owner', () => {
        const store = new SettingsStore();
        const seq = store.acquireFetchLock()!;

        store.releaseFetchLock(seq);

        expect(store.fetchLock).toBe(false);
        expect(store.acquireFetchLock()).not.toBeNull();
    });

    it('clears the connect error and cached calls on reconnect', () => {
        const store = new SettingsStore();
        store.error = true;
        store.errorMsg = 'connection refused';
        store.lndFolderMissing = true;

        store.setConnectingStatus(true);

        expect(store.connecting).toBe(true);
        expect(store.error).toBe(false);
        expect(store.errorMsg).toBe('');
        expect(store.lndFolderMissing).toBe(false);
        expect(BackendUtilsMock.clearCachedCalls).toHaveBeenCalledTimes(1);
    });

    it('frees a held lock on reconnect', () => {
        const store = new SettingsStore();
        store.acquireFetchLock();

        store.setConnectingStatus(true);

        expect(store.fetchLock).toBe(false);
        expect(store.acquireFetchLock()).not.toBeNull();
    });

    it('keeps the lock of the run started by the reconnect', () => {
        const store = new SettingsStore();
        const staleSeq = store.acquireFetchLock()!;

        store.setConnectingStatus(true);
        const currentSeq = store.acquireFetchLock()!;
        store.releaseFetchLock(staleSeq);

        expect(store.fetchLock).toBe(true);
        expect(store.acquireFetchLock()).toBeNull();

        store.releaseFetchLock(currentSeq);
        expect(store.fetchLock).toBe(false);
    });

    it('leaves the error and the lock alone when connecting ends', () => {
        const store = new SettingsStore();
        store.acquireFetchLock();
        store.error = true;
        store.errorMsg = 'connection refused';

        store.setConnectingStatus(false);

        expect(store.connecting).toBe(false);
        expect(store.error).toBe(true);
        expect(store.errorMsg).toBe('connection refused');
        expect(store.fetchLock).toBe(true);
        expect(BackendUtilsMock.clearCachedCalls).not.toHaveBeenCalled();
    });
});

// A persistent node or NWC service keeps this store alive across Android
// activities; a new App root must start the session as a cold start does.
describe('SettingsStore.startNewRootSession', () => {
    const loggedInStore = (settings: any, posStatus = 'inactive') => {
        const store = new SettingsStore();
        store.settings = settings;
        store.setLoginStatus(true);
        store.setPosStatus(posStatus);
        return store;
    };

    it('requires the PIN again when one is set', () => {
        const store = loggedInStore({
            pinVerifier: { kdf: 'pbkdf2-sha256', salt: 'aa', hash: 'bb' }
        });

        store.startNewRootSession();

        expect(store.loginRequired()).toBe(true);
        expect(store.sessionStarted()).toBe(false);
    });

    it('requires the passphrase again when one is set', () => {
        const store = loggedInStore({
            passphraseVerifier: {
                kdf: 'pbkdf2-sha256',
                salt: 'aa',
                hash: 'bb'
            }
        });

        store.startNewRootSession();

        expect(store.loginRequired()).toBe(true);
    });

    // a credential the verifier migration has not hashed yet still locks
    it('requires the PIN again when it is still in plaintext', () => {
        const store = loggedInStore({ pin: '1234' });

        store.startNewRootSession();

        expect(store.loginRequired()).toBe(true);
    });

    it('requires the passphrase again when it is still in plaintext', () => {
        const store = loggedInStore({ passphrase: 'open sesame' });

        store.startNewRootSession();

        expect(store.loginRequired()).toBe(true);
    });

    // a PIN deleted on v13.2.4 after a downgrade leaves '' beside the
    // verifier from before
    it('does not require a PIN deleted by an older build', () => {
        const store = loggedInStore({
            pinVerifier: { kdf: 'pbkdf2-sha256', salt: 'aa', hash: 'bb' },
            pin: ''
        });

        store.startNewRootSession();

        expect(store.loginRequired()).toBeFalsy();
    });

    it('does not count an empty plaintext PIN as a login method', () => {
        const store = loggedInStore({ pin: '' });

        store.startNewRootSession();

        expect(store.loginRequired()).toBeFalsy();
    });

    it('does not require a login when no login method is configured', () => {
        const store = loggedInStore({});

        store.startNewRootSession();

        expect(store.loginRequired()).toBeFalsy();
    });

    it.each(['inactive', 'active'])(
        'returns POS status %s to unselected so Wallet reopens POS',
        (posStatus) => {
            const store = loggedInStore(
                { pin: '1234', pos: { posEnabled: PosEnabled.Standalone } },
                posStatus
            );

            store.startNewRootSession();

            expect(store.posStatus).toBe('unselected');
            expect(store.sessionStarted()).toBe(false);
        }
    );
});

describe('SettingsStore.posViewActive', () => {
    const storeWith = (posEnabled: PosEnabled, posStatus: string) => {
        const store = new SettingsStore();
        store.settings = { pos: { posEnabled } } as any;
        store.setPosStatus(posStatus);
        return store;
    };

    it.each([
        [PosEnabled.Standalone, 'active', true],
        [PosEnabled.Square, 'active', true],
        // Wallet moves 'unselected' to 'active' when POS is enabled
        [PosEnabled.Standalone, 'unselected', true],
        // the owner unlocked the full wallet
        [PosEnabled.Standalone, 'inactive', false],
        [PosEnabled.Disabled, 'unselected', false],
        [PosEnabled.Disabled, 'active', false]
    ])('POS %s with status %s: %s', (posEnabled, posStatus, expected) => {
        expect(storeWith(posEnabled, posStatus).posViewActive()).toBe(expected);
    });

    it('is false before settings load', () => {
        expect(new SettingsStore().posViewActive()).toBe(false);
    });

    // A new App root mounts Wallet's tab navigator at once when the node is
    // still connected, so it must already pick the POS tabs, as a cold start
    // does once connecting ends
    it('shows the POS tabs for a new App root after the owner unlocked the wallet', () => {
        const store = storeWith(PosEnabled.Standalone, 'inactive');

        store.startNewRootSession();

        expect(store.posViewActive()).toBe(true);
    });
});

describe('SettingsStore.updateSettings', () => {
    it('serializes concurrent updates so neither is lost', async () => {
        seedSettings({ fiat: 'USD', locale: 'en' });
        const store = new SettingsStore();

        // Fired without awaiting in between: both would read the same
        // snapshot if updates were not queued, and the later write would
        // drop the earlier one's key.
        const [first, second] = await Promise.all([
            store.updateSettings({ fiat: 'EUR' }),
            store.updateSettings({ locale: 'cs' })
        ]);

        expect(first.fiat).toEqual('EUR');
        expect(second.fiat).toEqual('EUR');
        expect(second.locale).toEqual('cs');

        const persisted = persistedSettings();
        expect(persisted.fiat).toEqual('EUR');
        expect(persisted.locale).toEqual('cs');
    });

    it('does not resurrect a deleted node from a straddling write', async () => {
        const embeddedNode = {
            implementation: 'embedded-lnd',
            lndDir: 'lnd',
            seedPhrase: ['abandon', 'ability', 'able'],
            walletPassword: 'hunter2',
            certVerification: false,
            dismissCustodialWarning: true
        };
        const remoteNode = {
            implementation: 'lnd',
            host: 'example.com',
            certVerification: true,
            dismissCustodialWarning: true
        };
        seedSettings({
            nodes: [embeddedNode, remoteNode],
            selectedNode: 1,
            fiat: 'USD'
        });
        const store = new SettingsStore();

        // A background write starts before the deletion and would finish
        // after it; the deletion uses a functional updater so the new
        // nodes array is computed inside the critical section.
        await Promise.all([
            store.updateSettings({ fiat: 'EUR' }),
            store.updateSettings((currentSettings: any) => ({
                nodes: (currentSettings.nodes || []).filter(
                    (_: any, i: number) => i !== 0
                ),
                selectedNode: 0,
                justDeletedWallet: false
            }))
        ]);

        const persisted = persistedSettings();
        expect(persisted.fiat).toEqual('EUR');
        expect(persisted.nodes).toHaveLength(1);
        expect(persisted.nodes[0].host).toEqual('example.com');
        // The deleted node's key material must not survive anywhere in
        // the persisted blob.
        expect(StorageMock._backing[STORAGE_KEY]).not.toContain('abandon');
        expect(StorageMock._backing[STORAGE_KEY]).not.toContain('hunter2');
    });

    // WalletConfiguration saves a node built from form state, so unset
    // fields are undefined. Storage drops those keys; if memory kept them,
    // deleting the wallet before the next settings load could not find
    // its config (deleteNodeConfig matches with isEqual) and left it
    // behind after wiping the wallet's data (#4969).
    it('keeps in memory what was persisted when a write has undefined values', async () => {
        seedSettings({ nodes: [{ implementation: 'lnd', host: 'a' }] });
        const store = new SettingsStore();
        await store.getSettings();

        const savedNode = {
            implementation: 'lnd',
            host: 'b',
            rune: undefined,
            lndDir: undefined
        };
        const returned = await store.updateSettings((current: any) => ({
            nodes: [...current.nodes, savedNode],
            fiat: undefined
        }));

        expect(store.settings).toStrictEqual(persistedSettings());
        expect(returned).toStrictEqual(persistedSettings());

        const deletedNode = store.settings.nodes![1];
        await store.updateSettings((current: any) => {
            const freshIndex = current.nodes.findIndex((node: any) =>
                isEqual(node, deletedNode)
            );
            return {
                nodes: current.nodes.filter(
                    (_: any, i: number) => i !== freshIndex
                )
            };
        });

        expect(persistedSettings().nodes).toEqual([
            { implementation: 'lnd', host: 'a' }
        ]);
    });

    it('keeps memory consistent with disk when the write is blocked', async () => {
        seedSettings({ fiat: 'USD', locale: 'en' });
        const store = new SettingsStore();
        // Load once so the store holds the seeded settings before the
        // blocked write, mirroring a wipe that latches mid-session.
        await store.getSettings();

        // Storage.setItem returns false while the data-wipe write latch
        // is engaged (storage/index.ts blockWrites).
        StorageMock.setItem.mockImplementationOnce(async () => false);
        const result = await store.updateSettings({ fiat: 'EUR' });

        // The unpersisted update must not surface anywhere: not in the
        // returned settings, not in memory, not in derived state.
        expect(result.fiat).toEqual('USD');
        expect(store.settings.fiat).toEqual('USD');
        expect(store.triggerSettingsRefresh).toEqual(false);
        expect(persistedSettings().fiat).toEqual('USD');

        // Once writes land again, updates flow through as normal.
        const after = await store.updateSettings({ fiat: 'CAD' });
        expect(after.fiat).toEqual('CAD');
        expect(store.settings.fiat).toEqual('CAD');
        expect(persistedSettings().fiat).toEqual('CAD');
    });

    it('checks the swap rescue key against the loaded wallets', async () => {
        const MigrationUtils = require('../utils/MigrationUtils');
        MigrationUtils.retireWalletSeedRescueKey.mockClear();
        const nodes = [
            { implementation: 'ldk-node', ldkMnemonic: 'abandon ability' }
        ];
        seedSettings({ nodes });
        const store = new SettingsStore();

        await store.getSettings();

        expect(MigrationUtils.retireWalletSeedRescueKey).toHaveBeenCalledWith(
            expect.objectContaining({ nodes })
        );
    });

    it('keeps processing queued updates after one rejects', async () => {
        seedSettings({ fiat: 'USD' });
        const store = new SettingsStore();

        await expect(
            store.updateSettings(() => {
                throw new Error('boom');
            })
        ).rejects.toThrow('boom');

        const result = await store.updateSettings({ fiat: 'CAD' });
        expect(result.fiat).toEqual('CAD');
        expect(persistedSettings().fiat).toEqual('CAD');
        expect(store.settingsUpdateInProgress).toEqual(false);
    });
});

// Settings views used to build nested group writes from the settings they
// rendered with (`{ ...settings.invoices, memo }`). A write built while an
// earlier one was still queued copied the old value of whatever that
// earlier write changed and reverted it (#4903). updateSettingsGroup does
// the merge inside the queue instead.
describe('SettingsStore.updateSettingsGroup', () => {
    it('reverts an earlier queued write when the group is spread from render-time settings', async () => {
        // Documents the bug the helper exists for
        seedSettings({ invoices: { memo: '', routeHints: false } });
        const store = new SettingsStore();
        await store.getSettings();
        const rendered: any = store.settings;

        await Promise.all([
            store.updateSettings({
                invoices: { ...rendered.invoices, routeHints: true }
            }),
            store.updateSettings({
                invoices: { ...rendered.invoices, memo: 'X' }
            })
        ]);

        expect(persistedSettings().invoices).toEqual({
            memo: 'X',
            routeHints: false
        });
    });

    it('keeps a field changed by an earlier queued write', async () => {
        seedSettings({ invoices: { memo: '', routeHints: false } });
        const store = new SettingsStore();
        await store.getSettings();

        await Promise.all([
            store.updateSettingsGroup('invoices', { routeHints: true }),
            store.updateSettingsGroup('invoices', { memo: 'X' })
        ]);

        expect(persistedSettings().invoices).toEqual({
            memo: 'X',
            routeHints: true
        });
        expect(store.settings.invoices).toEqual({
            memo: 'X',
            routeHints: true
        });
    });

    it('leaves other groups and top-level keys alone', async () => {
        seedSettings({
            fiat: 'USD',
            privacy: { clipboard: true },
            invoices: { memo: '' }
        });
        const store = new SettingsStore();

        await store.updateSettingsGroup('invoices', { memo: 'coffee' });

        const persisted = persistedSettings();
        expect(persisted.fiat).toEqual('USD');
        expect(persisted.privacy).toEqual({ clipboard: true });
        expect(persisted.invoices).toEqual({ memo: 'coffee' });
    });

    it('creates the group when it is missing', async () => {
        seedSettings({ fiat: 'USD' });
        const store = new SettingsStore();

        await store.updateSettingsGroup('networking', {
            disableOfflineCheck: true
        });

        expect(persistedSettings().networking).toEqual({
            disableOfflineCheck: true
        });
    });

    it('passes the group as it is inside the queue to a function patch', async () => {
        seedSettings({ channels: { min_confs: 1 } });
        const store = new SettingsStore();
        const seen: any[] = [];

        await Promise.all([
            store.updateSettingsGroup('channels', { min_confs: 3 }),
            store.updateSettingsGroup('channels', (current: any) => {
                seen.push(current);
                return { min_confs: current.min_confs + 1 };
            })
        ]);

        expect(seen).toEqual([{ min_confs: 3 }]);
        expect(persistedSettings().channels).toEqual({ min_confs: 4 });
    });
});

describe('SettingsStore.updateSelectedNode', () => {
    it('keeps a change an earlier queued write made to the nodes', async () => {
        // Saving a custom Esplora server, then an RGS server while the
        // first write is still queued (#4904 review)
        seedSettings({
            selectedNode: 1,
            nodes: [{ implementation: 'lnd' }, { implementation: 'ldk-node' }]
        });
        const store = new SettingsStore();
        await store.getSettings();

        const results = await Promise.all([
            store.updateSelectedNode({ ldkEsploraServer: 'https://e' }),
            store.updateSelectedNode({ ldkRgsServer: 'https://r' })
        ]);

        expect(results).toEqual([true, true]);
        expect(persistedSettings().nodes).toEqual([
            { implementation: 'lnd' },
            {
                implementation: 'ldk-node',
                ldkEsploraServer: 'https://e',
                ldkRgsServer: 'https://r'
            }
        ]);
    });

    it('updates the node selected inside the queue', async () => {
        seedSettings({
            selectedNode: 0,
            nodes: [{ implementation: 'lnd' }, { implementation: 'ldk-node' }]
        });
        const store = new SettingsStore();
        await store.getSettings();

        await Promise.all([
            store.updateSettings({ selectedNode: 1 }),
            store.updateSelectedNode({ ldkScorerUrl: 'https://s' })
        ]);

        expect(persistedSettings().nodes).toEqual([
            { implementation: 'lnd' },
            { implementation: 'ldk-node', ldkScorerUrl: 'https://s' }
        ]);
    });

    it('resolves false and adds no node when none is selected', async () => {
        seedSettings({ nodes: [] });
        const store = new SettingsStore();

        expect(
            await store.updateSelectedNode({ dismissCustodialWarning: true })
        ).toBe(false);
        expect(persistedSettings().nodes).toEqual([]);
    });
});

describe('SettingsStore.ldkScorerUrl', () => {
    const loadWithNode = async (node: any) => {
        seedSettings({ selectedNode: 0, nodes: [node] });
        const store = new SettingsStore();
        await store.getSettings();
        return store;
    };

    it('uses the default when the node has no scorer URL', async () => {
        const store = await loadWithNode({ implementation: 'ldk-node' });
        expect(store.ldkScorerUrl).toBe('https://scorer.default');
    });

    it('keeps a custom scorer URL', async () => {
        const store = await loadWithNode({
            implementation: 'ldk-node',
            ldkScorerUrl: 'https://s'
        });
        expect(store.ldkScorerUrl).toBe('https://s');
    });

    it('keeps a blank scorer URL on load and after saving', async () => {
        const store = await loadWithNode({
            implementation: 'ldk-node',
            ldkScorerUrl: ''
        });
        expect(store.ldkScorerUrl).toBe('');

        await store.updateSelectedNode({ ldkScorerUrl: 'https://s' });
        expect(store.ldkScorerUrl).toBe('https://s');
        await store.updateSelectedNode({ ldkScorerUrl: '' });
        expect(store.ldkScorerUrl).toBe('');
    });
});

describe('SettingsStore LndHub session token', () => {
    const hubA = {
        implementation: 'lndhub',
        lndhubUrl: 'https://hub-a.example.com',
        username: 'alice',
        password: 'a'
    };
    const hubB = {
        implementation: 'lndhub',
        lndhubUrl: 'https://hub-b.example.com',
        username: 'bob',
        password: 'b'
    };

    const loggedIn = async (settings: any) => {
        seedSettings(settings);
        const store = new SettingsStore();
        await store.getSettings();
        // What login() stores after a successful /auth
        store.accessToken = 'token-a';
        store.refreshToken = 'refresh-a';
        return store;
    };

    it('keeps the token across a write that does not change the node', async () => {
        const store = await loggedIn({ selectedNode: 0, nodes: [hubA, hubB] });

        await store.updateSettings({ fiat: 'EUR' });

        expect(store.accessToken).toBe('token-a');
        expect(store.refreshToken).toBe('refresh-a');
    });

    it('keeps the token when the selected node is only reordered', async () => {
        const store = await loggedIn({ selectedNode: 0, nodes: [hubA, hubB] });

        await store.updateSettings({ selectedNode: 1, nodes: [hubB, hubA] });

        expect(store.accessToken).toBe('token-a');
    });

    it('clears the token when switching to another wallet', async () => {
        const store = await loggedIn({ selectedNode: 0, nodes: [hubA, hubB] });

        await store.updateSettings({ selectedNode: 1 });

        expect(store.lndhubUrl).toBe('https://hub-b.example.com');
        expect(store.accessToken).toBe('');
        expect(store.refreshToken).toBe('');
    });

    it('clears the token when switching to a non-lndhub wallet', async () => {
        const store = await loggedIn({
            selectedNode: 0,
            nodes: [hubA, { implementation: 'lnd', host: 'node.example.com' }]
        });

        await store.updateSettings({ selectedNode: 1 });

        expect(store.accessToken).toBe('');
    });

    // One field at a time, so each comparison in the clear condition is
    // pinned on its own
    it.each([
        ['implementation', 'lnd'],
        ['host', 'https://node.example.com'],
        ['port', '8080'],
        ['lndhubUrl', 'https://hub-c.example.com'],
        ['username', 'mallory'],
        ['password', 'changed']
    ])(
        'clears the token when the active wallet changes %s',
        async (field, value) => {
            const store = await loggedIn({ selectedNode: 0, nodes: [hubA] });

            await store.updateSettings({
                nodes: [{ ...hubA, [field]: value }]
            });

            expect(store.accessToken).toBe('');
            expect(store.refreshToken).toBe('');
        }
    );

    it('clears the token when no wallet is left', async () => {
        const store = await loggedIn({ selectedNode: 0, nodes: [hubA] });

        // Deleting the last wallet opts in, as WalletConfiguration does
        await store.updateSettings({ nodes: [] }, { allowEmptyNodes: true });

        expect(store.accessToken).toBe('');
    });

    // Deleting the active wallet slides the next one into its index with
    // no reconnect in between, so the index cannot tell the two apart
    it('drops a login answered after the active wallet was deleted', async () => {
        seedSettings({ selectedNode: 0, nodes: [hubA, hubB] });
        const store = new SettingsStore();
        await store.getSettings();
        let answer: (data: any) => void = () => {};
        jest.requireMock('../utils/BackendUtils').default.login = jest.fn(
            () => new Promise((resolve) => (answer = resolve))
        );

        const login = store.login({ login: 'alice', password: 'a' } as any);
        await store.updateSettings({ selectedNode: 0, nodes: [hubB] });
        answer({ access_token: 'token-a', refresh_token: 'refresh-a' });
        await login;

        expect(store.lndhubUrl).toBe('https://hub-b.example.com');
        expect(store.accessToken).toBe('');
        expect(store.refreshToken).toBe('');
    });

    it.each([
        ['lnd', 'host'],
        ['lnd', 'port'],
        ['lndhub', 'lndhubUrl'],
        ['lndhub', 'username'],
        ['lndhub', 'password']
    ])(
        'invalidates the connection guard when an %s wallet with another %s takes the same index',
        async (implementation, field) => {
            const deleted = { implementation, [field]: 'a' };
            const next = { implementation, [field]: 'b' };
            seedSettings({ selectedNode: 0, nodes: [deleted, next] });
            const store = new SettingsStore();
            await store.getSettings();
            const isCurrent = store.getConnectionGuard();

            await store.updateSettings({ fiat: 'EUR' });
            expect(isCurrent()).toBe(true);

            await store.updateSettings({ selectedNode: 0, nodes: [next] });
            expect(isCurrent()).toBe(false);
        }
    );

    // Two embedded wallets differ only in their data directory, which
    // updateNodeProperties does not compare, so deleteNodeConfig ends the
    // deleted wallet's connection itself
    it('keeps the connection guard when an embedded wallet takes the same index, until invalidateConnection', async () => {
        const deleted = { implementation: 'embedded-lnd', lndDir: 'lnd-a' };
        const next = { implementation: 'embedded-lnd', lndDir: 'lnd-b' };
        seedSettings({ selectedNode: 0, nodes: [deleted, next] });
        const store = new SettingsStore();
        await store.getSettings();
        const isCurrent = store.getConnectionGuard();

        await store.updateSettings({ selectedNode: 0, nodes: [next] });
        expect(isCurrent()).toBe(true);

        const connecting = store.connecting;
        store.invalidateConnection();
        expect(isCurrent()).toBe(false);
        expect(store.connecting).toBe(connecting);
    });
});

describe('SettingsStore.updateSettingsGroupDebounced', () => {
    const { AppState } = require('react-native');
    let appStateHandler: ((state: string) => void) | undefined;

    beforeEach(() => {
        jest.useFakeTimers();
        appStateHandler = undefined;
        jest.spyOn(AppState, 'addEventListener').mockImplementation(
            (_event: any, handler: any) => {
                appStateHandler = handler;
                return { remove: jest.fn() } as any;
            }
        );
    });

    afterEach(() => {
        jest.useRealTimers();
        (AppState.addEventListener as jest.Mock).mockRestore();
    });

    const writes = () =>
        StorageMock.setItem.mock.calls.filter(
            ([key]: [string]) => key === STORAGE_KEY
        );

    it('persists only the last value once typing stops', async () => {
        seedSettings({ invoices: { memo: '' } });
        const store = new SettingsStore();
        StorageMock.setItem.mockClear();

        store.updateSettingsGroupDebounced('invoices', { memo: 'c' });
        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS - 1);
        store.updateSettingsGroupDebounced('invoices', { memo: 'co' });
        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS - 1);
        store.updateSettingsGroupDebounced('invoices', { memo: 'coffee' });
        expect(writes()).toHaveLength(0);

        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS);

        expect(writes()).toHaveLength(1);
        expect(persistedSettings().invoices).toEqual({ memo: 'coffee' });
    });

    it('merges pending fields from different inputs into one write', async () => {
        seedSettings({ invoices: { memo: '', receiverName: '' } });
        const store = new SettingsStore();
        StorageMock.setItem.mockClear();

        store.updateSettingsGroupDebounced('invoices', { memo: 'coffee' });
        store.updateSettingsGroupDebounced('invoices', {
            receiverName: 'Satoshi'
        });
        store.updateSettingsGroupDebounced('pos', { taxPercentage: '8' });
        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS);

        expect(writes()).toHaveLength(1);
        expect(persistedSettings().invoices).toEqual({
            memo: 'coffee',
            receiverName: 'Satoshi'
        });
        expect(persistedSettings().pos).toEqual({ taxPercentage: '8' });
    });

    it('writes immediately on flush and does not write again later', async () => {
        seedSettings({ invoices: { memo: '' } });
        const store = new SettingsStore();
        StorageMock.setItem.mockClear();

        store.updateSettingsGroupDebounced('invoices', { memo: 'coffee' });
        await store.flushPendingSettings();

        expect(persistedSettings().invoices).toEqual({ memo: 'coffee' });
        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS);
        expect(writes()).toHaveLength(1);
    });

    it('resolves a flush with nothing pending without writing', async () => {
        seedSettings({ invoices: { memo: '' } });
        const store = new SettingsStore();
        StorageMock.setItem.mockClear();

        await expect(store.flushPendingSettings()).resolves.toBeUndefined();
        expect(writes()).toHaveLength(0);
    });

    it('lands a pending patch before a later immediate write to the same field', async () => {
        // InvoicesSettings: the expiry input (debounced) and the time
        // period dropdown (immediate) both write expirySeconds
        seedSettings({
            invoices: {
                expiry: '1',
                timePeriod: 'Hours',
                expirySeconds: '3600'
            }
        });
        const store = new SettingsStore();

        store.updateSettingsGroupDebounced('invoices', {
            expiry: '5',
            expirySeconds: '18000'
        });
        await store.updateSettingsGroup('invoices', {
            timePeriod: 'Days',
            expirySeconds: '432000'
        });
        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS);

        expect(persistedSettings().invoices).toEqual({
            expiry: '5',
            timePeriod: 'Days',
            expirySeconds: '432000'
        });
    });

    const failNextWrite = () =>
        StorageMock.setItem.mockImplementationOnce(async () => {
            throw new Error('keychain unavailable');
        });

    it('keeps a patch whose write failed for the next flush', async () => {
        seedSettings({ invoices: { memo: '', receiverName: '' } });
        const store = new SettingsStore();

        store.updateSettingsGroupDebounced('invoices', {
            memo: 'coffee',
            receiverName: 'Satoshi'
        });
        failNextWrite();
        await expect(store.flushPendingSettings()).rejects.toThrow(
            'keychain unavailable'
        );
        expect(persistedSettings().invoices).toEqual({
            memo: '',
            receiverName: ''
        });

        await store.flushPendingSettings();

        expect(persistedSettings().invoices).toEqual({
            memo: 'coffee',
            receiverName: 'Satoshi'
        });
        expect(errorSpy).toHaveBeenCalledWith(
            'Could not persist pending settings',
            expect.any(Error)
        );
    });

    it('lets a newer pending value win over a restored one', async () => {
        seedSettings({ invoices: { memo: '', receiverName: '' } });
        const store = new SettingsStore();

        store.updateSettingsGroupDebounced('invoices', {
            memo: 'cof',
            receiverName: 'Satoshi'
        });
        failNextWrite();
        const failed = store.flushPendingSettings();
        // typed while the failing write was in the queue
        store.updateSettingsGroupDebounced('invoices', { memo: 'coffee' });
        await expect(failed).rejects.toThrow('keychain unavailable');

        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS);

        expect(persistedSettings().invoices).toEqual({
            memo: 'coffee',
            receiverName: 'Satoshi'
        });
    });

    it('drops a failed patch when a later update was queued behind it', async () => {
        seedSettings({
            invoices: {
                expiry: '1',
                timePeriod: 'Hours',
                expirySeconds: '3600'
            }
        });
        const store = new SettingsStore();

        store.updateSettingsGroupDebounced('invoices', {
            expiry: '5',
            expirySeconds: '18000'
        });
        failNextWrite();
        const failed = store.flushPendingSettings();
        const later = store.updateSettingsGroup('invoices', {
            timePeriod: 'Days',
            expirySeconds: '86400'
        });
        await expect(failed).rejects.toThrow('keychain unavailable');
        await later;

        await store.flushPendingSettings();
        await jest.advanceTimersByTimeAsync(SETTINGS_WRITE_DEBOUNCE_MS);

        expect(persistedSettings().invoices).toEqual({
            expiry: '1',
            timePeriod: 'Days',
            expirySeconds: '86400'
        });
    });

    it('flushes when the app leaves the foreground', async () => {
        seedSettings({ invoices: { memo: '' } });
        const store = new SettingsStore();

        store.updateSettingsGroupDebounced('invoices', { memo: 'coffee' });
        expect(appStateHandler).toBeDefined();
        appStateHandler!('background');
        // Let the queued write run without reaching the debounce delay
        await jest.advanceTimersByTimeAsync(0);

        expect(persistedSettings().invoices).toEqual({ memo: 'coffee' });
    });

    it('registers one AppState listener per store', () => {
        const store = new SettingsStore();

        store.updateSettingsGroupDebounced('invoices', { memo: 'a' });
        store.updateSettingsGroupDebounced('invoices', { memo: 'ab' });

        expect(AppState.addEventListener).toHaveBeenCalledTimes(1);
    });
});

describe('SettingsStore.updateSettings loading flag', () => {
    it('does not set loading while a write runs', async () => {
        seedSettings({ fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();
        const seen: boolean[] = [];
        StorageMock.getItem.mockImplementationOnce(async (key: string) => {
            seen.push(store.loading);
            return StorageMock._backing[key] ?? false;
        });
        StorageMock.setItem.mockImplementationOnce(
            async (key: string, value: any) => {
                seen.push(store.loading);
                StorageMock._backing[key] = JSON.stringify(value);
                return true;
            }
        );

        await store.updateSettings({ fiat: 'EUR' });

        expect(seen).toEqual([false, false]);
        expect(store.loading).toEqual(false);
    });
});

// triggerSettingsRefresh makes the Wallet screen run a full node refetch on
// its next focus, which costs the user a noticeable loading time.
// Writes that re-persist what is already stored must not arm it.
describe('SettingsStore.updateSettings refresh flag', () => {
    it('stays unarmed when a write re-persists an identical value', async () => {
        seedSettings({ fiat: 'USD' });
        const store = new SettingsStore();

        await store.updateSettings({ fiat: 'USD' });

        expect(store.triggerSettingsRefresh).toEqual(false);
    });

    it('is armed when a write changes a value', async () => {
        seedSettings({ fiat: 'USD' });
        const store = new SettingsStore();

        await store.updateSettings({ fiat: 'EUR' });

        expect(store.triggerSettingsRefresh).toEqual(true);
    });

    it('stays unarmed when a functional update resolves to the stored values', async () => {
        // Functional updaters are resolved inside the queue, so the no-op
        // check has to run on their result. A filter that removes nothing
        // returns a new but equal array.
        seedSettings({
            nodes: [{ implementation: 'lnd', host: 'example.com' }],
            selectedNode: 0
        });
        const store = new SettingsStore();

        await store.updateSettings((currentSettings: any) => ({
            nodes: currentSettings.nodes.filter(() => true),
            selectedNode: currentSettings.selectedNode
        }));

        expect(store.triggerSettingsRefresh).toEqual(false);
    });

    it('stays unarmed when an undefined value is written for an absent key', async () => {
        // JSON.stringify drops the key, so nothing changes on disk.
        seedSettings({});
        const store = new SettingsStore();

        await store.updateSettings({ fiat: undefined });

        expect(store.triggerSettingsRefresh).toEqual(false);
        expect(persistedSettings()).not.toHaveProperty('fiat');
    });

    it('is armed and clears the key when undefined overwrites a stored value', async () => {
        seedSettings({ fiat: 'USD' });
        const store = new SettingsStore();

        await store.updateSettings({ fiat: undefined });

        expect(store.triggerSettingsRefresh).toEqual(true);
        expect(store.settings.fiat).toBeUndefined();
        expect(persistedSettings()).not.toHaveProperty('fiat');
    });

    // Bookkeeping keys and the one-shot flags the refresh itself resets
    // only take effect on the next node start, so a change to them alone
    // must not cost another refetch (#4751).
    it.each([
        ['authenticationAttempts', 0, 1],
        ['isBiometryEnabled', true, false],
        ['biometryKeyBound', false, true],
        ['supportedBiometryType', 'Biometrics', 'FaceID'],
        ['initialLoad', true, false],
        ['resetExpressGraphSyncOnStartup', true, false],
        ['rescan', true, false],
        ['recovery', true, false],
        ['recoveryWalletDirs', ['a', 'b'], ['a']]
    ])(
        'stays unarmed when only %s changes',
        async (key, storedValue, newValue) => {
            seedSettings({ [key]: storedValue });
            const store = new SettingsStore();

            await store.updateSettings({ [key]: newValue });

            expect(store.triggerSettingsRefresh).toEqual(false);
            expect(persistedSettings()[key]).toEqual(newValue);
        }
    );

    it('is armed when an exempt key changes together with another key', async () => {
        // Restoring a wallet writes the new node along with recovery and
        // initialLoad; the node change still needs the refetch.
        seedSettings({ nodes: [], recovery: false, initialLoad: true });
        const store = new SettingsStore();

        await store.updateSettings({
            nodes: [{ implementation: 'embedded-lnd', lndDir: 'lnd' }],
            selectedNode: 0,
            recovery: true,
            initialLoad: false
        });

        expect(store.triggerSettingsRefresh).toEqual(true);
    });

    // Turning POS on relies on this flag alone: the refetch on the next
    // Wallet focus is what navigates into POS mode.
    it('is armed when POS gets enabled', async () => {
        seedSettings({ pos: { posEnabled: 'disabled', merchantName: '' } });
        const store = new SettingsStore();

        await store.updateSettings({
            pos: { posEnabled: 'standalone', merchantName: '' }
        });

        expect(store.triggerSettingsRefresh).toEqual(true);
    });

    it('stays unarmed when a POS write changes nothing while POS is enabled', async () => {
        // POS settings writes spread the whole pos group, posEnabled
        // included, so saving an unchanged field re-persists it.
        seedSettings({
            pos: { posEnabled: 'standalone', merchantName: 'Shop' }
        });
        const store = new SettingsStore();

        await store.updateSettings({
            pos: { posEnabled: 'standalone', merchantName: 'Shop' }
        });

        expect(store.triggerSettingsRefresh).toEqual(false);
    });

    it('stays unarmed and clears the key when biometrics are removed', async () => {
        // Biometrics removed in the OS settings: writing undefined is how
        // the stored sensor type gets cleared.
        seedSettings({ supportedBiometryType: 'Biometrics' });
        const store = new SettingsStore();

        await store.updateSettings({ supportedBiometryType: undefined });

        expect(store.triggerSettingsRefresh).toEqual(false);
        expect(store.settings.supportedBiometryType).toBeUndefined();
        expect(persistedSettings()).not.toHaveProperty('supportedBiometryType');
    });
});

describe('SettingsStore.getSettings', () => {
    afterEach(() => {
        StorageMock.getRawItem.mockReset();
        StorageMock.getRawItem.mockResolvedValue(null);
        mockKeychainSurvivedReinstall.mockResolvedValue(false);
    });

    it('does not fall back to the synchronizable blob after a reinstall on the same device', async () => {
        // The first-run check emptied the local partition on purpose, so a
        // copy left in iCloud Keychain must not bring the old wallets back
        mockKeychainSurvivedReinstall.mockResolvedValue(true);
        StorageMock.getRawItem.mockImplementation(
            async (server: string, cloudSync: boolean) =>
                cloudSync && server === `zeus:${STORAGE_KEY}`
                    ? JSON.stringify({
                          nodes: [
                              { implementation: 'lnd', host: 'old.example' }
                          ],
                          selectedNode: 0
                      })
                    : null
        );
        const store = new SettingsStore();

        const settings = await store.getSettings();

        expect(StorageMock.getRawItem).not.toHaveBeenCalledWith(
            `zeus:${STORAGE_KEY}`,
            true
        );
        expect(settings.nodes ?? []).toEqual([]);
    });

    it('waits for the first-run check before falling back to the synchronizable blob', async () => {
        // After a locked launch the check runs at unlock, and only then is it
        // known whether this install replaced an earlier one
        let answer: (reinstalled: boolean) => void = () => {};
        mockKeychainSurvivedReinstall.mockImplementation(
            () => new Promise<boolean>((resolve) => (answer = resolve))
        );
        StorageMock.getRawItem.mockImplementation(
            async (server: string, cloudSync: boolean) =>
                cloudSync && server === `zeus:${STORAGE_KEY}`
                    ? JSON.stringify({
                          nodes: [
                              { implementation: 'lnd', host: 'old.example' }
                          ],
                          selectedNode: 0
                      })
                    : null
        );
        const store = new SettingsStore();

        const loading = store.getSettings();
        await new Promise((resolve) => setImmediate(resolve));

        expect(StorageMock.getRawItem).not.toHaveBeenCalledWith(
            `zeus:${STORAGE_KEY}`,
            true
        );

        answer(true);
        const settings = await loading;

        expect(StorageMock.getRawItem).not.toHaveBeenCalledWith(
            `zeus:${STORAGE_KEY}`,
            true
        );
        expect(settings.nodes ?? []).toEqual([]);
        mockKeychainSurvivedReinstall.mockImplementation(async () => false);
    });

    it('loads a stored blob without waiting for the first-run check', async () => {
        // A launch while the device is locked defers the check until
        // unlock; only the synchronizable fallback needs its answer
        mockKeychainSurvivedReinstall.mockClear();
        mockKeychainSurvivedReinstall.mockImplementation(
            () => new Promise<boolean>(() => {})
        );
        seedSettings({
            nodes: [{ implementation: 'lnd', host: 'example.com' }],
            selectedNode: 0
        });
        const store = new SettingsStore();

        const outcome = await Promise.race([
            store.getSettings(),
            new Promise((resolve) => setTimeout(() => resolve('waiting'), 50))
        ]);

        expect(outcome).not.toEqual('waiting');
        expect((outcome as any).nodes?.[0].host).toEqual('example.com');
        expect(mockKeychainSurvivedReinstall).not.toHaveBeenCalled();
        mockKeychainSurvivedReinstall.mockImplementation(async () => false);
    });

    it('falls back to the synchronizable blob when the local partition is empty', async () => {
        // Desync migration not yet complete: nothing in local storage, the
        // real blob still lives only in the synchronizable partition. A user
        // with wallets must never be routed to onboarding on such a boot.
        const node = {
            implementation: 'lnd',
            host: 'example.com',
            certVerification: true,
            dismissCustodialWarning: true
        };
        StorageMock.getRawItem.mockImplementation(
            async (server: string, cloudSync: boolean) =>
                cloudSync && server === `zeus:${STORAGE_KEY}`
                    ? JSON.stringify({ nodes: [node], selectedNode: 0 })
                    : null
        );
        const store = new SettingsStore();

        const settings = await store.getSettings();

        expect(settings.nodes?.length).toEqual(1);
        expect(settings.nodes?.[0].host).toEqual('example.com');
        // Read-only fallback: the local partition must not be written
        expect(StorageMock._backing[STORAGE_KEY]).toBeUndefined();
    });

    // getSettings used to reassign this.settings with a fresh JSON.parse
    // result on every call, so every observer of the settings reference
    // re-ran on each of the several loads per boot/focus even though
    // nothing changed. Each no-op swap blocked the JS thread for
    // 330-480 ms on a Galaxy S20+ (measured in review of #4594).
    it('does not refire settings reactions when the stored blob is unchanged', async () => {
        seedSettings({ fiat: 'USD', locale: 'en' });
        const store = new SettingsStore();
        await store.getSettings();

        let fired = 0;
        const dispose = reaction(
            () => store.settings,
            () => fired++
        );
        await store.getSettings();
        await store.getSettings();
        dispose();

        expect(fired).toEqual(0);
    });

    it('still swaps the settings when the stored blob changed', async () => {
        seedSettings({ fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();

        let fired = 0;
        const dispose = reaction(
            () => store.settings,
            () => fired++
        );
        seedSettings({ fiat: 'EUR' });
        await store.getSettings();
        dispose();

        expect(fired).toEqual(1);
        expect(store.settings.fiat).toEqual('EUR');
    });

    describe('lock verifier and keychain re-stamp migrations', () => {
        const MigrationUtilsMock: any = jest.requireMock(
            '../utils/MigrationUtils'
        );
        const verifier = { kdf: 'pbkdf2-sha256', salt: 'aa', hash: 'bb' };

        afterEach(() => {
            MigrationUtilsMock.migrateLockCredentialsToVerifiers.mockClear();
            MigrationUtilsMock.restampKeychainAccessibility.mockClear();
            MigrationUtilsMock.legacySettingsMigrations.mockClear();
        });

        it('run on the modern path after consolidation, and their results are adopted', async () => {
            seedSettings({ pin: '1234' });
            MigrationUtilsMock.migrateLockCredentialsToVerifiers.mockImplementationOnce(
                async () => ({ pinVerifier: verifier })
            );
            const store = new SettingsStore();

            await store.getSettings();

            expect(
                MigrationUtilsMock.migrateLockCredentialsToVerifiers
            ).toHaveBeenCalledWith({ pin: '1234' }, false);
            // the re-stamp sees the lock migration's result, not the snapshot
            expect(
                MigrationUtilsMock.restampKeychainAccessibility
            ).toHaveBeenCalledWith({ pinVerifier: verifier }, false);
            expect(store.settings).toEqual({ pinVerifier: verifier });
            expect(store.settingsLoaded).toBe(true);
        });

        // The first boot after the upgrade: a keychain write in the queued
        // migration rejects, getSettings logs it and keeps the plaintext
        // blob it loaded. The app must still ask for the PIN.
        it.each([
            ['PIN', { pin: '1234' }],
            ['passphrase', { passphrase: 'open sesame' }]
        ])(
            'still requires the %s when the verifier migration throws',
            async (_, credential) => {
                seedSettings({ ...credential, nodes: [{}] });
                MigrationUtilsMock.migrateLockCredentialsToVerifiers.mockRejectedValueOnce(
                    new Error('keychain write failed')
                );
                const store = new SettingsStore();

                await store.getSettings();

                expect(errorSpy).toHaveBeenCalledWith(
                    'Could not load settings',
                    expect.any(Error)
                );
                // the suite-wide afterEach fails on this expected error;
                // clear it so a failure below stays local
                errorSpy.mockClear();
                expect(store.settings).toMatchObject(credential);
                expect(store.loginRequired()).toBe(true);
            }
        );

        it('run on the synchronizable-partition fallback', async () => {
            StorageMock.getRawItem.mockImplementation(
                async (server: string, cloudSync: boolean) =>
                    cloudSync && server === `zeus:${STORAGE_KEY}`
                        ? JSON.stringify({ pin: '1234' })
                        : null
            );
            const store = new SettingsStore();

            await store.getSettings();

            expect(
                MigrationUtilsMock.migrateLockCredentialsToVerifiers
            ).toHaveBeenCalledWith({ pin: '1234' }, false);
            expect(
                MigrationUtilsMock.restampKeychainAccessibility
            ).toHaveBeenCalled();
        });

        it('run in-queue inside updateSettings', async () => {
            seedSettings({ fiat: 'USD' });
            const store = new SettingsStore();

            await store.updateSettings({ locale: 'en' });

            expect(
                MigrationUtilsMock.migrateLockCredentialsToVerifiers
            ).toHaveBeenCalledWith(expect.anything(), true);
            expect(
                MigrationUtilsMock.restampKeychainAccessibility
            ).toHaveBeenCalledWith(expect.anything(), true);
        });

        it('are left to legacySettingsMigrations on the legacy path', async () => {
            const EncryptedStorageMock: any = jest.requireMock(
                'react-native-encrypted-storage'
            );
            EncryptedStorageMock.getItem.mockResolvedValueOnce(
                JSON.stringify({ pin: '1234' })
            );
            const store = new SettingsStore();

            await store.getSettings();

            expect(
                MigrationUtilsMock.legacySettingsMigrations
            ).toHaveBeenCalled();
            expect(
                MigrationUtilsMock.migrateLockCredentialsToVerifiers
            ).not.toHaveBeenCalled();
            expect(
                MigrationUtilsMock.restampKeychainAccessibility
            ).not.toHaveBeenCalled();
        });
    });

    // A killed node-config export/import leaves a plaintext copy of every
    // node config, seed phrases included, in app cache. Sweep it at launch
    // rather than leaving it until the next export
    it('sweeps node-config staging leftovers on boot', async () => {
        MigrationsUtils.purgeNodeConfigStagingFiles.mockClear();

        await new SettingsStore().getSettings();

        expect(
            MigrationsUtils.purgeNodeConfigStagingFiles
        ).toHaveBeenCalledTimes(1);
    });

    // A failing pre-load migration is logged and the load continues, so
    // the sweep must run first and must not depend on the migrations
    it('sweeps node-config staging before a migration failure', async () => {
        MigrationsUtils.purgeNodeConfigStagingFiles.mockClear();
        MigrationsUtils.keychainDesyncMigration.mockClear();
        MigrationsUtils.keychainDesyncMigration.mockRejectedValueOnce(
            new Error('migration failed')
        );
        const store = new SettingsStore();

        await store.getSettings();

        expect(
            MigrationsUtils.purgeNodeConfigStagingFiles
        ).toHaveBeenCalledTimes(1);
        expect(
            MigrationsUtils.purgeNodeConfigStagingFiles.mock
                .invocationCallOrder[0]
        ).toBeLessThan(
            MigrationsUtils.keychainDesyncMigration.mock.invocationCallOrder[0]
        );
        expect(errorSpy).toHaveBeenCalledWith(
            'Could not complete pre-load migration',
            expect.any(Error)
        );
        expect(store.settingsLoaded).toBe(true);
        errorSpy.mockClear();
    });
});

// Clipboard readers gate on settingsLoaded, because until a load completes
// settings holds the in-memory defaults (privacy.clipboard: true)
describe('SettingsStore.settingsLoaded', () => {
    const EncryptedStorageMock: any = jest.requireMock(
        'react-native-encrypted-storage'
    );
    const MigrationUtilsMock: any = jest.requireMock('../utils/MigrationUtils');

    it('is false before getSettings runs', () => {
        expect(new SettingsStore().settingsLoaded).toBe(false);
    });

    it('is set after loading stored settings', async () => {
        seedSettings({ privacy: { clipboard: false } });
        const store = new SettingsStore();

        await store.getSettings();

        expect(store.settingsLoaded).toBe(true);
        expect(store.settings.privacy?.clipboard).toBe(false);
    });

    it('is set after migrating legacy settings', async () => {
        EncryptedStorageMock.getItem.mockResolvedValueOnce(
            JSON.stringify({ privacy: { clipboard: false } })
        );
        const store = new SettingsStore();

        await store.getSettings();

        expect(MigrationUtilsMock.legacySettingsMigrations).toHaveBeenCalled();
        expect(store.settingsLoaded).toBe(true);
    });

    it('is set on a fresh install with nothing stored', async () => {
        // onboarding relies on the defaults, clipboard reading included
        const store = new SettingsStore();

        await store.getSettings();

        expect(store.settingsLoaded).toBe(true);
        expect(store.settings.privacy?.clipboard).toBe(true);
    });

    it('stays false when the settings read throws', async () => {
        seedSettings({ privacy: { clipboard: false } });
        StorageMock.getItem.mockRejectedValueOnce(
            new Error('keychain unavailable')
        );
        const store = new SettingsStore();

        await store.getSettings();

        expect(errorSpy).toHaveBeenCalledWith(
            'Could not read settings',
            expect.any(Error)
        );
        expect(store.settingsLoaded).toBe(false);
        // the defaults are still in place, so the flag is the only thing
        // keeping clipboard readers from ignoring the stored opt-out
        expect(store.settings.privacy?.clipboard).toBe(true);
    });
});

// Require login after the app returns from the background: on for new
// installs, unchanged for existing ones. A stored blob replaces the
// defaults wholesale, so only an install with nothing stored picks up
// the new default.
describe('SettingsStore loginBackground default', () => {
    it('is on for a fresh install and persists with the first write', async () => {
        const store = new SettingsStore();

        await store.getSettings();
        expect(store.settings.loginBackground).toBe(true);

        await store.updateSettings({ fiat: 'EUR' });
        expect(persistedSettings().loginBackground).toBe(true);
    });

    it('stays off for stored settings that never wrote the key', async () => {
        seedSettings({ fiat: 'USD', scramblePin: true });
        const store = new SettingsStore();

        await store.getSettings();
        expect(store.settings.loginBackground).toBeFalsy();

        await store.updateSettings({ fiat: 'EUR' });
        expect(persistedSettings().loginBackground).toBeUndefined();
    });

    it.each([true, false])(
        'keeps a stored value of %s',
        async (loginBackground) => {
            seedSettings({ fiat: 'USD', loginBackground });
            const store = new SettingsStore();

            await store.getSettings();
            expect(store.settings.loginBackground).toBe(loginBackground);

            await store.updateSettings({ fiat: 'EUR' });
            expect(persistedSettings().loginBackground).toBe(loginBackground);
        }
    );

    // App.handleAppStateChange and Wallet.handleAppStateChange only lock
    // when loginMethodConfigured() is true, and only show the Lockscreen
    // when loginRequired() is true
    it('does not ask for a login on a fresh install without a PIN', async () => {
        const store = new SettingsStore();
        await store.getSettings();

        store.setLoginStatus(false);

        expect(store.settings.loginBackground).toBe(true);
        expect(store.loginMethodConfigured()).toBeFalsy();
        expect(store.loginRequired()).toBeFalsy();
    });
});

// The LSP settings screens decide whether to show Reset by comparing the
// field against these defaults, so they must never follow the saved value.
describe('getLspConfigForNetwork', () => {
    const custom = {
        flow: 'https://flow.example.com',
        rest: 'https://lsps1.example.com',
        host: '127.0.0.1:9735'
    };
    const customSettings: any = {};
    for (const net of ['Mainnet', 'Testnet', 'Mutinynet']) {
        customSettings[`lsp${net}`] = custom.flow;
        customSettings[`lsps1Rest${net}`] = custom.rest;
        customSettings[`lsps1Host${net}`] = custom.host;
    }

    it.each([
        [
            'mainnet',
            DEFAULT_LSP_MAINNET,
            DEFAULT_LSPS1_REST_MAINNET,
            DEFAULT_LSPS1_HOST_MAINNET,
            DEFAULT_LSPS1_PUBKEY_MAINNET
        ],
        [
            'testnet',
            DEFAULT_LSP_TESTNET,
            DEFAULT_LSPS1_REST_TESTNET,
            DEFAULT_LSPS1_HOST_TESTNET,
            DEFAULT_LSPS1_PUBKEY_TESTNET
        ],
        [
            'mutinynet',
            DEFAULT_LSP_MUTINYNET,
            DEFAULT_LSPS1_REST_MUTINYNET,
            DEFAULT_LSPS1_HOST_MUTINYNET,
            DEFAULT_LSPS1_PUBKEY_MUTINYNET
        ]
    ])(
        'keeps %s defaults while settings hold custom values',
        (network, flow, rest, host, pubkey) => {
            const config = getLspConfigForNetwork(customSettings, network);

            expect(config.flowHost).toEqual(custom.flow);
            expect(config.lsps1Rest).toEqual(custom.rest);
            expect(config.lsps1Host).toEqual(custom.host);

            expect(config.defaultFlowHost).toEqual(flow);
            expect(config.defaultLsps1Rest).toEqual(rest);
            expect(config.defaultLsps1Host).toEqual(host);
            expect(config.defaultPubkey).toEqual(pubkey);
        }
    );

    // ZEUS runs no LSP on regtest or on a signet other than Mutinynet (#5681)
    describe('networks without an LSP', () => {
        const defaults: any = {
            lspMainnet: DEFAULT_LSP_MAINNET,
            lsps1RestMainnet: DEFAULT_LSPS1_REST_MAINNET,
            lsps1PubkeyMainnet: DEFAULT_LSPS1_PUBKEY_MAINNET,
            lsps1HostMainnet: DEFAULT_LSPS1_HOST_MAINNET
        };
        const empty = {
            flowHost: '',
            lsps1Rest: '',
            lsps1Pubkey: '',
            lsps1Host: '',
            defaultPubkey: '',
            defaultFlowHost: '',
            defaultLsps1Rest: '',
            defaultLsps1Host: ''
        };
        const flags = (network: any) => ({
            isMutinynet: false,
            isTestNet: false,
            ...network
        });
        const networks: [string, any][] = [
            ['the regtest string', 'regtest'],
            ['the signet string', 'signet'],
            ['a regtest node', flags({ isRegTest: true })],
            ['a signet node', flags({ isSigNet: true })]
        ];

        it.each(networks)('has no defaults for %s', (_name, network) => {
            expect(getLspConfigForNetwork(defaults, network)).toEqual(empty);
            expect(getLspConfigForNetwork({} as any, network)).toEqual(empty);
        });

        it.each(networks)(
            'uses mainnet settings the user changed for %s',
            (_name, network) => {
                const config = getLspConfigForNetwork(
                    {
                        lspMainnet: custom.flow,
                        lsps1RestMainnet: custom.rest,
                        lsps1PubkeyMainnet: 'ab'.repeat(33),
                        lsps1HostMainnet: custom.host
                    } as any,
                    network
                );

                expect(config).toEqual({
                    ...empty,
                    flowHost: custom.flow,
                    lsps1Rest: custom.rest,
                    lsps1Pubkey: 'ab'.repeat(33),
                    lsps1Host: custom.host
                });
            }
        );

        it('takes each changed setting on its own', () => {
            // A stub Flow LSP on regtest, LSPS1 left at the defaults
            const config = getLspConfigForNetwork(
                { ...defaults, lspMainnet: custom.flow },
                'regtest'
            );

            expect(config).toEqual({ ...empty, flowHost: custom.flow });
        });

        it('keeps the Mutinynet config for an LDK Node that also reports signet', () => {
            const config = getLspConfigForNetwork(
                {} as any,
                flags({ isMutinynet: true, isSigNet: true })
            );

            expect(config.flowHost).toEqual(DEFAULT_LSP_MUTINYNET);
            expect(config.defaultPubkey).toEqual(
                DEFAULT_LSPS1_PUBKEY_MUTINYNET
            );
        });

        it.each([
            ['mainnet', DEFAULT_LSP_MAINNET],
            ['testnet', DEFAULT_LSP_TESTNET],
            ['mutinynet', DEFAULT_LSP_MUTINYNET]
        ])('still has defaults for %s', (network, flow) => {
            expect(getLspConfigForNetwork({} as any, network).flowHost).toEqual(
                flow
            );
        });

        it('still has the mainnet defaults before the node reports a network', () => {
            expect(
                getLspConfigForNetwork({} as any, {} as any).flowHost
            ).toEqual(DEFAULT_LSP_MAINNET);
            expect(
                getLspConfigForNetwork(
                    {} as any,
                    flags({ isRegTest: false, isSigNet: false })
                ).defaultPubkey
            ).toEqual(DEFAULT_LSPS1_PUBKEY_MAINNET);
        });

        it('still has the testnet defaults for a testnet node', () => {
            expect(
                getLspConfigForNetwork({} as any, flags({ isTestNet: true }))
                    .flowHost
            ).toEqual(DEFAULT_LSP_TESTNET);
        });

        it('is not an Olympus peer, with or without a configured peer', () => {
            expect(isOlympusPeer(defaults, 'regtest')).toBe(false);
            expect(
                isOlympusPeer(
                    { ...defaults, lsps1PubkeyMainnet: 'ab'.repeat(33) },
                    'regtest'
                )
            ).toBe(false);
            expect(isOlympusPeer(defaults, 'mainnet')).toBe(true);
        });
    });
});

describe('getTrustedZeroConfPeers', () => {
    const peers = (defaultPubkey: string, lsps1Pubkey = '', lsps1Host = '') =>
        getTrustedZeroConfPeers({ defaultPubkey, lsps1Pubkey, lsps1Host });

    it("trusts the network's Flow LSP", () => {
        expect(peers('flow', 'flow', 'host:9735')).toEqual(['flow']);
        expect(peers('flow')).toEqual(['flow']);
    });

    it('also trusts a configured LSPS1 peer that is another node', () => {
        expect(peers('flow', 'other', 'host:9735')).toEqual(['flow', 'other']);
    });

    it('leaves out an LSPS1 peer with no host', () => {
        expect(peers('flow', 'other', '')).toEqual(['flow']);
    });

    it('leaves out an LSPS1 host with no pubkey', () => {
        expect(peers('flow', '', 'host:9735')).toEqual(['flow']);
    });

    it('trusts no one on a network with no LSP (#5681)', () => {
        expect(peers('')).toEqual([]);
    });

    it('trusts only the configured LSPS1 peer on a network with no LSP', () => {
        expect(peers('', 'other', 'host:9735')).toEqual(['other']);
    });

    it('builds the list from the config of each network', () => {
        const settings: any = {};
        expect(
            getTrustedZeroConfPeers(getLspConfigForNetwork(settings, 'mainnet'))
        ).toEqual([DEFAULT_LSPS1_PUBKEY_MAINNET]);
        expect(
            getTrustedZeroConfPeers(getLspConfigForNetwork(settings, 'regtest'))
        ).toEqual([]);
    });
});

describe('SettingsStore.externalInputAuthRequired', () => {
    const withPin = () => {
        const store = new SettingsStore();
        store.settings = {
            pinVerifier: { kdf: 'pbkdf2-sha256', salt: 'aa', hash: 'bb' }
        } as any;
        return store;
    };

    it('requires auth when logged out', () => {
        expect(withPin().externalInputAuthRequired()).toBe(true);
    });

    it('does not require auth when logged in outside POS', () => {
        const store = withPin();
        store.setLoginStatus(true);
        store.setPosStatus('inactive');
        expect(store.externalInputAuthRequired()).toBe(false);
    });

    // The Lockscreen's POS waiver sets loggedIn with no PIN, so a POS
    // terminal that has been resumed once reads as logged in
    it('requires auth when logged in but POS is active', () => {
        const store = withPin();
        store.setLoginStatus(true);
        store.setPosStatus('active');
        expect(store.loginRequired()).toBe(false);
        expect(store.externalInputAuthRequired()).toBe(true);
    });

    it('does not require auth when no login is configured', () => {
        const store = new SettingsStore();
        store.settings = {} as any;
        store.setPosStatus('active');
        expect(store.externalInputAuthRequired()).toBe(false);
    });
});

describe('SettingsStore.sessionStarted', () => {
    it('is false on a cold start', () => {
        expect(new SettingsStore().sessionStarted()).toBe(false);
    });

    it('is false on a till whose settings loaded before POS mode started', () => {
        const store = new SettingsStore();
        store.settings = {
            pin: '1234',
            pos: { posEnabled: PosEnabled.Standalone }
        } as any;
        expect(store.posStatus).toBe('unselected');
        expect(store.sessionStarted()).toBe(false);
    });

    it('is true once logged in', () => {
        const store = new SettingsStore();
        store.setLoginStatus(true);
        expect(store.sessionStarted()).toBe(true);
    });

    it('is true once POS mode is active, without a login', () => {
        const store = new SettingsStore();
        store.setPosStatus('active');
        expect(store.sessionStarted()).toBe(true);
    });

    it('is false again after the background lock outside POS', () => {
        const store = new SettingsStore();
        store.setLoginStatus(true);
        store.setPosStatus('inactive');
        store.setLoginStatus(false);
        expect(store.sessionStarted()).toBe(false);
    });
});

describe('SettingsStore.isPosEnabled', () => {
    const withPos = (pos: any) => {
        const store = new SettingsStore();
        store.settings = { pos } as any;
        return store;
    };

    it('is false when there are no POS settings', () => {
        expect(withPos(undefined).isPosEnabled()).toBe(false);
    });

    it('is false when posEnabled is unset', () => {
        expect(withPos({}).isPosEnabled()).toBe(false);
    });

    it('is false when POS is disabled', () => {
        expect(
            withPos({ posEnabled: PosEnabled.Disabled }).isPosEnabled()
        ).toBe(false);
    });

    it('is true for Standalone and Square', () => {
        expect(
            withPos({ posEnabled: PosEnabled.Standalone }).isPosEnabled()
        ).toBe(true);
        expect(withPos({ posEnabled: PosEnabled.Square }).isPosEnabled()).toBe(
            true
        );
    });
});

// Open Channel names the LSPS1 peer it dials, so it has to tell ZEUS's own
// node from one the user pointed elsewhere.
describe('isOlympusPeer', () => {
    it('is true on the shipped defaults', () => {
        expect(isOlympusPeer({} as any, 'mainnet')).toEqual(true);
        expect(isOlympusPeer({} as any, 'testnet')).toEqual(true);
        expect(isOlympusPeer({} as any, 'mutinynet')).toEqual(true);
    });

    it('is false when the pubkey is customized', () => {
        expect(
            isOlympusPeer({ lsps1PubkeyMainnet: '02abc' } as any, 'mainnet')
        ).toEqual(false);
    });

    // the handshake is keyed on the pubkey, so a custom address for the same
    // node is still Olympus
    it('is true when only the host is customized', () => {
        expect(
            isOlympusPeer(
                { lsps1HostMainnet: '127.0.0.1:9735' } as any,
                'mainnet'
            )
        ).toEqual(true);
    });

    it('reads the network it is asked about', () => {
        const settings: any = { lsps1PubkeyTestnet: '02abc' };
        expect(isOlympusPeer(settings, 'testnet')).toEqual(false);
        expect(isOlympusPeer(settings, 'mainnet')).toEqual(true);
    });
});

// Every theme the Display picker offers needs a palette in
// utils/ThemeUtils.ts. themeColor() falls through to the Dark palette for
// any other value, so a picker entry without a palette silently renders
// as Dark (d3f15bc9f removed five palettes but left their entries here).
describe('THEME_KEYS', () => {
    const { settingsStore } = jest.requireMock('./Stores');
    const backgroundFor = (theme: string) => {
        settingsStore.settings = { display: { theme } };
        return themeColor('background');
    };

    it.each(
        THEME_KEYS.filter(({ value }) => value !== 'dark').map(
            ({ key, value }) => [key, value]
        )
    )('has a palette for %s', (_key, value) => {
        // 'dark' is the fallback palette itself, hence skipped above
        expect(backgroundFor(value)).not.toEqual(
            backgroundFor('no-such-theme')
        );
    });

    // utils/MigrationUtils.test.ts mocks RETIRED_THEMES and DEFAULT_THEME,
    // so these pin the real constants the v3 migration uses
    it('offers DEFAULT_THEME', () => {
        expect(THEME_KEYS.map(({ value }) => value)).toContain(DEFAULT_THEME);
    });

    it('retires the five removed themes and offers none of them', () => {
        expect(RETIRED_THEMES).toEqual([
            'junkie',
            'bpm',
            'desert',
            'mint',
            'watermelon'
        ]);
        const offered = THEME_KEYS.map(({ value }) => value);
        for (const theme of RETIRED_THEMES) {
            expect(offered).not.toContain(theme);
        }
    });
});

// Regression coverage for #4612: a settings read that FAILS is not the
// same as a user with no wallets, but getSettings returned the store's
// defaults for both, and the very next write (the launch-time biometry
// refresh) merged onto those defaults and persisted a wallet-less blob
// over the real one. On iOS that write is a delete-then-add of a single
// keychain item, so the wallet list was gone with no prior copy left.
describe('SettingsStore write guards', () => {
    const nodeA = {
        implementation: 'lnd',
        host: 'a.example.com',
        macaroonHex: 'aaaa'
    };
    const nodeB = {
        implementation: 'lnd',
        host: 'b.example.com',
        macaroonHex: 'bbbb'
    };

    it('does not persist defaults over the wallet list when the read fails', async () => {
        seedSettings({ nodes: [nodeA, nodeB], selectedNode: 0, fiat: 'USD' });
        // Fresh store, as on app launch: `settings` is still the default
        // object, which has no `nodes`.
        const store = new SettingsStore();
        StorageMock.getItem.mockRejectedValueOnce(
            new Error('errSecInteractionNotAllowed')
        );

        const result = await store.updateSettings({
            supportedBiometryType: 'FaceID'
        });

        expect(persistedSettings().nodes).toHaveLength(2);
        expect(persistedSettings().fiat).toEqual('USD');
        expect(result.supportedBiometryType).toBeUndefined();
        expect(store.settings.nodes).toBeUndefined();
        expect(store.settingsLoadFailed).toEqual(true);
    });

    it('does not persist over a corrupt settings blob', async () => {
        StorageMock._backing[STORAGE_KEY] = '{"nodes":[{"host":"a.exa';
        const store = new SettingsStore();

        await store.updateSettings({ fiat: 'EUR' });

        expect(StorageMock._backing[STORAGE_KEY]).toEqual(
            '{"nodes":[{"host":"a.exa'
        );
        expect(store.settingsLoadFailed).toEqual(true);
    });

    it('resumes writing once a later load succeeds', async () => {
        seedSettings({ nodes: [nodeA], fiat: 'USD' });
        const store = new SettingsStore();
        StorageMock.getItem.mockRejectedValueOnce(
            new Error('errSecInteractionNotAllowed')
        );

        await store.updateSettings({ fiat: 'EUR' });
        expect(persistedSettings().fiat).toEqual('USD');

        const result = await store.updateSettings({ fiat: 'CAD' });

        expect(result.fiat).toEqual('CAD');
        expect(persistedSettings().fiat).toEqual('CAD');
        expect(persistedSettings().nodes).toHaveLength(1);
        expect(store.settingsLoadFailed).toEqual(false);
    });

    it('writes onto the loaded settings when a re-read fails after a successful load', async () => {
        // Mid-session `settings` is the last loaded copy, not the
        // defaults. Refusing here would resolve with the unchanged
        // settings, which callers such as the wallet deletion cannot
        // tell apart from a write that landed.
        seedSettings({ nodes: [nodeA, nodeB], selectedNode: 0, fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();
        StorageMock.getItem.mockRejectedValueOnce(
            new Error('errSecInteractionNotAllowed')
        );

        const result = await store.updateSettings((current: any) => ({
            nodes: current.nodes.filter((_: any, i: number) => i !== 0)
        }));

        expect(result.nodes).toEqual([nodeB]);
        expect(persistedSettings().nodes).toEqual([nodeB]);
        expect(persistedSettings().fiat).toEqual('USD');
        expect(store.settingsLoadFailed).toEqual(false);
    });

    it('replaces a blob that turns corrupt after a successful load with the loaded copy', async () => {
        seedSettings({ nodes: [nodeA, nodeB], fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();
        StorageMock._backing[STORAGE_KEY] = '{"nodes":[{"host":"a.exa';

        await store.updateSettings({ fiat: 'EUR' });

        expect(persistedSettings().nodes).toHaveLength(2);
        expect(persistedSettings().fiat).toEqual('EUR');
        expect(store.settingsLoadFailed).toEqual(false);
    });

    it('writes onto the loaded settings when the synchronizable fallback read fails after a successful load', async () => {
        seedSettings({ nodes: [nodeA], fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();
        delete StorageMock._backing[STORAGE_KEY];
        StorageMock.getRawItem.mockRejectedValueOnce(
            new Error('errSecInteractionNotAllowed')
        );

        await store.updateSettings({ fiat: 'EUR' });

        expect(persistedSettings().nodes).toHaveLength(1);
        expect(persistedSettings().fiat).toEqual('EUR');
        expect(store.settingsLoadFailed).toEqual(false);
    });

    it('refuses to persist an empty wallet list over an existing one', async () => {
        seedSettings({ nodes: [nodeA, nodeB], selectedNode: 0 });
        const store = new SettingsStore();
        await store.getSettings();

        const result = await store.updateSettings({ nodes: [] });

        expect(persistedSettings().nodes).toHaveLength(2);
        expect(store.settings.nodes).toHaveLength(2);
        expect(result.nodes).toHaveLength(2);
    });

    it('lets the last wallet be deleted with allowEmptyNodes', async () => {
        seedSettings({ nodes: [nodeA], selectedNode: 0 });
        const store = new SettingsStore();
        await store.getSettings();

        await store.updateSettings(
            { nodes: [], selectedNode: 0, justDeletedWallet: true },
            { allowEmptyNodes: true }
        );

        expect(persistedSettings().nodes).toHaveLength(0);
        expect(StorageMock._backing[STORAGE_KEY]).not.toContain('aaaa');
    });

    it('still persists on a fresh install with no wallets', async () => {
        const store = new SettingsStore();

        const result = await store.updateSettings({ fiat: 'EUR' });

        expect(result.fiat).toEqual('EUR');
        expect(persistedSettings().fiat).toEqual('EUR');
        expect(store.settingsLoadFailed).toEqual(false);
    });

    it('keeps writing when the legacy read fails on a fresh install', async () => {
        // EncryptedStorage rejects persistently when its Android
        // keystore-backed store cannot initialize, so refusing writes
        // here would block onboarding forever.
        const EncryptedStorage = require('react-native-encrypted-storage');
        EncryptedStorage.getItem.mockRejectedValueOnce(
            new Error('Could not initialize SharedPreferences')
        );
        const store = new SettingsStore();

        const result = await store.updateSettings({ fiat: 'EUR' });

        expect(result.fiat).toEqual('EUR');
        expect(persistedSettings().fiat).toEqual('EUR');
        expect(store.settingsLoadFailed).toEqual(false);
    });

    it('loads the settings blob even when a pre-read migration throws', async () => {
        seedSettings({ nodes: [nodeA, nodeB], fiat: 'USD' });
        const MigrationUtils = require('../utils/MigrationUtils');
        MigrationUtils.purgeRescueKeyFiles.mockRejectedValueOnce(
            new Error('EncryptedStorage unavailable')
        );
        const store = new SettingsStore();

        const result = await store.updateSettings({ fiat: 'EUR' });

        // The blob lives in the keychain and is still readable: a failed
        // migration flag lookup must not strand the store on defaults.
        expect(result.nodes).toHaveLength(2);
        expect(persistedSettings().nodes).toHaveLength(2);
        expect(persistedSettings().fiat).toEqual('EUR');
    });

    it('persists an update whose updater mutates settings in place', async () => {
        seedSettings({ nodes: [nodeA], fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();

        await store.updateSettings((currentSettings: any) => {
            currentSettings.nodes[0].macaroonHex = 'cccc';
            return { nodes: currentSettings.nodes };
        });

        expect(persistedSettings().nodes[0].macaroonHex).toEqual('cccc');
    });

    it('skips the write when nothing changed', async () => {
        seedSettings({ nodes: [nodeA], fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();
        StorageMock.setItem.mockClear();

        const result = await store.updateSettings({ fiat: 'USD' });

        expect(StorageMock.setItem).not.toHaveBeenCalled();
        expect(result.fiat).toEqual('USD');
        expect(store.triggerSettingsRefresh).toEqual(false);
    });

    it('does not persist when the synchronizable fallback read fails', async () => {
        // iOS: the device-local item is empty, which looks the same as a
        // keychain desync migration that has not copied the blob yet. If
        // the fallback read of the synchronizable copy throws, falling
        // through to the legacy branch would let the next write put the
        // defaults in the local partition and shadow that copy for good.
        StorageMock.getRawItem.mockRejectedValueOnce(
            new Error('errSecInteractionNotAllowed')
        );
        const store = new SettingsStore();

        await store.updateSettings({ fiat: 'EUR' });

        expect(StorageMock._backing[STORAGE_KEY]).toBeUndefined();
        expect(store.settingsLoadFailed).toEqual(true);
    });

    it('writes a blob read from the synchronizable fallback even when unchanged', async () => {
        // The blob is not device-local yet, so the no-op write check must
        // not treat it as already persisted.
        const blob = JSON.stringify({ nodes: [nodeA], fiat: 'USD' });
        StorageMock.getRawItem.mockResolvedValueOnce(blob);
        const store = new SettingsStore();

        await store.updateSettings({ fiat: 'USD' });

        expect(persistedSettings().nodes).toHaveLength(1);
        expect(persistedSettings().fiat).toEqual('USD');
    });

    it('persists in-queue migrations through an otherwise empty update', async () => {
        // runSettingsMigrations mutates the loaded blob in memory when it
        // runs inside the queue and enqueues `updateSettings({})` to land
        // the result, so the loaded object already equals the merge.
        seedSettings({ nodes: [nodeA], fiat: 'USD' });
        const MigrationUtils = require('../utils/MigrationUtils');
        MigrationUtils.runSettingsMigrations.mockImplementationOnce(
            async (settings: any) => settings
        );
        MigrationUtils.runSettingsMigrations.mockImplementationOnce(
            async (settings: any) => {
                settings.settingsVersion = 99;
                return settings;
            }
        );
        const store = new SettingsStore();
        await store.getSettings();

        await store.updateSettings({});

        expect(persistedSettings().settingsVersion).toEqual(99);
    });

    it('runs every pre-load migration when an earlier one throws', async () => {
        seedSettings({ nodes: [nodeA], fiat: 'USD' });
        const MigrationUtils = require('../utils/MigrationUtils');
        MigrationUtils.keychainCloudSyncMigration.mockRejectedValueOnce(
            new Error('EncryptedStorage unavailable')
        );
        MigrationUtils.purgeRescueKeyFiles.mockClear();
        MigrationUtils.purgeChannelExportFiles.mockClear();
        const store = new SettingsStore();

        await store.getSettings();

        expect(MigrationUtils.purgeRescueKeyFiles).toHaveBeenCalledTimes(1);
        expect(MigrationUtils.purgeChannelExportFiles).toHaveBeenCalledTimes(1);
        expect(store.settings.nodes).toHaveLength(1);
    });

    it('does not persist defaults over a corrupt legacy blob', async () => {
        // An install that never ran storageMigrationV2: the modern item
        // is empty and the legacy blob does not parse
        const EncryptedStorage = require('react-native-encrypted-storage');
        EncryptedStorage.getItem.mockResolvedValueOnce(
            '{"nodes":[{"host":"a.exa'
        );
        const MigrationUtils = require('../utils/MigrationUtils');
        MigrationUtils.legacySettingsMigrations.mockRejectedValueOnce(
            new SyntaxError('Unexpected end of JSON input')
        );
        const store = new SettingsStore();

        await store.updateSettings({ supportedBiometryType: 'FaceID' });

        expect(StorageMock._backing[STORAGE_KEY]).toBeUndefined();
        expect(store.settingsLoadFailed).toEqual(true);
        expect(store.settingsLoaded).toEqual(false);
    });

    it('resumes writing once a later load finds nothing stored', async () => {
        // The first read fails, the next one succeeds and finds no
        // settings anywhere (fresh install): onboarding must not stay
        // blocked for the rest of the session
        StorageMock.getItem.mockRejectedValueOnce(
            new Error('errSecInteractionNotAllowed')
        );
        const store = new SettingsStore();

        await store.updateSettings({ fiat: 'EUR' });
        expect(StorageMock._backing[STORAGE_KEY]).toBeUndefined();
        expect(store.settingsLoadFailed).toEqual(true);

        const result = await store.updateSettings({ fiat: 'CAD' });

        expect(result.fiat).toEqual('CAD');
        expect(persistedSettings().fiat).toEqual('CAD');
        expect(store.settingsLoadFailed).toEqual(false);
    });

    it('repairs a blob that turns corrupt after a successful load on an unchanged update', async () => {
        // The no-op write check must not compare against the good string
        // read before the blob was corrupted
        seedSettings({ nodes: [nodeA, nodeB], fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();
        StorageMock._backing[STORAGE_KEY] = '{"nodes":[{"host":"a.exa';

        await store.updateSettings({ fiat: 'USD' });

        expect(persistedSettings().nodes).toHaveLength(2);
        expect(persistedSettings().fiat).toEqual('USD');
    });

    it('writes the loaded settings on an unchanged update after a failed re-read', async () => {
        // A failed read says nothing about what is stored, so the next
        // write must not be skipped against the string read earlier
        seedSettings({ nodes: [nodeA, nodeB], fiat: 'USD' });
        const store = new SettingsStore();
        await store.getSettings();
        StorageMock._backing[STORAGE_KEY] = '{"nodes":[{"host":"a.exa';
        StorageMock.getItem.mockRejectedValueOnce(
            new Error('errSecInteractionNotAllowed')
        );

        await store.updateSettings({ fiat: 'USD' });

        expect(persistedSettings().nodes).toHaveLength(2);
        expect(persistedSettings().fiat).toEqual('USD');
    });
});

// Biometric unlock is bound to a key the OS invalidates when the enrolled
// biometrics change, so a fingerprint or face added by someone who knows the
// device passcode cannot unlock the wallet.
describe('SettingsStore biometrics', () => {
    // biometrics need a PIN or password to fall back on
    const pinVerifier = { kdf: 'pbkdf2-sha256', salt: 'aa', hash: 'bb' };

    const enabled = {
        pinVerifier,
        isBiometryEnabled: true,
        biometryKeyBound: true,
        supportedBiometryType: 'Biometrics'
    };

    const loadStore = async (settings: any) => {
        seedSettings(settings);
        const store = new SettingsStore();
        await store.getSettings();
        return store;
    };

    beforeEach(() => {
        BiometricMock.createBiometryKey.mockReset().mockResolvedValue(true);
        BiometricMock.deleteBiometryKey
            .mockReset()
            .mockResolvedValue(undefined);
        BiometricMock.verifyBiometry.mockReset().mockResolvedValue('success');
    });

    describe('isBiometryConfigured', () => {
        it('is true when enabled with a bound key', async () => {
            const store = await loadStore(enabled);
            expect(store.isBiometryConfigured()).toBe(true);
        });

        it('is false for biometrics enabled before keys were bound', async () => {
            const store = await loadStore({
                ...enabled,
                biometryKeyBound: undefined
            });
            expect(store.isBiometryConfigured()).toBe(false);
            // the PIN still gates the wallet
            expect(store.loginMethodConfigured()).toBeTruthy();
        });
    });

    describe('enableBiometry', () => {
        it('creates a key, verifies it, and enables biometrics', async () => {
            const store = await loadStore({ pinVerifier });

            await expect(store.enableBiometry('Unlock')).resolves.toBe(
                'success'
            );

            expect(BiometricMock.createBiometryKey).toHaveBeenCalled();
            expect(BiometricMock.verifyBiometry).toHaveBeenCalledWith('Unlock');
            expect(persistedSettings()).toMatchObject({
                isBiometryEnabled: true,
                biometryKeyBound: true
            });
        });

        it.each(['cancelled', 'failed', 'invalidated'])(
            'deletes the key, stays disabled, and returns %s',
            async (result) => {
                BiometricMock.verifyBiometry.mockResolvedValue(result);
                const store = await loadStore({ pinVerifier });

                await expect(store.enableBiometry('Unlock')).resolves.toBe(
                    result
                );

                expect(BiometricMock.deleteBiometryKey).toHaveBeenCalled();
                expect(persistedSettings().isBiometryEnabled).toBeFalsy();
                expect(persistedSettings().biometryKeyBound).toBeFalsy();
            }
        );

        it('does not prompt when the key cannot be created', async () => {
            BiometricMock.createBiometryKey.mockResolvedValue(false);
            const store = await loadStore({ pinVerifier });

            await expect(store.enableBiometry('Unlock')).resolves.toBe(
                'failed'
            );

            expect(BiometricMock.verifyBiometry).not.toHaveBeenCalled();
            expect(persistedSettings().isBiometryEnabled).toBeFalsy();
        });

        it('deletes the key and returns failed when setSettings refuses the write', async () => {
            const store = await loadStore({ pinVerifier });
            jest.spyOn(store, 'setSettings').mockResolvedValue(false);

            await expect(store.enableBiometry('Unlock')).resolves.toBe(
                'failed'
            );

            expect(BiometricMock.deleteBiometryKey).toHaveBeenCalled();
            expect(store.settings.isBiometryEnabled).toBeFalsy();
            expect(store.settings.biometryKeyBound).toBeFalsy();
        });

        it('deletes the key and returns failed when updateSettings rejects', async () => {
            const errorSpy = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const store = await loadStore({ pinVerifier });
            jest.spyOn(store, 'updateSettings').mockRejectedValue(
                new Error('keychain locked')
            );

            await expect(store.enableBiometry('Unlock')).resolves.toBe(
                'failed'
            );

            expect(BiometricMock.deleteBiometryKey).toHaveBeenCalled();
            expect(persistedSettings().isBiometryEnabled).toBeFalsy();
            expect(persistedSettings().biometryKeyBound).toBeFalsy();
            errorSpy.mockRestore();
        });
    });

    describe('authenticateWithBiometry', () => {
        it('returns success and keeps biometrics enabled', async () => {
            const store = await loadStore(enabled);

            await expect(
                store.authenticateWithBiometry('Unlock')
            ).resolves.toBe('success');

            expect(BiometricMock.deleteBiometryKey).not.toHaveBeenCalled();
            expect(persistedSettings().isBiometryEnabled).toBe(true);
        });

        it('disables biometrics and deletes the key when enrollment changed', async () => {
            BiometricMock.verifyBiometry.mockResolvedValue('invalidated');
            const store = await loadStore(enabled);

            await expect(
                store.authenticateWithBiometry('Unlock')
            ).resolves.toBe('invalidated');

            expect(BiometricMock.deleteBiometryKey).toHaveBeenCalled();
            expect(persistedSettings()).toMatchObject({
                isBiometryEnabled: false,
                biometryKeyBound: false
            });
            expect(store.isBiometryConfigured()).toBe(false);
        });

        it.each(['cancelled', 'failed'])(
            'keeps biometrics enabled when the prompt is %s',
            async (result) => {
                BiometricMock.verifyBiometry.mockResolvedValue(result);
                const store = await loadStore(enabled);

                await expect(
                    store.authenticateWithBiometry('Unlock')
                ).resolves.toBe(result);

                expect(BiometricMock.deleteBiometryKey).not.toHaveBeenCalled();
                expect(persistedSettings().isBiometryEnabled).toBe(true);
            }
        );
    });

    describe('disableBiometry', () => {
        it('deletes the key and clears both flags', async () => {
            const store = await loadStore(enabled);

            await expect(store.disableBiometry()).resolves.toBe(true);

            expect(BiometricMock.deleteBiometryKey).toHaveBeenCalled();
            expect(persistedSettings()).toMatchObject({
                isBiometryEnabled: false,
                biometryKeyBound: false
            });
            expect(store.triggerSettingsRefresh).toBe(false);
        });

        it('keeps the key and returns false when setSettings refuses the write', async () => {
            const store = await loadStore(enabled);
            jest.spyOn(store, 'setSettings').mockResolvedValue(false);

            await expect(store.disableBiometry()).resolves.toBe(false);

            expect(BiometricMock.deleteBiometryKey).not.toHaveBeenCalled();
            expect(store.settings.isBiometryEnabled).toBe(true);
            expect(store.settings.biometryKeyBound).toBe(true);
        });

        it('keeps the key and returns false when biometryKeyBound is not cleared', async () => {
            const store = await loadStore(enabled);
            jest.spyOn(store, 'updateSettings').mockResolvedValue({
                ...store.settings,
                isBiometryEnabled: false,
                biometryKeyBound: true
            });

            await expect(store.disableBiometry()).resolves.toBe(false);

            expect(BiometricMock.deleteBiometryKey).not.toHaveBeenCalled();
        });

        it('keeps the key and returns false when updateSettings rejects', async () => {
            const errorSpy = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const store = await loadStore(enabled);
            jest.spyOn(store, 'updateSettings').mockRejectedValue(
                new Error('keychain locked')
            );

            await expect(store.disableBiometry()).resolves.toBe(false);

            expect(BiometricMock.deleteBiometryKey).not.toHaveBeenCalled();
            expect(persistedSettings().isBiometryEnabled).toBe(true);
            expect(persistedSettings().biometryKeyBound).toBe(true);
            errorSpy.mockRestore();
        });
    });

    describe('bindLegacyBiometryKey', () => {
        it('binds a key for biometrics enabled before keys were bound', async () => {
            const store = await loadStore({
                ...enabled,
                biometryKeyBound: undefined
            });

            await store.bindLegacyBiometryKey();

            expect(BiometricMock.createBiometryKey).toHaveBeenCalled();
            expect(persistedSettings().biometryKeyBound).toBe(true);
            expect(store.isBiometryConfigured()).toBe(true);
            // the Lockscreen does not await this, so the write can land
            // after the Wallet screen took focus; it must not arm a refetch
            expect(store.triggerSettingsRefresh).toBe(false);
        });

        it('does not replace an existing bound key', async () => {
            const store = await loadStore(enabled);

            await store.bindLegacyBiometryKey();

            expect(BiometricMock.createBiometryKey).not.toHaveBeenCalled();
        });

        it('does nothing when biometrics are disabled', async () => {
            const store = await loadStore({ pinVerifier });

            await store.bindLegacyBiometryKey();

            expect(BiometricMock.createBiometryKey).not.toHaveBeenCalled();
            expect(persistedSettings().biometryKeyBound).toBeFalsy();
        });

        it('stays unbound when the key cannot be created', async () => {
            BiometricMock.createBiometryKey.mockResolvedValue(false);
            const store = await loadStore({
                ...enabled,
                biometryKeyBound: undefined
            });

            await store.bindLegacyBiometryKey();

            expect(persistedSettings().biometryKeyBound).toBeFalsy();
            expect(store.isBiometryConfigured()).toBe(false);
        });
    });
});
