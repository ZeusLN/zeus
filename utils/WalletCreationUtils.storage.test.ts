// Coverage for createOnboardingWallet's wallet list write after the
// settings read failed at launch (#6066). The read failure leaves the
// defaults (no `nodes`) in memory, so onboarding runs for a user who has
// wallets. The real SettingsStore and storage/index.ts run on an
// in-memory keychain whose settings blob read can be made to fail; only
// node creation and stopping are mocked.
//
// Kept separate from WalletCreationUtils.test.ts, which replaces
// SettingsStore with a stand-in.

const mockKeychain = {
    items: new Map<string, string>(),
    // Rejects reads of the settings blob, as an Android keystore
    // decryption failure does
    failSettingsRead: false
};

jest.mock('react-native-keychain', () => ({
    ACCESSIBLE: {
        AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY:
            'AccessibleAfterFirstUnlockThisDeviceOnly'
    },
    getInternetCredentials: jest.fn(async (server: string, opts?: any) => {
        // nothing in the synchronizable partition
        if (opts?.cloudSync === true) return false;
        if (
            mockKeychain.failSettingsRead &&
            server === 'zeus:zeus-settings-v2'
        ) {
            throw new Error('Could not decrypt data');
        }
        const password = mockKeychain.items.get(server);
        return password === undefined
            ? false
            : { server, username: server, password };
    }),
    setInternetCredentials: jest.fn(
        async (server: string, _username: string, password: string) => {
            mockKeychain.items.set(server, password);
            return { service: server, storage: 'fake' };
        }
    ),
    resetInternetCredentials: jest.fn(async (opts: any) => {
        mockKeychain.items.delete(opts.server);
    })
}));

jest.mock('uuid', () => ({ v4: jest.fn(() => 'new-dir') }));
jest.mock('./LndMobileUtils', () => ({
    createLndWallet: jest.fn(),
    stopLnd: jest.fn(),
    waitForRpcReady: jest.fn()
}));
jest.mock('./NeutrinoPeersUtils', () => ({
    optimizeNeutrinoPeers: jest.fn()
}));
jest.mock('./LdkNodeUtils', () => ({
    DEFAULT_SCORER_URL: 'https://scorer.default',
    DEFAULT_VSS_SERVER: '',
    getDefaultEsploraServer: jest.fn().mockReturnValue(''),
    getDefaultRgsServer: jest.fn().mockReturnValue(''),
    createLdkNodeWallet: jest.fn(),
    stopLdkNode: jest.fn()
}));
jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));

// The rest stands in for what SettingsStore imports, as in
// stores/SettingsStore.test.ts
jest.mock('react-native-biometrics', () => ({ BiometryType: {} }));
jest.mock('./KeychainReinstallUtils', () => ({
    keychainSurvivedReinstall: jest.fn(async () => false)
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
jest.mock('./BackendUtils', () => ({
    __esModule: true,
    default: {
        clearCachedCalls: jest.fn(),
        initLNC: jest.fn(),
        connect: jest.fn(),
        isConnected: jest.fn()
    }
}));
jest.mock('./BiometricUtils', () => ({
    getSupportedBiometryType: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('./MigrationUtils', () => ({
    keychainDesyncMigration: jest.fn().mockResolvedValue(undefined),
    keychainCloudSyncMigration: jest.fn().mockResolvedValue(undefined),
    purgeRescueKeyFiles: jest.fn().mockResolvedValue(undefined),
    purgeNodeConfigStagingFiles: jest.fn().mockResolvedValue(undefined),
    purgeChannelExportFiles: jest.fn().mockResolvedValue(undefined),
    retireWalletSeedRescueKey: jest.fn().mockResolvedValue(undefined),
    migrateLegacyCashuNotes: jest.fn().mockResolvedValue(undefined),
    runSettingsMigrations: jest
        .fn()
        .mockImplementation(async (settings: any) => settings),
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
jest.mock('./TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: {}
}));
jest.mock('../stores/Stores', () => ({
    settingsStore: { settings: {} }
}));

import SettingsStore, { STORAGE_KEY } from '../stores/SettingsStore';
import { createOnboardingWallet } from './WalletCreationUtils';
import { createLndWallet, stopLnd, waitForRpcReady } from './LndMobileUtils';
import { createLdkNodeWallet, stopLdkNode } from './LdkNodeUtils';

const mockedCreateLndWallet = createLndWallet as jest.Mock;
const mockedStopLnd = stopLnd as jest.Mock;
const mockedWaitForRpcReady = waitForRpcReady as jest.Mock;
const mockedCreateLdkNodeWallet = createLdkNodeWallet as jest.Mock;
const mockedStopLdkNode = stopLdkNode as jest.Mock;

const SETTINGS_ITEM = `zeus:${STORAGE_KEY}`;

const existingNode = {
    implementation: 'embedded-lnd',
    nickname: 'Savings',
    lndDir: 'existing-dir',
    seedPhrase: ['existing', 'seed'],
    walletPassword: 'existing-password',
    adminMacaroon: 'existing-macaroon',
    embeddedLndNetwork: 'Mainnet'
};

const storedSettings = {
    nodes: [existingNode],
    selectedNode: 0,
    fiatEnabled: false,
    fiat: 'EUR',
    privacy: { clipboard: false, lurkerMode: true },
    ecash: { enableCashu: false }
};

const newNodes: { [implementation: string]: any } = {
    'embedded-lnd': {
        adminMacaroon: 'macaroon',
        seedPhrase: ['abandon', 'ability'],
        walletPassword: 'password',
        embeddedLndNetwork: 'Mainnet',
        implementation: 'embedded-lnd',
        nickname: 'general.defaultNodeNickname',
        lndDir: 'new-dir',
        isSqlite: false
    },
    'ldk-node': {
        implementation: 'ldk-node',
        ldkNetwork: 'mainnet',
        ldkNodeDir: 'new-dir',
        ldkMnemonic: 'ldk words',
        nickname: 'general.defaultNodeNickname'
    }
};

const persistedSettings = () =>
    JSON.parse(mockKeychain.items.get(SETTINGS_ITEM) as string);

// A launch whose settings read fails: the store holds the defaults, and
// Wallet.tsx marks the session logged in (loginRequired is false against
// the lock-less defaults) before resetting to IntroSplash
const launchWithFailedRead = async (
    settings: Record<string, any> = storedSettings
) => {
    mockKeychain.items.set(SETTINGS_ITEM, JSON.stringify(settings));
    mockKeychain.failSettingsRead = true;
    const store = new SettingsStore();
    await store.getSettings();
    expect(store.settingsLoadFailed).toBe(true);
    expect(store.settings.nodes).toBeUndefined();
    expect(store.loginRequired()).toBeFalsy();
    store.setLoginStatus(true);
    return store;
};

// Stands in for node creation, which takes seconds. `during` runs while
// the node is being created. createLndWallet marks lnd as running for
// its directory on the store, as the real one does.
const mockCreation = (store: SettingsStore, during: () => void = () => {}) => {
    mockedCreateLndWallet.mockImplementation(async () => {
        during();
        store.embeddedLndStarted = true;
        store.justCreatedNodeDir = 'new-dir';
        return {
            wallet: { admin_macaroon: 'macaroon' },
            seed: { cipher_seed_mnemonic: ['abandon', 'ability'] },
            randomBase64: 'password'
        };
    });
    mockedCreateLdkNodeWallet.mockImplementation(async () => {
        during();
        return { mnemonic: 'ldk words' };
    });
};

const makeParams = (store: SettingsStore, implementation: string) => ({
    settingsStore: store,
    enableCashu: true,
    clipboard: true,
    fiatEnabled: true,
    selectedCurrency: 'USD',
    fiatRatesSource: 'Zeus',
    initialMintUrls: ['https://mint.example'],
    implementation,
    onChoosingPeers: jest.fn(),
    onCreatingWallet: jest.fn(),
    onError: jest.fn(),
    onSuccess: jest.fn()
});

let errorSpy: jest.SpyInstance;

beforeEach(() => {
    jest.clearAllMocks();
    mockKeychain.items.clear();
    mockKeychain.failSettingsRead = false;
    mockedWaitForRpcReady.mockResolvedValue(undefined);
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
    // getSettings logs and falls back to the defaults when its load path
    // throws, for example on a stale MigrationUtils stub; fail on that
    // rather than pass without the real load running
    expect(
        errorSpy.mock.calls.filter(
            ([message]) => message === 'Could not load settings'
        )
    ).toEqual([]);
    jest.restoreAllMocks();
});

describe.each(['embedded-lnd', 'ldk-node'])(
    'createOnboardingWallet (%s) with the real SettingsStore',
    (implementation) => {
        it('saves the new wallet with the onboarding choices on a fresh install', async () => {
            const store = new SettingsStore();
            await store.getSettings();
            mockCreation(store);
            const params = makeParams(store, implementation);

            await createOnboardingWallet(params);

            const persisted = persistedSettings();
            expect(persisted.nodes).toEqual([newNodes[implementation]]);
            expect(persisted.fiat).toBe('USD');
            expect(persisted.privacy.clipboard).toBe(true);
            expect(persisted.ecash.enableCashu).toBe(true);
            expect(persisted.ecash.initialMintUrls).toEqual([
                'https://mint.example'
            ]);
            expect(params.onSuccess).toHaveBeenCalledTimes(1);
            expect(params.onError).not.toHaveBeenCalled();
            // Wallet connects to the new wallet and reuses its node
            expect(mockedStopLdkNode).not.toHaveBeenCalled();
            expect(mockedStopLnd).not.toHaveBeenCalled();
            expect(mockedWaitForRpcReady).not.toHaveBeenCalled();
            expect(store.justCreatedNodeDir).toBeDefined();
            if (implementation === 'ldk-node') {
                expect(store.ldkNodeStarted).toBe(true);
            }
        });

        // The read recovers after the last onboarding screen loaded the
        // settings, so the write re-reads the user's real wallet list
        it('keeps the stored wallets when the settings read recovers during creation', async () => {
            const store = await launchWithFailedRead();
            mockCreation(store, () => {
                mockKeychain.failSettingsRead = false;
            });
            const params = makeParams(store, implementation);

            await createOnboardingWallet(params);

            const persisted = persistedSettings();
            expect(persisted.nodes).toEqual([
                existingNode,
                newNodes[implementation]
            ]);
            // The onboarding screens showed the defaults in place of the
            // user's settings, so those choices are not applied over them
            expect(persisted.selectedNode).toBe(0);
            expect(persisted.fiatEnabled).toBe(false);
            expect(persisted.fiat).toBe('EUR');
            expect(persisted.privacy).toEqual({
                clipboard: false,
                lurkerMode: true
            });
            expect(persisted.ecash).toEqual({ enableCashu: false });
            expect(params.onSuccess).toHaveBeenCalledTimes(1);
            expect(params.onError).not.toHaveBeenCalled();
            // The user's wallet stays selected, so the new node is stopped
            // and nothing marks it for Wallet to reuse
            expect(store.justCreatedNodeDir).toBeUndefined();
            expect(store.loggedIn).toBe(false);
            expect(store.posStatus).toBe('unselected');
            expect(store.loginRequired()).toBeFalsy();
            if (implementation === 'ldk-node') {
                expect(mockedStopLdkNode).toHaveBeenCalledTimes(1);
                expect(mockedStopLnd).not.toHaveBeenCalled();
                expect(mockedWaitForRpcReady).not.toHaveBeenCalled();
                expect(store.ldkNodeStarted).toBe(false);
            } else {
                expect(mockedWaitForRpcReady).toHaveBeenCalledTimes(1);
                expect(mockedStopLnd).toHaveBeenCalledTimes(1);
                expect(
                    mockedWaitForRpcReady.mock.invocationCallOrder[0]
                ).toBeLessThan(mockedStopLnd.mock.invocationCallOrder[0]);
                expect(mockedStopLdkNode).not.toHaveBeenCalled();
            }
        });

        it('requires the Lockscreen again when a stored PIN is recovered during creation', async () => {
            const pinVerifier = {
                kdf: 'pbkdf2-sha256',
                salt: 'aa',
                hash: 'bb'
            };
            const store = await launchWithFailedRead({
                ...storedSettings,
                pinVerifier
            });
            mockCreation(store, () => {
                mockKeychain.failSettingsRead = false;
            });
            const params = makeParams(store, implementation);

            await createOnboardingWallet(params);

            expect(persistedSettings().pinVerifier).toEqual(pinVerifier);
            expect(params.onSuccess).toHaveBeenCalledTimes(1);
            expect(params.onError).not.toHaveBeenCalled();
            expect(store.loggedIn).toBe(false);
            expect(store.posStatus).toBe('unselected');
            expect(store.loginRequired()).toBe(true);
        });

        it('requires the Lockscreen again when a stored PIN is recovered before creation', async () => {
            const pinVerifier = {
                kdf: 'pbkdf2-sha256',
                salt: 'aa',
                hash: 'bb'
            };
            const store = await launchWithFailedRead({
                ...storedSettings,
                pinVerifier
            });
            // Onboarding screens call getSettings() on focus; if the read
            // recovers before Create is tapped, nodes and pinVerifier are
            // already in memory while loggedIn is still true from launch
            mockKeychain.failSettingsRead = false;
            await store.getSettings();
            expect(store.settings.nodes).toEqual([existingNode]);
            expect(store.loggedIn).toBe(true);
            mockCreation(store);
            const params = makeParams(store, implementation);

            await createOnboardingWallet(params);

            expect(params.onSuccess).toHaveBeenCalledTimes(1);
            expect(params.onError).not.toHaveBeenCalled();
            expect(mockedCreateLndWallet).not.toHaveBeenCalled();
            expect(mockedCreateLdkNodeWallet).not.toHaveBeenCalled();
            expect(store.loggedIn).toBe(false);
            expect(store.posStatus).toBe('unselected');
            expect(store.loginRequired()).toBe(true);
        });

        it('reports an error and stops the node when the settings write is refused', async () => {
            const store = await launchWithFailedRead();
            mockCreation(store);
            const setConnectingStatus = jest.spyOn(
                store,
                'setConnectingStatus'
            );
            const params = makeParams(store, implementation);

            await createOnboardingWallet(params);

            expect(persistedSettings()).toEqual(storedSettings);
            expect(params.onError).toHaveBeenCalledTimes(1);
            expect(params.onSuccess).not.toHaveBeenCalled();
            expect(setConnectingStatus).not.toHaveBeenCalled();
            if (implementation === 'ldk-node') {
                expect(mockedStopLdkNode).toHaveBeenCalledTimes(1);
                expect(mockedStopLnd).not.toHaveBeenCalled();
                expect(mockedWaitForRpcReady).not.toHaveBeenCalled();
                expect(store.ldkNodeStarted).toBe(false);
            } else {
                expect(mockedWaitForRpcReady).toHaveBeenCalledTimes(1);
                expect(mockedStopLnd).toHaveBeenCalledTimes(1);
                expect(
                    mockedWaitForRpcReady.mock.invocationCallOrder[0]
                ).toBeLessThan(mockedStopLnd.mock.invocationCallOrder[0]);
                expect(mockedStopLdkNode).not.toHaveBeenCalled();
            }
            // Wallet must not take the stopped node for a running one
            expect(store.justCreatedNodeDir).toBeUndefined();
        });
    }
);
