jest.mock('./Stores', () => ({
    activityStore: {
        getSortedActivity: jest.fn(),
        refreshActivity: jest.fn().mockResolvedValue(undefined)
    },
    nodeInfoStore: { nodeInfo: {} },
    connectivityStore: {
        start: jest.fn(),
        stop: jest.fn(),
        onReconnect: jest.fn()
    }
}));
jest.mock('./SettingsStore', () => ({
    DEFAULT_NOSTR_RELAYS: [
        'wss://relay.one',
        'wss://relay.two',
        'wss://relay.three',
        'wss://relay.four'
    ]
}));
// fetchLnurlUrl fetches through config({ followRedirect: false })
const mockBlobUtilFetch = jest.fn();
jest.mock('react-native-blob-util', () => ({
    fetch: (...args: any[]) => mockBlobUtilFetch(...args),
    config: () => ({
        fetch: (...args: any[]) => mockBlobUtilFetch(...args)
    })
}));
// a real InvoicesStore backs the sweep isolation tests
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        createInvoice: jest.fn(),
        getNewAddress: jest.fn(),
        isLNDBased: jest.fn(() => false),
        supportsFlowLSP: jest.fn(() => false),
        supportsOnchainReceiving: jest.fn(() => false)
    }
}));
jest.mock('../ldknode/LdkNodeInjection', () => ({}));
jest.mock('@nostr-dev-kit/ndk', () => ({
    __esModule: true,
    default: jest.fn(),
    normalizeRelayUrl:
        jest.requireActual('@nostr-dev-kit/ndk').normalizeRelayUrl
}));
jest.mock('../utils/NostrUtils', () => ({}));
jest.mock('../utils/NostrMintBackup', () => ({
    deriveMintBackupKeypair: jest.fn(),
    backupMintsToNostr: jest.fn(),
    restoreMintsFromNostr: jest.fn()
}));
jest.mock('../utils/MigrationUtils', () => ({
    migrateCashuSeedVersion: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/ThemeUtils', () => ({}));
jest.mock('../utils/LocaleUtils');
jest.mock('../NavigationService', () => ({}));
jest.mock('../cashu-cdk', () => ({
    isAvailable: jest.fn(() => true),
    initializeWallet: jest.fn().mockResolvedValue(undefined),
    melt: jest.fn(),
    isValidToken: jest.fn(),
    checkMeltQuote: jest.fn(),
    createMeltQuote: jest.fn(),
    getMintBalance: jest.fn(),
    addMint: jest.fn(),
    getMintUrls: jest.fn(),
    removeMint: jest.fn().mockResolvedValue(undefined),
    getDatabasePath: jest.fn().mockResolvedValue(''),
    deleteWalletDatabase: jest.fn().mockResolvedValue(true),
    getBalances: jest.fn().mockResolvedValue({}),
    getTotalBalance: jest.fn().mockResolvedValue(0),
    listTransactions: jest.fn().mockResolvedValue([]),
    receive: jest.fn(),
    recoverIncompleteSagas: jest.fn(),
    recoverOnDemandMint: jest.fn(),
    restoreLostProofs: jest.fn()
}));
jest.mock('../storage', () => ({
    setItem: jest.fn().mockResolvedValue(true),
    getItem: jest.fn(),
    removeItem: jest.fn().mockResolvedValue(true),
    getRawItem: jest.fn(),
    removeRawItem: jest.fn().mockResolvedValue(undefined),
    KEY_PREFIX: 'zeus:'
}));

import { Alert, Platform } from 'react-native';
import { validateMnemonic } from '@scure/bip39';
import NDK from '@nostr-dev-kit/ndk';
import CashuStore, { CashuPaymentPlan } from './CashuStore';
import InvoicesStore from './InvoicesStore';
import BackendUtils from '../utils/BackendUtils';
import CashuPayment from '../models/CashuPayment';
import CashuToken from '../models/CashuToken';
import { activityStore, connectivityStore, nodeInfoStore } from './Stores';
import Storage, { getRawItem } from '../storage';
import CashuDevKit from '../cashu-cdk';
import {
    backupMintsToNostr,
    deriveMintBackupKeypair
} from '../utils/NostrMintBackup';
import { sha256StringToHex } from '../utils/HashingUtils';
import { BIP39_WORD_LIST } from '../utils/Bip39Utils';
import Bolt11Utils from '../utils/Bolt11Utils';
import * as SchedulingUtils from '../utils/SchedulingUtils';

// BIP-39 zero-entropy test vector, never a real wallet.
const mnemonic = `${'abandon '.repeat(11)}about`;
const words = mnemonic.split(' ');
const newStore = () =>
    new CashuStore(
        { implementation: 'lnd' } as any,
        {} as any,
        {} as any,
        {} as any
    );

describe('CashuStore synchronizable seed recovery', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        Platform.OS = 'ios';
        (getRawItem as jest.Mock).mockReset();
        (Storage.getItem as jest.Mock).mockReset().mockResolvedValue(false);
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('aborts on a read failure and recovers the original seed on retry', async () => {
        const store = newStore();
        (getRawItem as jest.Mock)
            .mockRejectedValueOnce(new Error('keychain unavailable'))
            .mockResolvedValueOnce(JSON.stringify(words));

        expect(await store.initializeCDK()).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(store.cdkInitialized).toBe(false);
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();

        expect(await store.initializeCDK()).toBe(true);
        expect(getRawItem).toHaveBeenCalledWith(
            'zeus:lnd-cashu-seed-phrase',
            true
        );
        expect(store.seedPhrase).toEqual(words);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'lnd-cashu-seed-phrase',
            words
        );
        expect(Storage.setItem).toHaveBeenCalledWith(
            'lnd-cashu-seed-version',
            'v2-bip39'
        );
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledWith(
            mnemonic,
            'sat'
        );
    });

    it.each([
        '',
        'invalid json',
        'null',
        '{}',
        '[]',
        JSON.stringify(mnemonic),
        JSON.stringify([...words.slice(0, 11), 'abandon']),
        JSON.stringify(words.map((word) => [word]))
    ])('does not replace malformed stored seed %p', async (stored) => {
        (getRawItem as jest.Mock).mockResolvedValue(stored);
        const store = newStore();

        expect(await store.initializeCDK()).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    it('generates a new seed only after a confirmed miss', async () => {
        (getRawItem as jest.Mock).mockResolvedValue(null);
        const store = newStore();

        expect(await store.initializeCDK()).toBe(true);
        const generated = store.seedPhrase!.join(' ');
        expect(validateMnemonic(generated, BIP39_WORD_LIST)).toBe(true);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'lnd-cashu-seed-phrase',
            store.seedPhrase
        );
        expect(Storage.setItem).toHaveBeenCalledWith(
            'lnd-cashu-seed-version',
            'v2-bip39'
        );
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledWith(
            generated,
            'sat'
        );
    });

    it.each([
        ['seed phrase write rejects', 'lnd-cashu-seed-phrase', 'reject'],
        ['seed phrase write returns false', 'lnd-cashu-seed-phrase', false],
        ['seed version write rejects', 'lnd-cashu-seed-version', 'reject'],
        ['seed version write returns false', 'lnd-cashu-seed-version', false]
    ])(
        'does not initialize with a generated seed when the %s',
        async (_label, failingKey, result) => {
            (getRawItem as jest.Mock).mockResolvedValue(null);
            (Storage.setItem as jest.Mock).mockImplementation(async (key) => {
                if (key !== failingKey) return true;
                if (result === 'reject') {
                    throw new Error('write unavailable');
                }
                return result;
            });
            const store = newStore();

            expect(await store.initializeCDK()).toBe(false);
            expect(store.seedPhrase).toBeUndefined();
            expect(store.seedVersion).toBeUndefined();
            expect(store.cdkInitialized).toBe(false);
            expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
            if (failingKey === 'lnd-cashu-seed-phrase') {
                expect(Storage.setItem).not.toHaveBeenCalledWith(
                    'lnd-cashu-seed-version',
                    expect.anything()
                );
            }
        }
    );

    it('keeps using the recovered seed if local persistence fails', async () => {
        (getRawItem as jest.Mock).mockResolvedValue(JSON.stringify(words));
        (Storage.setItem as jest.Mock).mockRejectedValue(
            new Error('write unavailable')
        );
        const store = newStore();

        expect(await store.initializeCDK()).toBe(true);
        expect(store.seedPhrase).toEqual(words);
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledWith(
            mnemonic,
            'sat'
        );
    });

    it('does not consult the sync partition when a local seed is loaded', async () => {
        const store = newStore();
        store.seedPhrase = words;
        store.seedVersion = 'v2-bip39';

        expect(await store.initializeCDK()).toBe(true);
        expect(getRawItem).not.toHaveBeenCalled();
        // the seed in memory is not read again from the keychain
        expect(Storage.getItem).not.toHaveBeenCalled();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledWith(
            mnemonic,
            'sat'
        );
    });

    // Remote nodes never run initializeWallets, so claimToken reaches
    // initializeCDK with the stored seed still only in the keychain
    const storedSeed = (phrase: string) =>
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) =>
                ({
                    'lnd-cashu-seed-phrase': phrase,
                    'lnd-cashu-seed-version': 'v2-bip39'
                }[key] ?? false)
        );

    it('uses the stored seed when none is loaded', async () => {
        storedSeed(JSON.stringify(words));
        const store = newStore();

        expect(await store.initializeCDK()).toBe(true);
        expect(store.seedPhrase).toEqual(words);
        expect(store.seedVersion).toBe('v2-bip39');
        expect(getRawItem).not.toHaveBeenCalled();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledWith(
            mnemonic,
            'sat'
        );
    });

    it('does not replace a stored seed that is not valid BIP-39', async () => {
        const invalid = Array(12).fill('abandon');
        storedSeed(JSON.stringify(invalid));
        (getRawItem as jest.Mock).mockResolvedValue(null);
        const store = newStore();

        expect(await store.initializeCDK()).toBe(false);
        expect(store.seedPhrase).toEqual(invalid);
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    it('does not generate a seed when the stored one cannot be read', async () => {
        (Storage.getItem as jest.Mock).mockRejectedValue(
            new Error('keychain unavailable')
        );
        (getRawItem as jest.Mock).mockResolvedValue(null);
        const store = newStore();

        expect(await store.initializeCDK()).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    it.each([
        'invalid json',
        'null',
        '{}',
        '[]',
        JSON.stringify(mnemonic),
        JSON.stringify(words.map((word) => [word]))
    ])('does not replace a malformed local seed %p', async (stored) => {
        storedSeed(stored);
        (getRawItem as jest.Mock).mockResolvedValue(null);
        const store = newStore();

        expect(await store.initializeCDK()).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    // A v1 wallet in the shared 'lnd' namespace before its first CDK start
    const storedV1Seed = () =>
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) =>
                ({
                    'lnd-cashu-seed-version': 'v1',
                    'lnd-cashu-seed': 'AAAA'
                }[key] ?? false)
        );

    it.each([
        ['the v1 version and seed bytes', storedV1Seed],
        [
            'only the v1 version',
            () =>
                (Storage.getItem as jest.Mock).mockImplementation(
                    async (key: string) =>
                        key === 'lnd-cashu-seed-version' ? 'v1' : false
                )
        ],
        [
            'only seed bytes',
            () =>
                (Storage.getItem as jest.Mock).mockImplementation(
                    async (key: string) =>
                        key === 'lnd-cashu-seed' ? 'AAAA' : false
                )
        ]
    ])(
        'does not generate a seed over %s on a remote node',
        async (_, stored) => {
            Platform.OS = 'android';
            stored();
            const store = newStore();

            expect(await store.initializeCDK()).toBe(false);
            expect(store.seedPhrase).toBeUndefined();
            expect(Storage.setItem).not.toHaveBeenCalled();
            expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
        }
    );

    it.each([
        [
            'in-memory seed bytes',
            (store: CashuStore) => {
                store.seed = new Uint8Array([1]);
            }
        ],
        [
            'in-memory v1 version',
            (store: CashuStore) => {
                store.seedVersion = 'v1';
            }
        ]
    ])(
        'does not generate a seed over %s when storage is empty',
        async (_, seedMemory) => {
            Platform.OS = 'android';
            const store = newStore();
            seedMemory(store);

            expect(await store.initializeCDK()).toBe(false);
            expect(store.seedPhrase).toBeUndefined();
            expect(Storage.setItem).not.toHaveBeenCalled();
            expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
        }
    );

    it('still derives a v1 wallet seed from its LND seed', async () => {
        storedV1Seed();
        const store = new CashuStore(
            {
                implementation: 'embedded-lnd',
                seedPhrase: Array(24).fill('abandon')
            } as any,
            {} as any,
            {} as any,
            {} as any
        );

        expect(await store.initializeCDK()).toBe(true);
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledTimes(1);
    });

    it('tells the user a legacy v1 seed blocks a claim', async () => {
        Platform.OS = 'android';
        storedV1Seed();
        const store = newStore();

        const result = await store.claimToken('cashuA', {
            mint: 'https://mint.example'
        } as any);

        expect(result).toEqual({
            success: false,
            errorMessage: 'stores.CashuStore.storedLegacySeed'
        });
    });

    it('tells the user a legacy v1 seed blocks adding a mint', async () => {
        Platform.OS = 'android';
        storedV1Seed();
        const store = newStore();

        await store.addMint('https://mint.example');

        expect(store.error_msg).toBe('stores.CashuStore.storedLegacySeed');
    });

    it('tells the user an unreadable stored seed blocks a claim', async () => {
        Platform.OS = 'android';
        (Storage.getItem as jest.Mock).mockRejectedValue(
            new Error('keychain unavailable')
        );
        const store = newStore();

        const result = await store.claimToken('cashuA', {
            mint: 'https://mint.example'
        } as any);

        expect(result).toEqual({
            success: false,
            errorMessage: 'stores.CashuStore.storedSeedUnusable'
        });
    });

    it('tells the user an unreadable stored seed blocks adding a mint', async () => {
        Platform.OS = 'android';
        (Storage.getItem as jest.Mock).mockRejectedValue(
            new Error('keychain unavailable')
        );
        const store = newStore();

        await store.addMint('https://mint.example');

        expect(store.error_msg).toBe('stores.CashuStore.storedSeedUnusable');
    });

    it('reports storedSeedUnusable when reading legacy seed keys fails', async () => {
        Platform.OS = 'android';
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) => {
                if (key === 'lnd-cashu-seed') {
                    throw new Error('keychain unavailable');
                }
                return false;
            }
        );
        const store = newStore();

        const result = await store.claimToken('cashuA', {
            mint: 'https://mint.example'
        } as any);

        expect(result).toEqual({
            success: false,
            errorMessage: 'stores.CashuStore.storedSeedUnusable'
        });
    });

    it('clears the stored-seed error on a later init failure', async () => {
        Platform.OS = 'android';
        (Storage.getItem as jest.Mock).mockRejectedValueOnce(
            new Error('keychain unavailable')
        );
        const store = newStore();

        expect(await store.initializeCDK()).toBe(false);

        (Storage.getItem as jest.Mock).mockResolvedValue(false);
        (CashuDevKit.initializeWallet as jest.Mock).mockRejectedValueOnce(
            new Error('database locked')
        );

        const result = await store.claimToken('cashuA', {
            mint: 'https://mint.example'
        } as any);

        expect(result).toEqual({
            success: false,
            errorMessage: 'CDK wallet not initialized'
        });
    });

    it('clears the stored-seed error on reset', async () => {
        Platform.OS = 'android';
        storedV1Seed();
        const store = newStore();

        expect(await store.initializeCDK()).toBe(false);
        expect((store as any).storedSeedBlockReason).toBe('legacyV1');

        store.reset();

        expect((store as any).storedSeedBlockReason).toBeUndefined();
    });

    it('keeps the generic message when CDK fails to open the wallet', async () => {
        Platform.OS = 'android';
        (CashuDevKit.initializeWallet as jest.Mock).mockRejectedValueOnce(
            new Error('database locked')
        );
        const store = newStore();

        await store.addMint('https://mint.example');

        expect(store.error_msg).toBe('stores.CashuStore.errorAddingMint');
    });

    it('does not read the sync partition on Android', async () => {
        Platform.OS = 'android';

        expect(await newStore().initializeCDK()).toBe(true);
        expect(getRawItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledTimes(1);
    });

    it('does not apply a delayed loadStoredSeed after reset', async () => {
        Platform.OS = 'android';
        let resolvePhrase!: (value: string | false) => void;
        (Storage.getItem as jest.Mock).mockImplementation((key: string) => {
            if (key === 'lnd-cashu-seed-version') {
                return Promise.resolve('v2-bip39');
            }
            if (key === 'lnd-cashu-seed-phrase') {
                return new Promise((resolve) => {
                    resolvePhrase = resolve;
                });
            }
            return Promise.resolve(false);
        });
        const store = newStore();

        const init = store.initializeCDK();
        store.reset();
        resolvePhrase(JSON.stringify(words));

        expect(await init).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(store.seedVersion).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    it('does not continue after a loadStoredSeed miss if the wallet changed', async () => {
        Platform.OS = 'android';
        let resolvePhrase!: (value: string | false) => void;
        (Storage.getItem as jest.Mock).mockImplementation((key: string) => {
            if (key === 'walletA-cashu-seed-phrase') {
                return new Promise((resolve) => {
                    resolvePhrase = resolve;
                });
            }
            return Promise.resolve(false);
        });
        const settingsStore: any = {
            implementation: 'lnd',
            lndDir: 'walletA'
        };
        const store = new CashuStore(
            settingsStore,
            {} as any,
            {} as any,
            {} as any
        );

        const init = store.initializeCDK();
        settingsStore.lndDir = 'walletB';
        resolvePhrase(false);

        expect(await init).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    it('does not generate a seed under the next wallet if switched during hasLegacySeed', async () => {
        Platform.OS = 'android';
        let resolveLegacy!: (value: string | false) => void;
        const legacyRequested = new Promise<void>((resolve) => {
            (Storage.getItem as jest.Mock).mockImplementation((key: string) => {
                if (key === 'walletA-cashu-seed') {
                    resolve();
                    return new Promise((res) => {
                        resolveLegacy = res;
                    });
                }
                return Promise.resolve(false);
            });
        });
        const settingsStore: any = {
            implementation: 'lnd',
            lndDir: 'walletA'
        };
        const store = new CashuStore(
            settingsStore,
            {} as any,
            {} as any,
            {} as any
        );

        const init = store.initializeCDK();
        await legacyRequested;
        settingsStore.lndDir = 'walletB';
        resolveLegacy(false);

        expect(await init).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    it('does not set storedSeedBlockReason when a stale read fails after reset', async () => {
        Platform.OS = 'android';
        let rejectPhrase!: (err: Error) => void;
        (Storage.getItem as jest.Mock).mockImplementation((key: string) => {
            if (key === 'lnd-cashu-seed-phrase') {
                return new Promise((_, reject) => {
                    rejectPhrase = reject;
                });
            }
            return Promise.resolve(false);
        });
        const store = newStore();

        const init = store.initializeCDK();
        store.reset();
        rejectPhrase(new Error('keychain unavailable'));

        expect(await init).toBe(false);
        expect((store as any).storedSeedBlockReason).toBeUndefined();
    });

    it('does not set storedSeedBlockReason when a stale legacy check resolves after reset', async () => {
        Platform.OS = 'android';
        let resolveLegacy!: (value: string | false) => void;
        const legacyRequested = new Promise<void>((resolve) => {
            (Storage.getItem as jest.Mock).mockImplementation((key: string) => {
                if (key === 'lnd-cashu-seed') {
                    resolve();
                    return new Promise((res) => {
                        resolveLegacy = res;
                    });
                }
                return Promise.resolve(false);
            });
        });
        const store = newStore();

        const init = store.initializeCDK();
        await legacyRequested;
        store.reset();
        resolveLegacy('AAAA');

        expect(await init).toBe(false);
        expect((store as any).storedSeedBlockReason).toBeUndefined();
    });

    it('does not apply a delayed sync-partition recovery after reset', async () => {
        Platform.OS = 'ios';
        let resolveSync!: (value: string | null) => void;
        const syncRequested = new Promise<void>((resolve) => {
            (getRawItem as jest.Mock).mockImplementation(() => {
                resolve();
                return new Promise((res) => {
                    resolveSync = res;
                });
            });
        });
        const store = newStore();

        const init = store.initializeCDK();
        await syncRequested;
        store.reset();
        resolveSync(JSON.stringify(words));

        expect(await init).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(store.seedVersion).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });

    it('does not repopulate seedPhrase if reset runs while persisting a generated seed', async () => {
        Platform.OS = 'android';
        let resolveWrite!: (value: boolean) => void;
        const writeStarted = new Promise<void>((resolve) => {
            (Storage.setItem as jest.Mock).mockImplementation((key: string) => {
                if (key === 'lnd-cashu-seed-phrase') {
                    resolve();
                    return new Promise((res) => {
                        resolveWrite = res;
                    });
                }
                return Promise.resolve(true);
            });
        });
        const store = newStore();

        const init = store.initializeCDK();
        await writeStarted;
        store.reset();
        resolveWrite(true);

        expect(await init).toBe(false);
        expect(store.seedPhrase).toBeUndefined();
        expect(store.seedVersion).toBeUndefined();
        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
    });
});

describe('CashuStore pending item checks before init', () => {
    // Activity and Activity Export call checkPendingItems before Cashu has
    // initialized, e.g. with no node running
    afterEach(() => jest.restoreAllMocks());

    it('starts with no mints', () => {
        expect(newStore().mintUrls).toEqual([]);
    });

    it('checkPendingItems runs its sweep on a fresh store', async () => {
        let task: (() => unknown) | undefined;
        jest.spyOn(SchedulingUtils, 'runWhenIdle').mockImplementation((t) => {
            task = t;
            return () => {};
        });
        const store = newStore();
        const checkInvoicePaid = jest.spyOn(store, 'checkInvoicePaid');
        const checkTokenSpent = jest.spyOn(store, 'checkTokenSpent');

        await store.checkPendingItems();
        await expect(task!()).resolves.toBeUndefined();

        expect(checkInvoicePaid).not.toHaveBeenCalled();
        expect(checkTokenSpent).not.toHaveBeenCalled();
    });

    it('checkPendingItems reconciles pending melts and survives a failure', async () => {
        let task: (() => unknown) | undefined;
        jest.spyOn(SchedulingUtils, 'runWhenIdle').mockImplementation((t) => {
            task = t;
            return () => {};
        });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        const store = newStore();
        const reconcile = jest
            .spyOn(store, 'reconcilePendingMelts')
            .mockRejectedValue(new Error('mint unreachable'));

        await store.checkPendingItems();
        await expect(task!()).resolves.toBeUndefined();

        expect(reconcile).toHaveBeenCalledTimes(1);
    });

    it('checkSentTokensSpentStatus reports no updates on a fresh store', async () => {
        const store = newStore();
        store.sentTokens = [
            { spent: false, mint: 'https://mint.example.com' }
        ] as any;
        const checkTokenSpent = jest.spyOn(store, 'checkTokenSpent');

        await expect(store.checkSentTokensSpentStatus()).resolves.toBe(false);
        // No mints are configured yet, so the token's mint is not polled
        expect(checkTokenSpent).not.toHaveBeenCalled();
    });

    it('checkSentTokensSpentStatus marks a claimed token spent and refreshes activity', async () => {
        const store = newStore();
        const token = {
            spent: false,
            mint: 'https://mint.example.com',
            encodedToken: 'cashuB-claimed'
        } as any;
        store.sentTokens = [token];
        store.mintUrls = ['https://mint.example.com'];
        jest.spyOn(store, 'checkTokenSpent').mockResolvedValue(true);
        const markTokenSpent = jest
            .spyOn(store, 'markTokenSpent')
            .mockResolvedValue(token);
        (activityStore.refreshActivity as jest.Mock).mockClear();

        await expect(store.checkSentTokensSpentStatus()).resolves.toBe(true);

        expect(markTokenSpent).toHaveBeenCalledWith(token);
        expect(activityStore.refreshActivity).toHaveBeenCalledTimes(1);
    });

    it('checkSentTokensSpentStatus leaves activity alone when nothing was claimed', async () => {
        const store = newStore();
        store.sentTokens = [
            { spent: false, mint: 'https://mint.example.com' }
        ] as any;
        store.mintUrls = ['https://mint.example.com'];
        jest.spyOn(store, 'checkTokenSpent').mockResolvedValue(false);
        (activityStore.refreshActivity as jest.Mock).mockClear();

        await expect(store.checkSentTokensSpentStatus()).resolves.toBe(false);

        expect(activityStore.refreshActivity).not.toHaveBeenCalled();
    });

    it('checkPendingItems refreshes activity once a sent token is found spent', async () => {
        let task: (() => unknown) | undefined;
        jest.spyOn(SchedulingUtils, 'runWhenIdle').mockImplementation((t) => {
            task = t;
            return () => {};
        });
        const store = newStore();
        const token = {
            spent: false,
            mint: 'https://mint.example.com'
        } as any;
        store.sentTokens = [token];
        store.mintUrls = ['https://mint.example.com'];
        jest.spyOn(store, 'recoverIncompleteSagas').mockResolvedValue(
            undefined as any
        );
        jest.spyOn(store, 'reconcilePendingMelts').mockResolvedValue(
            undefined as any
        );
        jest.spyOn(store, 'checkTokenSpent').mockResolvedValue(true);
        jest.spyOn(store, 'markTokenSpent').mockResolvedValue(token);
        (activityStore.refreshActivity as jest.Mock).mockClear();

        await store.checkPendingItems();
        await task!();

        expect(activityStore.refreshActivity).toHaveBeenCalledTimes(1);
    });
});

describe('CashuStore markTokenSpent', () => {
    beforeEach(() => {
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
    });

    const sentToken = {
        mint: 'https://mint.example.com',
        memo: 'lunch',
        unit: 'sat',
        sent: true,
        spent: false,
        value: 21,
        encodedToken: 'cashuBsent',
        created_at: 1700000000
    };

    it('marks a token the wallet sent as spent', async () => {
        const store = newStore();
        store.sentTokens = [sentToken] as any;

        const updated = await store.markTokenSpent(sentToken as any);

        expect(updated).toMatchObject({ ...sentToken, spent: true });
        expect(store.sentTokens).toEqual([updated]);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'lnd-cashu-sent-tokens',
            store.sentTokens
        );
    });

    it('keeps the sent record when the same token is scanned back in', async () => {
        const store = newStore();
        store.sentTokens = [sentToken] as any;

        // as built by handleAnything: no sent flag, no creation date
        const updated = await store.markTokenSpent({
            mint: sentToken.mint,
            memo: sentToken.memo,
            unit: 'sat',
            value: 21,
            encodedToken: sentToken.encodedToken
        } as any);

        expect(updated).toMatchObject({ ...sentToken, spent: true });
        expect(store.sentTokens).toEqual([updated]);
    });

    it('does not record a scanned token as sent', async () => {
        const store = newStore();
        store.sentTokens = [sentToken] as any;

        const updated = await store.markTokenSpent({
            mint: sentToken.mint,
            memo: 'made up',
            unit: 'sat',
            value: 2097152,
            encodedToken: 'cashuBscanned'
        } as any);

        expect(updated.spent).toBe(true);
        expect(updated.encodedToken).toBe('cashuBscanned');
        expect(store.sentTokens).toEqual([sentToken]);
        expect(Storage.setItem).not.toHaveBeenCalled();
    });
});

describe('CashuStore checkAndSweepMints', () => {
    const storeWith = (settings: any) => {
        const store = new CashuStore(
            { settings } as any,
            {} as any,
            { channels: [{}] } as any,
            {} as any
        );
        store.mintUrls = ['https://mint.example.com'];
        store.mintBalances = { 'https://mint.example.com': 50000 };
        const sweepMint = jest
            .spyOn(store, 'sweepMint')
            .mockResolvedValue(undefined as any);
        return { store, sweepMint };
    };

    afterEach(() => jest.restoreAllMocks());

    it('does nothing when settings have no ecash key', async () => {
        const { store, sweepMint } = storeWith({});
        await expect(store.checkAndSweepMints()).resolves.toBeUndefined();
        expect(sweepMint).not.toHaveBeenCalled();
    });

    it('does nothing when automatic sweep is off', async () => {
        const { store, sweepMint } = storeWith({
            ecash: { automaticallySweep: false, sweepThresholdSats: 10000 }
        });
        await store.checkAndSweepMints();
        expect(sweepMint).not.toHaveBeenCalled();
    });

    it('sweeps a mint whose balance exceeds the threshold', async () => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        const { store, sweepMint } = storeWith({
            ecash: { automaticallySweep: true, sweepThresholdSats: 10000 }
        });
        await store.checkAndSweepMints();
        expect(sweepMint).toHaveBeenCalledWith('https://mint.example.com', {
            background: true
        });
    });
});

describe('CashuStore auto-sweep and the shared loading and error state', () => {
    const mintUrl = 'https://mint.example.com';
    const otherError = 'stores.CashuStore.errorPayingInvoice';

    const sweepingStore = () => {
        const store: any = new CashuStore(
            {
                implementation: 'lnd',
                lndDir: 'lnd',
                settings: {
                    ecash: { automaticallySweep: true, sweepThresholdSats: 100 }
                }
            } as any,
            {
                createInvoice: jest.fn().mockResolvedValue({
                    paymentRequest: 'lnbc10n1psweepinvoice'
                })
            } as any,
            { channels: [{}] } as any,
            {} as any
        );
        store.cdkInitialized = true;
        store.mintUrls = [mintUrl];
        store.mintBalances = { [mintUrl]: 1000 };
        store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
        store.isOwnInvoicePaid = jest.fn().mockResolvedValue(true);
        store.estimateMeltInputFee = jest.fn().mockResolvedValue(0);
        return store;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        (CashuDevKit.getMintBalance as jest.Mock).mockResolvedValue(1000);
        (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            amount: 990,
            fee_reserve: 10,
            expiry: 9999999999
        });
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Paid',
            amount: 990
        });
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('leaves loading set by another operation when it ends', async () => {
        const store = sweepingStore();
        // e.g. ReceiveEcash waiting on getPayReq
        store.loading = true;

        await store.checkAndSweepMints();

        expect(CashuDevKit.melt).toHaveBeenCalled();
        expect(store.loading).toBe(true);
    });

    it('does not set loading while it runs', async () => {
        const store = sweepingStore();
        const seen: boolean[] = [];
        store.invoicesStore.createInvoice.mockImplementation(async () => {
            seen.push(store.loading);
            return { paymentRequest: 'lnbc10n1psweepinvoice' };
        });

        await store.checkAndSweepMints();

        expect(seen).toEqual([false, false]);
        expect(store.loading).toBe(false);
    });

    it('keeps an error a foreground flow set before it ran', async () => {
        const store = sweepingStore();
        store.error = true;
        store.error_msg = otherError;

        await store.checkAndSweepMints();

        expect(CashuDevKit.melt).toHaveBeenCalled();
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(otherError);
    });

    it('fails without touching the shared loading or error', async () => {
        const store = sweepingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Failed',
            amount: 990
        });
        store.loading = true;
        store.error = true;
        store.error_msg = otherError;

        await store.checkAndSweepMints();

        expect(store.loading).toBe(true);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(otherError);
    });

    it('a failed auto-sweep sets no error of its own', async () => {
        const store = sweepingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Failed',
            amount: 990
        });

        await store.checkAndSweepMints();

        expect(store.loading).toBe(false);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBeUndefined();
    });

    it('a direct sweepMint still sets loading while it runs and clears it', async () => {
        const store = sweepingStore();
        const seen: boolean[] = [];
        store.invoicesStore.createInvoice.mockImplementation(async () => {
            seen.push(store.loading);
            return { paymentRequest: 'lnbc10n1psweepinvoice' };
        });

        await expect(store.sweepMint(mintUrl)).resolves.toBe(true);

        expect(seen).toEqual([true, true]);
        expect(store.loading).toBe(false);
    });

    it('a failed direct sweepMint still reports its error', async () => {
        const store = sweepingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Failed',
            amount: 990
        });

        await expect(store.sweepMint(mintUrl)).resolves.toBe(false);

        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toContain('stores.CashuStore.sweepError');
    });
});

describe('CashuStore mint list', () => {
    const listed = 'https://mint.example.com';
    // In CDK only through ensureMintAdded, e.g. after a self-custody receive
    const unlisted = 'https://unlisted.example.com';
    let cdkMints: string[];

    const storeWith = (mintUrls: string[]) => {
        const store = newStore();
        store.cdkInitialized = true;
        store.mintUrls = mintUrls;
        jest.spyOn(store, 'initializeWallet').mockResolvedValue({} as any);
        jest.spyOn(store, 'fetchMintInfo').mockResolvedValue(null as any);
        jest.spyOn(store, 'syncCDKBalances').mockResolvedValue(undefined);
        jest.spyOn(store, 'nostrBackupMints').mockResolvedValue(undefined);
        return store;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        cdkMints = [unlisted];
        (CashuDevKit.addMint as jest.Mock).mockImplementation(
            // CDK drops trailing slashes and lowercases scheme and host
            async (url: string) =>
                void cdkMints.push(url.replace(/\/+$/, '').toLowerCase())
        );
        (CashuDevKit.removeMint as jest.Mock).mockImplementation(
            async (url: string) =>
                void (cdkMints = cdkMints.filter((mint) => mint !== url))
        );
        (CashuDevKit.getMintUrls as jest.Mock).mockImplementation(async () => [
            ...cdkMints
        ]);
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        (CashuDevKit.removeMint as jest.Mock).mockReset();
        (CashuDevKit.removeMint as jest.Mock).mockResolvedValue(undefined);
        jest.restoreAllMocks();
    });

    it('addMint lists only the added mint, not other mints CDK holds', async () => {
        const store = storeWith([]);

        await store.addMint(listed);

        expect(store.mintUrls).toEqual([listed]);
        expect(store.selectedMintUrl).toBe(listed);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'lnd-cashu-mintUrls',
            JSON.stringify([listed])
        );
    });

    it('addMint keeps the mints already listed', async () => {
        const other = 'https://other.example.com';
        cdkMints.push(other);
        const store = storeWith([other]);

        await store.addMint(listed);

        expect(store.mintUrls).toEqual([other, listed]);
    });

    it("addMint lists CDK's form of the added URL", async () => {
        const store = storeWith([]);

        await store.addMint('https://Mint.Example.com/');

        expect(store.mintUrls).toEqual([listed]);
    });

    it('addMint lists a mint that CDK already had', async () => {
        const store = storeWith([]);
        (CashuDevKit.addMint as jest.Mock).mockResolvedValue(undefined);

        await store.addMint(unlisted);

        expect(store.mintUrls).toEqual([unlisted]);
    });

    it('removeMint does not list other mints CDK holds', async () => {
        const removed = 'https://removed.example.com';
        cdkMints.push(listed, removed);
        const store = storeWith([listed, removed]);
        store.selectedMintUrl = removed;

        await store.removeMint(removed);

        expect(store.mintUrls).toEqual([listed]);
        expect(store.selectedMintUrl).toBe(listed);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'lnd-cashu-mintUrls',
            JSON.stringify([listed])
        );
        expect(store.loading).toBe(false);
    });

    // Mint and CashuTools disable their buttons while loading, and reset()
    // does not clear it, so a failure must not leave it set
    it('removeMint clears loading when saving the mint list fails', async () => {
        cdkMints.push(listed);
        const store = storeWith([listed]);
        (Storage.setItem as jest.Mock).mockRejectedValue(
            new Error('write failed')
        );

        await expect(store.removeMint(listed)).rejects.toThrow('write failed');

        expect(CashuDevKit.removeMint).toHaveBeenCalledWith(listed);
        expect(store.loading).toBe(false);
    });

    it('removeMint clears loading when reading the CDK mint list fails', async () => {
        cdkMints.push(listed);
        const store = storeWith([listed]);
        (CashuDevKit.getMintUrls as jest.Mock).mockRejectedValue(
            new Error('CDK unavailable')
        );

        await expect(store.removeMint(listed)).rejects.toThrow(
            'CDK unavailable'
        );

        expect(CashuDevKit.removeMint).toHaveBeenCalledWith(listed);
        expect(store.loading).toBe(false);
    });

    it('removeMint clears loading when CDK fails to remove the mint', async () => {
        const store = storeWith([listed]);
        (CashuDevKit.removeMint as jest.Mock).mockRejectedValue(
            new Error('remove failed')
        );

        await expect(store.removeMint(listed)).rejects.toThrow('remove failed');

        expect(store.mintUrls).toEqual([listed]);
        expect(store.loading).toBe(false);
    });
});

describe('CashuStore sweepOfflinePendingTokens', () => {
    const mint = 'https://mint.example.com';
    const secretKey = 'aa'.repeat(32);

    const storeWithQueuedToken = (proofs: any[]) => {
        const store = new CashuStore(
            { implementation: 'lnd' } as any,
            {} as any,
            {} as any,
            {} as any
        );
        store.cdkInitialized = true;
        // initializeWallets() records the node dir it loaded the queue
        // from; the sweep skips while it differs from getNodeDir()
        (store as any).walletNodeDir = store.getNodeDir();
        // Queued while offline: the native decoder only resolves proofs of
        // a mint that is already in the wallet
        store.offlinePendingTokens = [
            new CashuToken({
                mint,
                unit: 'sat',
                value: 21000,
                encodedToken: 'cashuBtoken',
                proofs
            })
        ];
        jest.spyOn(store, 'isOffline', 'get').mockReturnValue(false);
        jest.spyOn(store as any, 'ensureMintAdded').mockResolvedValue(
            undefined
        );
        jest.spyOn(store, 'syncCDKBalances').mockResolvedValue(undefined);
        jest.spyOn(store, 'deriveCashuSecretKey').mockReturnValue(secretKey);
        // receiveTokenCDK is not stubbed: the key has to reach CDK
        (CashuDevKit.receive as jest.Mock).mockReset().mockResolvedValue(21000);
        return store;
    };

    beforeEach(() => {
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('offers CDK our key for a token decoded before its mint was added', async () => {
        const store = storeWithQueuedToken([]);

        await store.sweepOfflinePendingTokens();

        expect((CashuDevKit.receive as jest.Mock).mock.calls).toStrictEqual([
            ['cashuBtoken', { p2pk_signing_keys: [secretKey] }]
        ]);
        expect((store as any).ensureMintAdded).toHaveBeenCalledWith(mint);
        expect(store.offlinePendingTokens).toEqual([]);
    });

    it('offers CDK our key for a token with unlocked proofs', async () => {
        const store = storeWithQueuedToken([
            { amount: 21000, secret: 'plain-secret', C: '02ab', id: '00ff' }
        ]);

        await store.sweepOfflinePendingTokens();

        expect((CashuDevKit.receive as jest.Mock).mock.calls).toStrictEqual([
            ['cashuBtoken', { p2pk_signing_keys: [secretKey] }]
        ]);
    });

    it('still receives a token when there is no seed to derive a key from', async () => {
        const store = storeWithQueuedToken([]);
        (store.deriveCashuSecretKey as jest.Mock).mockReturnValue(null);

        await store.sweepOfflinePendingTokens();

        expect((CashuDevKit.receive as jest.Mock).mock.calls).toStrictEqual([
            ['cashuBtoken', { p2pk_signing_keys: [] }]
        ]);
        expect(store.offlinePendingTokens).toEqual([]);
    });

    describe('with a mint that cannot be reached', () => {
        const { mapCDKError } = jest.requireActual('../cashu-cdk/CashuDevKit');
        const deadMint = 'https://dead.example';
        const liveMint = 'https://live.example';

        // What CDK's HTTP client reports for a refused connection or a
        // failed DNS lookup, as the native modules reject it
        const transportError = (mintUrl: string) =>
            mapCDKError({
                code: 'NETWORK_ERROR',
                message: `Http transport error None: error sending request for url (${mintUrl}/v1/swap)`
            });

        // CDK's Error::Timeout, "Operation timeout", as the native modules
        // reject it. It has no protocol code (50000 over the FFI)
        const timeoutRejection = {
            code: 'GENERIC_ERROR',
            message: 'Operation timeout'
        };
        const timeoutError = () => mapCDKError(timeoutRejection);

        const token = (mintUrl: string, encodedToken: string, value = 100) =>
            new CashuToken({
                mint: mintUrl,
                unit: 'sat',
                value,
                encodedToken,
                proofs: []
            });

        // Tokens named cashuBdead* are at the dead mint, whatever URL
        // spelling they carry
        const storeWithQueue = (queue: CashuToken[]) => {
            const store = storeWithQueuedToken([]);
            store.offlinePendingTokens = queue;
            (CashuDevKit.receive as jest.Mock).mockImplementation(
                async (encodedToken: string) => {
                    if (encodedToken.startsWith('cashuBdead')) {
                        throw transportError(deadMint);
                    }
                    if (encodedToken.startsWith('cashuBbroken')) {
                        throw mapCDKError({ message: 'Token already claimed' });
                    }
                    return 100;
                }
            );
            return store;
        };

        const receivedTokens = () =>
            (CashuDevKit.receive as jest.Mock).mock.calls.map(
                ([encodedToken]) => encodedToken
            );

        it('maps the transport error to Network', () => {
            expect(transportError(deadMint).type).toBe('Network');
        });

        it('claims a later token from another mint', async () => {
            const dead = token(deadMint, 'cashuBdead1');
            const live = token(liveMint, 'cashuBlive1');
            const store = storeWithQueue([dead, live]);

            await store.sweepOfflinePendingTokens();

            expect(receivedTokens()).toEqual(['cashuBdead1', 'cashuBlive1']);
            expect(store.offlinePendingTokens).toEqual([dead]);
            expect(store.offlinePendingBalance).toBe(100);
            expect(Storage.setItem).toHaveBeenCalledWith(
                expect.stringMatching(/-cashu-offline-pending-tokens$/),
                [dead]
            );
        });

        it('does not ask the unreachable mint again in the same sweep', async () => {
            const dead1 = token(deadMint, 'cashuBdead1');
            const live = token(liveMint, 'cashuBlive1');
            // Same mint, spelled with a trailing slash and an upper-case host
            const dead2 = token('https://DEAD.example/', 'cashuBdead2');
            const store = storeWithQueue([dead1, live, dead2]);

            await store.sweepOfflinePendingTokens();

            expect(receivedTokens()).toEqual(['cashuBdead1', 'cashuBlive1']);
            expect((store as any).ensureMintAdded).not.toHaveBeenCalledWith(
                'https://DEAD.example/'
            );
            expect(store.offlinePendingTokens).toEqual([dead1, dead2]);
        });

        it('still tries a token whose mint differs only in the path', async () => {
            const dead = token(deadMint, 'cashuBdead1');
            const otherPath = token(`${deadMint}/Bitcoin`, 'cashuBlive1');
            const store = storeWithQueue([dead, otherPath]);

            await store.sweepOfflinePendingTokens();

            expect(receivedTokens()).toEqual(['cashuBdead1', 'cashuBlive1']);
            expect(store.offlinePendingTokens).toEqual([dead]);
        });

        it('keeps a token without a mint queued and goes on', async () => {
            const noMint = new CashuToken({
                unit: 'sat',
                value: 100,
                encodedToken: 'cashuBdeadNoMint',
                proofs: []
            });
            const dead = token(deadMint, 'cashuBdead1');
            const live = token(liveMint, 'cashuBlive1');
            const store = storeWithQueue([noMint, dead, live]);

            await store.sweepOfflinePendingTokens();

            // A token without a mint cannot mark a mint unreachable, so the
            // dead mint's own token is still tried once
            expect(receivedTokens()).toEqual([
                'cashuBdeadNoMint',
                'cashuBdead1',
                'cashuBlive1'
            ]);
            expect(store.offlinePendingTokens).toEqual([noMint, dead]);
        });

        it('leaves the queue as it was when no mint can be reached', async () => {
            const dead1 = token(deadMint, 'cashuBdead1');
            const dead2 = token(deadMint, 'cashuBdead2');
            const store = storeWithQueue([dead1, dead2]);

            await store.sweepOfflinePendingTokens();

            expect(receivedTokens()).toEqual(['cashuBdead1']);
            expect(store.offlinePendingTokens).toEqual([dead1, dead2]);
            expect(Alert.alert).not.toHaveBeenCalled();
        });

        it('leaves the unreachable token out of the failed count', async () => {
            const dead = token(deadMint, 'cashuBdead1');
            const live = token(liveMint, 'cashuBlive1');
            const store = storeWithQueue([dead, live]);

            await store.sweepOfflinePendingTokens();

            expect(Alert.alert).toHaveBeenCalledTimes(1);
            const [, message] = (Alert.alert as jest.Mock).mock.calls[0];
            expect(message).toContain('cashu.offlinePending.claimedMessage');
            expect(message).not.toContain('cashu.offlinePending.failedMessage');
        });

        describe('and saga recovery', () => {
            // A small model of the two mints and the wallet's CDK sagas. A
            // claim cut off at a mint that refuses the connection leaves a
            // receive saga. Recovery replays that swap once the mint answers
            // and credits the token. Like MintOperationGate, recovery does
            // not run on a mint while a claim is in flight there
            const sagaRig = (queue: CashuToken[]) => {
                const store = storeWithQueue(queue);
                const mintOf = (encoded: string) =>
                    queue.find((t) => t.encodedToken === encoded)!.mint;
                const down = new Set<string>();
                // Mints that swap a claim's token, then lose the reply
                const resetAfterSwap = new Set<string>();
                const spentAtMint = new Set<string>();
                const sagas = new Set<string>();
                const credited: string[] = [];
                // Tokens whose new proofs only the mint has
                const lostOutputs = new Set<string>();
                let inFlight: string | null = null;
                let duringClaim: (() => Promise<void>) | null = null;
                // What a cut-off claim fails with
                let cutOffError: (mintUrl: string) => any = transportError;
                const credit = (encoded: string) => {
                    spentAtMint.add(encoded);
                    credited.push(encoded);
                };
                (CashuDevKit.receive as jest.Mock).mockImplementation(
                    async (encoded: string) => {
                        const mintUrl = mintOf(encoded);
                        inFlight = mintUrl;
                        try {
                            const hook = duringClaim;
                            duringClaim = null;
                            if (hook) await hook();
                            if (down.has(mintUrl)) {
                                sagas.add(encoded);
                                throw cutOffError(mintUrl);
                            }
                            if (resetAfterSwap.has(mintUrl)) {
                                spentAtMint.add(encoded);
                                sagas.add(encoded);
                                lostOutputs.add(encoded);
                                throw cutOffError(mintUrl);
                            }
                            if (spentAtMint.has(encoded)) {
                                // CDK moves the token's proofs to this
                                // claim's saga, and drops the first one
                                // without restoring its outputs
                                sagas.delete(encoded);
                                throw mapCDKError({
                                    message: 'Token already spent'
                                });
                            }
                            credit(encoded);
                            // The old saga is left with no proofs, which
                            // recovery only cleans up
                            sagas.delete(encoded);
                            return 100;
                        } finally {
                            inFlight = null;
                        }
                    }
                );
                (CashuDevKit.recoverIncompleteSagas as jest.Mock)
                    .mockReset()
                    .mockImplementation(async (mintUrl: string) => {
                        if (inFlight === mintUrl) return null;
                        let recovered = 0;
                        for (const encoded of [...sagas]) {
                            if (mintOf(encoded) !== mintUrl) continue;
                            if (down.has(mintUrl)) continue;
                            if (!spentAtMint.has(encoded)) credit(encoded);
                            else if (lostOutputs.delete(encoded)) {
                                credited.push(encoded);
                            }
                            sagas.delete(encoded);
                            recovered++;
                        }
                        return {
                            recovered,
                            compensated: 0,
                            skipped: 0,
                            failed: 0
                        };
                    });
                // Restore from the seed brings back the new proofs the
                // wallet lost; it adds nothing for proofs it holds
                (CashuDevKit.restoreLostProofs as jest.Mock)
                    .mockReset()
                    .mockImplementation(async (mintUrl: string) => {
                        let added = 0;
                        for (const encoded of [...lostOutputs]) {
                            if (mintOf(encoded) !== mintUrl) continue;
                            lostOutputs.delete(encoded);
                            credited.push(encoded);
                            added += 100;
                        }
                        return added;
                    });
                store.mintUrls = [deadMint, liveMint];
                jest.spyOn(
                    store as any,
                    'reconcilePendingMelts'
                ).mockResolvedValue(undefined);
                return {
                    store,
                    down,
                    resetAfterSwap,
                    spentAtMint,
                    credited,
                    lostOutputs,
                    onNextClaim: (hook: () => Promise<void>) => {
                        duringClaim = hook;
                    },
                    cutOffWith: (makeError: (mintUrl: string) => any) => {
                        cutOffError = makeError;
                    }
                };
            };

            const recoveredMints = () =>
                (
                    CashuDevKit.recoverIncompleteSagas as jest.Mock
                ).mock.calls.map(([mintUrl]) => mintUrl);

            // Load the queue the last sweep stored, flags included, like a
            // wallet reload
            const reloadQueue = (rig: ReturnType<typeof sagaRig>) => {
                const [, stored] = (Storage.setItem as jest.Mock).mock.calls
                    .filter(([key]) =>
                        /-cashu-offline-pending-tokens$/.test(key)
                    )
                    .pop();
                rig.store.offlinePendingTokens = JSON.parse(
                    JSON.stringify(stored)
                ).map((token: any) => new CashuToken(token));
            };

            // Both mints refuse the first sweep, then come back. The tokens
            // and their flags go through storage like a wallet reload
            const cutOffThenReload = async (
                rig: ReturnType<typeof sagaRig>
            ) => {
                rig.down.add(deadMint);
                rig.down.add(liveMint);
                await rig.store.sweepOfflinePendingTokens();
                rig.down.clear();
                reloadQueue(rig);
                (CashuDevKit.receive as jest.Mock).mockClear();
                (Alert.alert as jest.Mock).mockClear();
            };

            const claimedCount = () => {
                const [, message] = (Alert.alert as jest.Mock).mock.calls[0];
                return message;
            };

            it('does not report a token recovery credited as spent when recovery runs first', async () => {
                const rig = sagaRig([
                    token(deadMint, 'cashuBa1'),
                    token(liveMint, 'cashuBb1')
                ]);
                await cutOffThenReload(rig);

                // e.g. checkPendingItems from the wallet screen, before the
                // sweep that comes with the reload
                await rig.store.recoverIncompleteSagas();
                await rig.store.sweepOfflinePendingTokens();

                expect(rig.store.offlineSpentTokens).toEqual([]);
                expect(rig.store.showOfflineSpentAlert).toBe(false);
                expect(rig.store.offlinePendingTokens).toEqual([]);
                expect(claimedCount()).toContain(
                    '2 cashu.offlinePending.claimedMessage'
                );
                // each token credited once
                expect(rig.credited.sort()).toEqual(['cashuBa1', 'cashuBb1']);
            });

            it('does not report a token recovery credited as spent when recovery runs during the sweep', async () => {
                const rig = sagaRig([
                    token(deadMint, 'cashuBa1'),
                    token(liveMint, 'cashuBb1')
                ]);
                await cutOffThenReload(rig);
                // recovery starts while the sweep claims the first token
                rig.onNextClaim(() => rig.store.recoverIncompleteSagas());

                await rig.store.sweepOfflinePendingTokens();

                expect(rig.store.offlineSpentTokens).toEqual([]);
                expect(rig.store.offlinePendingTokens).toEqual([]);
                expect(claimedCount()).toContain(
                    '2 cashu.offlinePending.claimedMessage'
                );
                expect(rig.credited.sort()).toEqual(['cashuBa1', 'cashuBb1']);
            });

            it('still files a token the sender spent meanwhile as spent', async () => {
                const rig = sagaRig([
                    token(deadMint, 'cashuBa1'),
                    token(liveMint, 'cashuBb1')
                ]);
                await cutOffThenReload(rig);
                // the sender spent the first token while its mint was down
                rig.spentAtMint.add('cashuBa1');

                await rig.store.recoverIncompleteSagas();
                await rig.store.sweepOfflinePendingTokens();

                expect(
                    rig.store.offlineSpentTokens.map((t) => t.encodedToken)
                ).toEqual(['cashuBa1']);
                expect(rig.store.showOfflineSpentAlert).toBe(true);
                expect(rig.credited).toEqual(['cashuBb1']);
            });

            describe('when the mint swapped the token before the connection reset', () => {
                // The first sweep's claim reaches the dead mint, which swaps
                // the token, but the reply is lost. The mint is reachable
                // for the next sweep
                const swappedThenReset = async (
                    rig: ReturnType<typeof sagaRig>
                ) => {
                    rig.resetAfterSwap.add(deadMint);
                    await rig.store.sweepOfflinePendingTokens();
                    rig.resetAfterSwap.clear();
                    reloadQueue(rig);
                    (CashuDevKit.receive as jest.Mock).mockClear();
                    (Alert.alert as jest.Mock).mockClear();
                };

                it('restores its new proofs and counts it as claimed', async () => {
                    const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                    await swappedThenReset(rig);
                    expect(rig.credited).toEqual([]);

                    await rig.store.sweepOfflinePendingTokens();

                    expect(CashuDevKit.restoreLostProofs).toHaveBeenCalledWith(
                        deadMint
                    );
                    expect(rig.credited).toEqual(['cashuBa1']);
                    expect(rig.lostOutputs.size).toBe(0);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(rig.store.showOfflineSpentAlert).toBe(false);
                    expect(rig.store.offlinePendingTokens).toEqual([]);
                    expect(claimedCount()).toContain(
                        '1 cashu.offlinePending.claimedMessage'
                    );
                });

                it('credits it once when recovery runs after the sweep', async () => {
                    const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                    await swappedThenReset(rig);
                    await rig.store.sweepOfflinePendingTokens();

                    await rig.store.recoverIncompleteSagas();

                    expect(rig.credited).toEqual(['cashuBa1']);
                });

                it.each([
                    ['cannot run', null, false],
                    ['cannot read the balance', undefined, true]
                ])(
                    'keeps it queued when the restore %s',
                    async (_case, result, expectsFailedAlert) => {
                        const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                        await swappedThenReset(rig);
                        (
                            CashuDevKit.restoreLostProofs as jest.Mock
                        ).mockResolvedValueOnce(result);

                        await rig.store.sweepOfflinePendingTokens();

                        expect(
                            rig.store.offlinePendingTokens.map(
                                (t) => t.encodedToken
                            )
                        ).toEqual(['cashuBa1']);
                        expect(
                            rig.store.offlinePendingTokens[0].claimInterrupted
                        ).toBe(true);
                        expect(
                            rig.store.offlinePendingTokens[0].restorePending
                        ).toBe(true);
                        expect(rig.store.offlineSpentTokens).toEqual([]);
                        if (expectsFailedAlert) {
                            expect(Alert.alert).toHaveBeenCalledTimes(1);
                            const [, message] = (Alert.alert as jest.Mock).mock
                                .calls[0];
                            expect(message).toContain(
                                'cashu.offlinePending.failedMessage'
                            );
                        } else {
                            expect(Alert.alert).not.toHaveBeenCalled();
                        }

                        // Next sweep retries only the restore without
                        // submitting the spent token again
                        (CashuDevKit.receive as jest.Mock).mockClear();
                        (Alert.alert as jest.Mock).mockClear();
                        await rig.store.sweepOfflinePendingTokens();

                        expect(CashuDevKit.receive).not.toHaveBeenCalled();
                        expect(rig.credited).toEqual(['cashuBa1']);
                        expect(rig.store.offlinePendingTokens).toEqual([]);
                        expect(rig.store.offlineSpentTokens).toEqual([]);
                        expect(claimedCount()).toContain(
                            '1 cashu.offlinePending.claimedMessage'
                        );
                    }
                );

                it('lets recovery run at the mint while the restore waits', async () => {
                    const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                    await swappedThenReset(rig);
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockResolvedValueOnce(null);
                    await rig.store.sweepOfflinePendingTokens();
                    reloadQueue(rig);
                    expect(
                        rig.store.offlinePendingTokens[0].restorePending
                    ).toBe(true);

                    // The claim that found the token spent left no saga
                    // that recovery could credit it from
                    await rig.store.recoverIncompleteSagas();

                    expect(recoveredMints()).toEqual([deadMint, liveMint]);
                    expect(rig.credited).toEqual([]);

                    (CashuDevKit.receive as jest.Mock).mockClear();
                    await rig.store.sweepOfflinePendingTokens();

                    expect(CashuDevKit.receive).not.toHaveBeenCalled();
                    expect(rig.credited).toEqual(['cashuBa1']);
                    expect(rig.store.offlinePendingTokens).toEqual([]);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                });

                it('keeps it queued without a failed alert when the restore hits a Network error', async () => {
                    const rig = sagaRig([
                        token(deadMint, 'cashuBa1'),
                        token(deadMint, 'cashuBa2')
                    ]);
                    await swappedThenReset(rig);
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockRejectedValueOnce(transportError(deadMint));

                    await rig.store.sweepOfflinePendingTokens();

                    // Marks the mint unreachable for the rest of the sweep
                    expect(receivedTokens()).toEqual(['cashuBa1']);
                    expect(
                        rig.store.offlinePendingTokens.map(
                            (t) => t.encodedToken
                        )
                    ).toEqual(['cashuBa1', 'cashuBa2']);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(Alert.alert).not.toHaveBeenCalled();
                });

                it('keeps it queued and reports failed when the restore throws a non-network error', async () => {
                    const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                    await swappedThenReset(rig);
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockRejectedValueOnce(
                        mapCDKError({ message: 'Restore not supported' })
                    );

                    await rig.store.sweepOfflinePendingTokens();

                    expect(
                        rig.store.offlinePendingTokens.map(
                            (t) => t.encodedToken
                        )
                    ).toEqual(['cashuBa1']);
                    expect(
                        rig.store.offlinePendingTokens[0].restorePending
                    ).toBe(true);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(Alert.alert).toHaveBeenCalledTimes(1);
                    const [, message] = (Alert.alert as jest.Mock).mock
                        .calls[0];
                    expect(message).toContain(
                        'cashu.offlinePending.failedMessage'
                    );
                });

                it('files a restorePending token as spent without re-claiming when restore adds nothing', async () => {
                    const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                    await cutOffThenReload(rig);
                    rig.spentAtMint.add('cashuBa1');
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockResolvedValueOnce(null);

                    await rig.store.sweepOfflinePendingTokens();
                    reloadQueue(rig);
                    expect(
                        rig.store.offlinePendingTokens[0].restorePending
                    ).toBe(true);

                    (CashuDevKit.receive as jest.Mock).mockClear();
                    await rig.store.sweepOfflinePendingTokens();

                    expect(CashuDevKit.receive).not.toHaveBeenCalled();
                    expect(
                        rig.store.offlineSpentTokens.map((t) => t.encodedToken)
                    ).toEqual(['cashuBa1']);
                    expect(rig.store.showOfflineSpentAlert).toBe(true);
                    expect(rig.store.offlinePendingTokens).toEqual([]);
                });

                it('skips the mint without a failed alert when a restorePending retry hits a Network error', async () => {
                    const rig = sagaRig([
                        token(deadMint, 'cashuBa1'),
                        token(deadMint, 'cashuBa2')
                    ]);
                    await swappedThenReset(rig);
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockRejectedValueOnce(transportError(deadMint));
                    await rig.store.sweepOfflinePendingTokens();
                    reloadQueue(rig);
                    expect(
                        rig.store.offlinePendingTokens[0].restorePending
                    ).toBe(true);

                    (CashuDevKit.receive as jest.Mock).mockClear();
                    (Alert.alert as jest.Mock).mockClear();
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockRejectedValueOnce(transportError(deadMint));

                    await rig.store.sweepOfflinePendingTokens();

                    // Marks the mint unreachable so cashuBa2 is not attempted
                    expect(CashuDevKit.receive).not.toHaveBeenCalled();
                    expect(
                        rig.store.offlinePendingTokens.map(
                            (t) => t.encodedToken
                        )
                    ).toEqual(['cashuBa1', 'cashuBa2']);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(Alert.alert).not.toHaveBeenCalled();
                });

                it('reports failed and keeps sweeping the mint when a restorePending retry returns unknown', async () => {
                    const rig = sagaRig([
                        token(deadMint, 'cashuBa1'),
                        token(deadMint, 'cashuBa2')
                    ]);
                    await swappedThenReset(rig);
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockRejectedValueOnce(transportError(deadMint));
                    await rig.store.sweepOfflinePendingTokens();
                    reloadQueue(rig);
                    expect(
                        rig.store.offlinePendingTokens[0].restorePending
                    ).toBe(true);

                    (CashuDevKit.receive as jest.Mock).mockClear();
                    (Alert.alert as jest.Mock).mockClear();
                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockResolvedValueOnce(undefined);

                    await rig.store.sweepOfflinePendingTokens();

                    expect(receivedTokens()).toEqual(['cashuBa2']);
                    expect(
                        rig.store.offlinePendingTokens.map(
                            (t) => t.encodedToken
                        )
                    ).toEqual(['cashuBa1']);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(claimedCount()).toContain(
                        '1 cashu.offlinePending.claimedMessage'
                    );
                    expect(claimedCount()).toContain(
                        '1 cashu.offlinePending.failedMessage'
                    );
                });
            });

            it('files a cut-off token as spent when the restore adds nothing', async () => {
                const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                await cutOffThenReload(rig);
                // the sender spent the token while its mint was down
                rig.spentAtMint.add('cashuBa1');

                await rig.store.sweepOfflinePendingTokens();

                expect(CashuDevKit.restoreLostProofs).toHaveBeenCalledWith(
                    deadMint
                );
                expect(
                    rig.store.offlineSpentTokens.map((t) => t.encodedToken)
                ).toEqual(['cashuBa1']);
                expect(rig.credited).toEqual([]);
            });

            it('does not restore for a spent token whose claim was never cut off', async () => {
                const rig = sagaRig([token(liveMint, 'cashuBb1')]);
                rig.spentAtMint.add('cashuBb1');

                await rig.store.sweepOfflinePendingTokens();

                expect(CashuDevKit.restoreLostProofs).not.toHaveBeenCalled();
                expect(
                    rig.store.offlineSpentTokens.map((t) => t.encodedToken)
                ).toEqual(['cashuBb1']);
            });

            it('flags a token whose claim was cut off and keeps the flag in storage', async () => {
                const dead = token(deadMint, 'cashuBa1');
                const live = token(liveMint, 'cashuBb1');
                const rig = sagaRig([dead, live]);
                rig.down.add(deadMint);

                await rig.store.sweepOfflinePendingTokens();

                expect(dead.claimInterrupted).toBe(true);
                expect(live.claimInterrupted).toBeUndefined();
                const [, stored] = (Storage.setItem as jest.Mock).mock.calls
                    .filter(([key]) =>
                        /-cashu-offline-pending-tokens$/.test(key)
                    )
                    .pop();
                expect(
                    JSON.parse(JSON.stringify(stored))[0].claimInterrupted
                ).toBe(true);
            });

            it('does not flag a token whose mint could not be added', async () => {
                const dead = token(deadMint, 'cashuBa1');
                const live = token(liveMint, 'cashuBb1');
                const rig = sagaRig([dead, live]);
                (
                    (rig.store as any).ensureMintAdded as jest.Mock
                ).mockImplementation(async (mintUrl: string) => {
                    if (mintUrl === deadMint) throw transportError(deadMint);
                });

                await rig.store.sweepOfflinePendingTokens();

                expect(receivedTokens()).toEqual(['cashuBb1']);
                expect(dead.claimInterrupted).toBeUndefined();
                expect(
                    rig.store.offlinePendingTokens.map((t) => t.encodedToken)
                ).toEqual(['cashuBa1']);

                // no saga was left, so recovery still runs for the mint
                await rig.store.recoverIncompleteSagas();

                expect(recoveredMints()).toEqual([deadMint, liveMint]);
            });

            it('recovers a mint whose queued tokens had no claim cut off', async () => {
                const rig = sagaRig([token(liveMint, 'cashuBb1')]);

                await rig.store.recoverIncompleteSagas();

                expect(recoveredMints()).toEqual([deadMint, liveMint]);
            });

            it('holds recovery back only for the mint of the cut-off claim', async () => {
                const flagged = token('https://DEAD.example/', 'cashuBa1');
                flagged.claimInterrupted = true;
                const rig = sagaRig([flagged, token(liveMint, 'cashuBb1')]);

                await rig.store.recoverIncompleteSagas();

                expect(recoveredMints()).toEqual([liveMint]);
            });

            it('matches the listed mint however its host is spelled', async () => {
                const flagged = token(deadMint, 'cashuBa1');
                flagged.claimInterrupted = true;
                const rig = sagaRig([flagged, token(liveMint, 'cashuBb1')]);
                rig.store.mintUrls = ['https://Dead.Example', liveMint];

                await rig.store.recoverIncompleteSagas();

                expect(recoveredMints()).toEqual([liveMint]);
            });

            it('still recovers when a token without a mint had its claim cut off', async () => {
                const noMint = new CashuToken({
                    unit: 'sat',
                    value: 100,
                    encodedToken: 'cashuBnoMint',
                    proofs: []
                });
                noMint.claimInterrupted = true;
                const rig = sagaRig([token(liveMint, 'cashuBb1')]);
                rig.store.offlinePendingTokens = [
                    noMint,
                    ...rig.store.offlinePendingTokens
                ];

                await rig.store.recoverIncompleteSagas();

                expect(recoveredMints()).toEqual([deadMint, liveMint]);
            });

            it('recovers the mint again once its tokens have been claimed', async () => {
                const rig = sagaRig([
                    token(deadMint, 'cashuBa1'),
                    token(liveMint, 'cashuBb1')
                ]);
                await cutOffThenReload(rig);
                await rig.store.sweepOfflinePendingTokens();
                (CashuDevKit.recoverIncompleteSagas as jest.Mock).mockClear();

                await rig.store.recoverIncompleteSagas();

                expect(recoveredMints()).toEqual([deadMint, liveMint]);
            });

            describe('when the claim times out', () => {
                // The mint does not answer in time, e.g. the connection
                // hangs. The swap may or may not have reached it

                it('maps the timeout to Generic', () => {
                    expect(timeoutError().type).toBe('Generic');
                });

                it.each([
                    ['the native module', timeoutRejection],
                    [
                        'a raw iOS FfiError',
                        {
                            message:
                                'CashuDevKit.FfiError.Cdk(code: 50000, errorMessage: "Operation timeout")'
                        }
                    ],
                    [
                        'a raw Android FfiException',
                        {
                            message:
                                'org.cashudevkit.FfiException$Cdk: code=50000, errorMessage=Operation timeout'
                        }
                    ]
                ])(
                    'flags the token and skips its mint for the sweep, as reported by %s',
                    async (_case, rejection) => {
                        const dead1 = token(deadMint, 'cashuBa1');
                        const live = token(liveMint, 'cashuBb1');
                        const dead2 = token(deadMint, 'cashuBa2');
                        const rig = sagaRig([dead1, live, dead2]);
                        rig.cutOffWith(() => mapCDKError(rejection));
                        rig.down.add(deadMint);

                        await rig.store.sweepOfflinePendingTokens();

                        expect(receivedTokens()).toEqual([
                            'cashuBa1',
                            'cashuBb1'
                        ]);
                        expect(rig.store.offlinePendingTokens).toEqual([
                            dead1,
                            dead2
                        ]);
                        expect(dead1.claimInterrupted).toBe(true);
                        expect(dead2.claimInterrupted).toBeUndefined();
                        // Left out of the failed count, like a refused
                        // connection
                        expect(claimedCount()).toContain(
                            '1 cashu.offlinePending.claimedMessage'
                        );
                        expect(claimedCount()).not.toContain(
                            'cashu.offlinePending.failedMessage'
                        );
                    }
                );

                it('holds saga recovery back for its mint', async () => {
                    const rig = sagaRig([
                        token(deadMint, 'cashuBa1'),
                        token(liveMint, 'cashuBb1')
                    ]);
                    rig.cutOffWith(timeoutError);
                    rig.down.add(deadMint);
                    await rig.store.sweepOfflinePendingTokens();
                    rig.down.clear();

                    await rig.store.recoverIncompleteSagas();

                    expect(recoveredMints()).toEqual([liveMint]);
                    expect(rig.credited).toEqual(['cashuBb1']);
                });

                it('does not report it as spent when recovery runs before the next sweep', async () => {
                    const rig = sagaRig([
                        token(deadMint, 'cashuBa1'),
                        token(liveMint, 'cashuBb1')
                    ]);
                    rig.cutOffWith(timeoutError);
                    await cutOffThenReload(rig);

                    await rig.store.recoverIncompleteSagas();
                    await rig.store.sweepOfflinePendingTokens();

                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(rig.store.showOfflineSpentAlert).toBe(false);
                    expect(rig.store.offlinePendingTokens).toEqual([]);
                    expect(claimedCount()).toContain(
                        '2 cashu.offlinePending.claimedMessage'
                    );
                    // each token credited once
                    expect(rig.credited.sort()).toEqual([
                        'cashuBa1',
                        'cashuBb1'
                    ]);
                });

                it('restores a token the mint swapped before the timeout and counts it as claimed', async () => {
                    const rig = sagaRig([token(deadMint, 'cashuBa1')]);
                    rig.cutOffWith(timeoutError);
                    rig.resetAfterSwap.add(deadMint);
                    await rig.store.sweepOfflinePendingTokens();
                    rig.resetAfterSwap.clear();
                    (Alert.alert as jest.Mock).mockClear();

                    // e.g. the sweep on the next reconnect
                    await rig.store.sweepOfflinePendingTokens();

                    expect(CashuDevKit.restoreLostProofs).toHaveBeenCalledWith(
                        deadMint
                    );
                    expect(rig.credited).toEqual(['cashuBa1']);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(rig.store.showOfflineSpentAlert).toBe(false);
                    expect(rig.store.offlinePendingTokens).toEqual([]);
                    expect(claimedCount()).toContain(
                        '1 cashu.offlinePending.claimedMessage'
                    );

                    // and a later recovery does not credit it again
                    await rig.store.recoverIncompleteSagas();
                    expect(rig.credited).toEqual(['cashuBa1']);
                });

                it('keeps it queued without a failed alert and skips the mint when the restore times out', async () => {
                    const rig = sagaRig([
                        token(deadMint, 'cashuBa1'),
                        token(deadMint, 'cashuBa2')
                    ]);
                    rig.cutOffWith(timeoutError);
                    rig.resetAfterSwap.add(deadMint);
                    await rig.store.sweepOfflinePendingTokens();
                    rig.resetAfterSwap.clear();
                    (Alert.alert as jest.Mock).mockClear();
                    (CashuDevKit.receive as jest.Mock).mockClear();

                    (
                        CashuDevKit.restoreLostProofs as jest.Mock
                    ).mockRejectedValueOnce(timeoutError());

                    await rig.store.sweepOfflinePendingTokens();

                    // Marks the mint unreachable for the rest of the sweep and
                    // skips the failed alert, matching a Network error
                    expect(receivedTokens()).toEqual(['cashuBa1']);
                    expect(
                        rig.store.offlinePendingTokens.map(
                            (t) => t.encodedToken
                        )
                    ).toEqual(['cashuBa1', 'cashuBa2']);
                    expect(
                        rig.store.offlinePendingTokens[0].restorePending
                    ).toBe(true);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(Alert.alert).not.toHaveBeenCalled();

                    // Next sweep retries only the restore (no second receive
                    // for cashuBa1) and settles both tokens
                    (CashuDevKit.receive as jest.Mock).mockClear();
                    await rig.store.sweepOfflinePendingTokens();

                    expect(receivedTokens()).toEqual(['cashuBa2']);
                    expect(rig.credited).toEqual(['cashuBa1', 'cashuBa2']);
                    expect(rig.store.offlinePendingTokens).toEqual([]);
                    expect(rig.store.offlineSpentTokens).toEqual([]);
                    expect(claimedCount()).toContain(
                        '2 cashu.offlinePending.claimedMessage'
                    );
                });

                it('does not flag a claim that fails with another Generic error', async () => {
                    // CDK's Error::Internal, which has no protocol code
                    // either. If it stays, flagging it would hold recovery
                    // back on the mint for as long as the token is queued
                    const internalError = mapCDKError({
                        code: 'GENERIC_ERROR',
                        message: 'Internal Error'
                    });
                    expect(internalError.type).toBe('Generic');
                    const dead1 = token(deadMint, 'cashuBa1');
                    const dead2 = token(deadMint, 'cashuBa2');
                    const rig = sagaRig([dead1, dead2]);
                    rig.cutOffWith(() => internalError);
                    rig.down.add(deadMint);

                    await rig.store.sweepOfflinePendingTokens();

                    expect(receivedTokens()).toEqual(['cashuBa1', 'cashuBa2']);
                    expect(rig.store.offlinePendingTokens).toEqual([
                        dead1,
                        dead2
                    ]);
                    expect(dead1.claimInterrupted).toBeUndefined();
                    expect(dead2.claimInterrupted).toBeUndefined();
                    expect(claimedCount()).toContain(
                        '2 cashu.offlinePending.failedMessage'
                    );

                    await rig.store.recoverIncompleteSagas();

                    expect(recoveredMints()).toEqual([deadMint, liveMint]);
                });
            });
        });

        it('counts another failure as failed and goes on', async () => {
            const broken = token(liveMint, 'cashuBbroken1');
            const live = token(liveMint, 'cashuBlive1');
            const store = storeWithQueue([broken, live]);

            await store.sweepOfflinePendingTokens();

            expect(receivedTokens()).toEqual(['cashuBbroken1', 'cashuBlive1']);
            expect(store.offlinePendingTokens).toEqual([broken]);
            const [, message] = (Alert.alert as jest.Mock).mock.calls[0];
            expect(message).toContain('cashu.offlinePending.failedMessage');
        });
    });
});

describe('CashuStore receiveTokenCDK', () => {
    const newInitializedStore = () => {
        const store = newStore();
        store.cdkInitialized = true;
        jest.spyOn(store, 'syncCDKBalances').mockResolvedValue(undefined);
        return store;
    };

    beforeEach(() =>
        (CashuDevKit.receive as jest.Mock).mockReset().mockResolvedValue(21)
    );

    afterEach(() => jest.restoreAllMocks());

    it('passes our key to CDK as a P2PK signing key', async () => {
        const store = newInitializedStore();
        jest.spyOn(store, 'deriveCashuSecretKey').mockReturnValue(
            'aa'.repeat(32)
        );

        await expect(store.receiveTokenCDK('cashuBtoken')).resolves.toBe(21);

        // toStrictEqual: toHaveBeenCalledWith would also accept a trailing
        // undefined in the key list.
        expect((CashuDevKit.receive as jest.Mock).mock.calls).toStrictEqual([
            ['cashuBtoken', { p2pk_signing_keys: ['aa'.repeat(32)] }]
        ]);
    });

    it('passes no signing keys when no key can be derived', async () => {
        const store = newInitializedStore();
        jest.spyOn(store, 'deriveCashuSecretKey').mockReturnValue(null);

        await store.receiveTokenCDK('cashuBtoken');

        // toStrictEqual: toHaveBeenCalledWith treats [undefined] as [].
        expect((CashuDevKit.receive as jest.Mock).mock.calls).toStrictEqual([
            ['cashuBtoken', { p2pk_signing_keys: [] }]
        ]);
    });
});

describe('CashuStore melting into our own invoice', () => {
    const mintUrl = 'https://mint.example.com';
    const preimage = '11'.repeat(32);
    // sha256(preimage)
    const paymentHash =
        '02d449a31fbb267c8f352e9968a79e3e5fc95c1bbeaa502fd6454ebde5a4bedc';
    const token = { mint: mintUrl, getAmount: 1000, proofs: [] } as any;

    const storeWith = (nodeSaysPaid: boolean) => {
        const isInvoicePaid = jest.fn().mockResolvedValue(nodeSaysPaid);
        const store = new CashuStore(
            {} as any,
            {
                createInvoice: jest
                    .fn()
                    .mockResolvedValue({ paymentRequest: 'lnbc1invoice' }),
                isInvoicePaid
            } as any,
            {} as any,
            {} as any
        );
        store.cdkInitialized = true;
        jest.spyOn(store, 'isOffline', 'get').mockReturnValue(false);
        // receiveTokenCDK resolves to the amount the mint credited
        jest.spyOn(store, 'receiveTokenCDK').mockResolvedValue(1000);
        jest.spyOn(store, 'syncCDKBalances').mockResolvedValue(
            undefined as any
        );
        jest.spyOn(store, 'createMeltQuoteCDK').mockResolvedValue({
            fee_reserve: 0
        } as any);
        jest.spyOn(store, 'estimateMeltInputFee').mockResolvedValue(0);
        return { store, isInvoicePaid };
    };

    const claimWithMeltPreimage = async (
        meltPreimage: string | undefined,
        nodeSaysPaid: boolean
    ) => {
        const { store, isInvoicePaid } = storeWith(nodeSaysPaid);
        jest.spyOn(store, 'meltCDK').mockResolvedValue({
            state: 'Paid',
            amount: 1000,
            fee_paid: 0,
            preimage: meltPreimage
        } as any);
        const result = await store.claimToken('cashuB...', token, true);
        return { store, result, isInvoicePaid };
    };

    beforeEach(() => {
        jest.spyOn(Bolt11Utils, 'decode').mockReturnValue({
            payment_hash: paymentHash
        } as any);
        (CashuDevKit.isValidToken as jest.Mock).mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('reports a self-custody claim as received when the preimage matches the invoice', async () => {
        const { result, isInvoicePaid } = await claimWithMeltPreimage(
            preimage,
            false
        );

        expect(result).toEqual({ success: true, errorMessage: '' });
        expect(isInvoicePaid).not.toHaveBeenCalled();
    });

    it('fails a self-custody claim when the preimage does not match and the node has no payment', async () => {
        const { store, result, isInvoicePaid } = await claimWithMeltPreimage(
            '00'.repeat(32),
            false
        );

        expect(result).toEqual({
            success: false,
            errorMessage: 'stores.CashuStore.invoiceNotPaid'
        });
        expect(isInvoicePaid).toHaveBeenCalledWith(paymentHash);
        expect(store.loading).toBe(false);
    });

    it('fails a self-custody claim when the mint returns no preimage and the node has no payment', async () => {
        const { result } = await claimWithMeltPreimage(undefined, false);

        expect(result.success).toBe(false);
        expect(result.errorMessage).toBe('stores.CashuStore.invoiceNotPaid');
    });

    it('asks the node when the mint returns no preimage', async () => {
        const { result, isInvoicePaid } = await claimWithMeltPreimage(
            undefined,
            true
        );

        expect(result).toEqual({ success: true, errorMessage: '' });
        expect(isInvoicePaid).toHaveBeenCalledWith(paymentHash);
    });

    it('ignores a preimage that is not 32 bytes of hex', async () => {
        const { result } = await claimWithMeltPreimage('not-a-preimage', false);

        expect(result.success).toBe(false);
    });

    it.each([
        ['not hex', 'not-a-preimage'],
        ['64 chars, not hex', 'z'.repeat(64)],
        ['odd-length hex', '1'.repeat(63)]
    ])(
        'falls back to the node when the preimage is %s',
        async (_label, badPreimage) => {
            const { result, isInvoicePaid } = await claimWithMeltPreimage(
                badPreimage,
                true
            );

            expect(result).toEqual({ success: true, errorMessage: '' });
            expect(isInvoicePaid).toHaveBeenCalledWith(paymentHash);
        }
    );

    const sweepWithMeltPreimage = async (
        meltPreimage: string | undefined,
        nodeSaysPaid: boolean
    ) => {
        const { store } = storeWith(nodeSaysPaid);
        (CashuDevKit.getMintBalance as jest.Mock).mockResolvedValue(1000);
        (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            fee_reserve: 10
        });
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Paid',
            amount: 990,
            fee_paid: 0,
            preimage: meltPreimage
        });
        const swept = await store.sweepMint(mintUrl);
        return { store, swept };
    };

    it('reports a sweep as done when the preimage matches the invoice', async () => {
        const { store, swept } = await sweepWithMeltPreimage(preimage, false);

        expect(swept).toBe(true);
        expect(store.error).toBeFalsy();
    });

    it('fails a sweep when the preimage does not match and the node has no payment', async () => {
        const { store, swept } = await sweepWithMeltPreimage(
            '00'.repeat(32),
            false
        );

        expect(swept).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toContain('stores.CashuStore.invoiceNotPaid');
    });
});

describe('CashuStore NDK instance', () => {
    const MockNDK = NDK as unknown as jest.Mock;
    let connect: jest.Mock;
    let connectedRelays: jest.Mock;
    let instances: any[];

    beforeEach(() => {
        connect = jest.fn().mockResolvedValue(undefined);
        connectedRelays = jest.fn(() => [{}]);
        instances = [];
        MockNDK.mockReset().mockImplementation(() => {
            const relays = new Map(
                [
                    'wss://relay.one',
                    'wss://relay.two',
                    'wss://relay.three',
                    'wss://relay.four'
                ].map((url) => [
                    url,
                    {
                        url,
                        updateValidationRatio: jest.fn(),
                        on: jest.fn(),
                        removeAllListeners: jest.fn(),
                        connectivity: {
                            resetReconnectionState: jest.fn(),
                            disconnect: jest.fn(),
                            connect: jest.fn()
                        }
                    }
                ])
            );
            const listeners = new Map<string, Set<() => void>>();
            const instance = {
                connect,
                pool: {
                    connectedRelays,
                    relays,
                    urls: jest.fn(() => Array.from(relays.keys())),
                    removeRelay: jest.fn((url: string) => relays.delete(url)),
                    on: jest.fn((event: string, cb: () => void) => {
                        if (!listeners.has(event)) {
                            listeners.set(event, new Set());
                        }
                        listeners.get(event)!.add(cb);
                    }),
                    off: jest.fn((event: string, cb: () => void) => {
                        listeners.get(event)?.delete(cb);
                    }),
                    emit: (event: string) =>
                        Array.from(listeners.get(event) ?? []).forEach((cb) =>
                            cb()
                        ),
                    listenerCount: (event: string) =>
                        listeners.get(event)?.size ?? 0
                },
                // Emit a single EOSE right away, as NDKSubscription does
                // once per subscription.
                subscribe: jest.fn(() => ({
                    on: (event: string, cb: () => void) => {
                        if (event === 'eose') cb();
                    },
                    stop: jest.fn()
                })),
                fetchEvents: jest.fn().mockResolvedValue(new Set())
            };
            instances.push(instance);
            return instance;
        });
        jest.useFakeTimers();
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it('opts out of the outbox model and connects with a timeout', async () => {
        await newStore().fetchMints();

        expect(MockNDK).toHaveBeenCalledWith({
            explicitRelayUrls: [
                'wss://relay.one/',
                'wss://relay.two/',
                'wss://relay.three/',
                'wss://relay.four/'
            ],
            enableOutboxModel: false
        });
        expect(connect).toHaveBeenCalledWith(2000);
    });

    it('disconnects the instance when discovery finishes', async () => {
        const store = newStore() as any;

        await store.fetchMints();

        expect(instances).toHaveLength(1);
        expect(instances[0].pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(instances[0].pool.urls()).toEqual([]);
        expect(store.ndk).toBeUndefined();
        expect(store.error).toBe(false);

        // The next discovery starts with a fresh instance.
        await store.fetchMints();
        expect(MockNDK).toHaveBeenCalledTimes(2);
        expect(connect).toHaveBeenCalledTimes(2);
    });

    it('keeps the instance while another discovery still uses it', async () => {
        let finishFetch!: (events: Set<any>) => void;
        const store = newStore() as any;
        store.validateNpub = () => 'ab'.repeat(32);
        const ndk = await store.getNdk();
        ndk.fetchEvents.mockReturnValueOnce(
            new Promise((resolve) => (finishFetch = resolve))
        );

        const trusted = store.fetchMintsFromFollows();
        await store.fetchMints();

        expect(ndk.pool.removeRelay).not.toHaveBeenCalled();
        expect(store.ndk).toBe(ndk);

        finishFetch(new Set());
        await trusted;

        expect(ndk.pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(MockNDK).toHaveBeenCalledTimes(1);
    });

    it('lets a discovery that is collecting events on reset finish', async () => {
        const store = newStore() as any;
        store.stopConnectivityMonitoring = jest.fn();
        const ndk = await store.getNdk();
        let sendEose!: () => void;
        const subscribed = new Promise<void>((resolve) =>
            ndk.subscribe.mockImplementationOnce(() => {
                resolve();
                return {
                    on: (event: string, cb: () => void) => {
                        if (event === 'eose') sendEose = cb;
                    },
                    stop: jest.fn()
                };
            })
        );

        const all = store.fetchMints();
        await subscribed;
        store.reset();

        expect(ndk.pool.removeRelay).not.toHaveBeenCalled();
        expect(store.ndk).toBe(ndk);

        sendEose();
        await all;

        expect(store.loading).toBe(false);
        expect(store.error).toBe(false);
        expect(ndk.pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(store.ndkUsers.size).toBe(0);
        expect(MockNDK).toHaveBeenCalledTimes(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('does not fetch when no relay connected', async () => {
        connectedRelays.mockReturnValue([]);
        const store = newStore() as any;
        store.validateNpub = () => 'ab'.repeat(32);

        const trusted = store.fetchMintsFromFollows();
        // still waiting for a first relay just before the 8 s bound
        await jest.advanceTimersByTimeAsync(7999);
        expect(store.loadingTrustedMints).toBe(true);
        await jest.advanceTimersByTimeAsync(1);
        await trusted;

        expect(instances[0].fetchEvents).not.toHaveBeenCalled();
        expect(instances[0].pool.listenerCount('relay:connect')).toBe(0);
        expect(instances[0].pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.loadingTrustedMints).toBe(false);
        expect(store.error).toBe(true);
        expect(store.ndk).toBeUndefined();
    });

    it('waits for a relay that connects after connect() returns', async () => {
        connectedRelays.mockReturnValue([]);
        const store = newStore() as any;
        store.validateNpub = () => 'ab'.repeat(32);

        const trusted = store.fetchMintsFromFollows();
        await jest.advanceTimersByTimeAsync(3000);
        expect(instances[0].fetchEvents).not.toHaveBeenCalled();

        connectedRelays.mockReturnValue([{}]);
        instances[0].pool.emit('relay:connect');
        await trusted;

        expect(instances[0].fetchEvents).toHaveBeenCalledTimes(1);
        expect(instances[0].pool.listenerCount('relay:connect')).toBe(0);
        expect(store.loadingTrustedMints).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('gives up on a fetch that never completes', async () => {
        const store = newStore() as any;
        store.validateNpub = () => 'ab'.repeat(32);
        const ndk = await store.getNdk();
        ndk.fetchEvents.mockReturnValueOnce(new Promise(() => {}));

        const trusted = store.fetchMintsFromFollows();
        // still waiting for the fetch just before the 15 s bound
        await jest.advanceTimersByTimeAsync(14999);
        expect(store.loadingTrustedMints).toBe(true);
        await jest.advanceTimersByTimeAsync(1);
        await trusted;

        expect(store.loadingTrustedMints).toBe(false);
        expect(store.error).toBe(true);
        expect(ndk.pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(jest.getTimerCount()).toBe(0);
    });

    it('keeps counting the users of the instance across a reset', async () => {
        let finishFetch!: (events: Set<any>) => void;
        const store = newStore() as any;
        store.validateNpub = () => 'ab'.repeat(32);
        store.stopConnectivityMonitoring = jest.fn();
        const ndk = await store.getNdk();
        ndk.fetchEvents.mockReturnValueOnce(
            new Promise((resolve) => (finishFetch = resolve))
        );

        // A discovery is still running when the wallet is reset.
        const trusted = store.fetchMintsFromFollows();
        await Promise.resolve();
        store.reset();
        expect(ndk.pool.removeRelay).not.toHaveBeenCalled();

        // A discovery started after the reset shares the instance and
        // leaves it to the one still running.
        await store.fetchMints();
        expect(MockNDK).toHaveBeenCalledTimes(1);
        expect(ndk.pool.removeRelay).not.toHaveBeenCalled();
        expect(store.ndk).toBe(ndk);

        // The last user disconnects it.
        finishFetch(new Set());
        await trusted;

        expect(ndk.pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(store.ndkUsers.size).toBe(0);
    });

    it('releasing a dropped instance leaves the current one alone', async () => {
        const store = newStore() as any;
        const first = await store.acquireNdk();
        // the shared instance is dropped while a call still holds it
        store.disconnectNdk();
        const second = await store.acquireNdk();

        store.releaseNdk(first);

        expect(store.ndk).toBe(second);
        expect(second.pool.removeRelay).not.toHaveBeenCalled();
        store.releaseNdk(second);
        expect(second.pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(store.ndkUsers.size).toBe(0);
    });

    it('cancels pending reconnects before removing the relays', async () => {
        const store = newStore() as any;
        const ndk = await store.getNdk();
        const relays = Array.from(ndk.pool.relays.values()) as any[];

        store.releaseNdk(await store.acquireNdk());

        expect(ndk.pool.removeRelay).toHaveBeenCalledTimes(4);
        relays.forEach((relay) => {
            const reset = relay.connectivity.resetReconnectionState;
            expect(reset).toHaveBeenCalledTimes(1);
            const removeOrder = ndk.pool.removeRelay.mock.calls.findIndex(
                ([url]: [string]) => url === relay.url
            );
            expect(reset.mock.invocationCallOrder[0]).toBeLessThan(
                ndk.pool.removeRelay.mock.invocationCallOrder[removeOrder]
            );
        });
    });

    it('stops the timers and reconnects of the removed relays', async () => {
        const store = newStore() as any;
        const ndk = await store.getNdk();
        const relays = Array.from(ndk.pool.relays.values()) as any[];
        const originals = relays.map((relay) => ({
            updateValidationRatio: relay.updateValidationRatio,
            connect: relay.connectivity.connect
        }));

        store.releaseNdk(await store.acquireNdk());

        relays.forEach((relay, i) => {
            // disconnect() clears the monitor intervals even when the relay
            // is already DISCONNECTED, where removeRelay() would skip it
            const disconnect = relay.connectivity.disconnect;
            expect(disconnect).toHaveBeenCalledTimes(1);
            const removeOrder = ndk.pool.removeRelay.mock.calls.findIndex(
                ([url]: [string]) => url === relay.url
            );
            expect(disconnect.mock.invocationCallOrder[0]).toBeLessThan(
                ndk.pool.removeRelay.mock.invocationCallOrder[removeOrder]
            );

            // the validation-ratio timer and any late reconnect end here
            expect(relay.updateValidationRatio).not.toBe(
                originals[i].updateValidationRatio
            );
            expect(relay.connectivity.connect).not.toBe(originals[i].connect);
            relay.updateValidationRatio();
            relay.connectivity.connect();
            expect(originals[i].updateValidationRatio).not.toHaveBeenCalled();
            expect(originals[i].connect).not.toHaveBeenCalled();
        });
    });

    it('fetchReviewerProfiles releases its instance', async () => {
        const store = newStore() as any;

        await store.fetchReviewerProfiles(['ab'.repeat(32)]);

        expect(instances).toHaveLength(1);
        expect(instances[0].fetchEvents).toHaveBeenCalledTimes(1);
        expect(instances[0].pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(store.ndkUsers.size).toBe(0);
        expect(store.loadingReviews).toBe(false);
    });

    it('fetchReviewerProfiles keeps an instance another discovery still uses', async () => {
        let finishFetch!: (events: Set<any>) => void;
        const store = newStore() as any;
        store.validateNpub = () => 'ab'.repeat(32);
        const ndk = await store.getNdk();
        ndk.fetchEvents.mockReturnValueOnce(
            new Promise((resolve) => (finishFetch = resolve))
        );

        const trusted = store.fetchMintsFromFollows();
        await store.fetchReviewerProfiles(['cd'.repeat(32)]);

        expect(ndk.pool.removeRelay).not.toHaveBeenCalled();
        expect(store.ndk).toBe(ndk);

        finishFetch(new Set());
        await trusted;

        expect(ndk.pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndkUsers.size).toBe(0);
    });

    it('fetchReviewerProfiles releases its instance when the fetch times out', async () => {
        const store = newStore() as any;
        const ndk = await store.getNdk();
        ndk.fetchEvents.mockReturnValueOnce(new Promise(() => {}));

        const profiles = store.fetchReviewerProfiles(['ab'.repeat(32)]);
        await jest.advanceTimersByTimeAsync(15000);
        await profiles;

        expect(ndk.pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(store.ndkUsers.size).toBe(0);
        expect(store.loadingReviews).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('fetchReviewerProfiles creates no instance when every profile is cached', async () => {
        const store = newStore() as any;
        const pubkey = 'ab'.repeat(32);
        store.reviewerProfiles.set(pubkey, { pubkey, npub: pubkey });

        await store.fetchReviewerProfiles([pubkey]);

        expect(MockNDK).not.toHaveBeenCalled();
        expect(store.loadingReviews).toBe(false);
    });

    it('fails both concurrent discoveries on one instance when no relay connects', async () => {
        connectedRelays.mockReturnValue([]);
        const store = newStore() as any;
        store.validateNpub = () => 'ab'.repeat(32);

        const all = store.fetchMints();
        const trusted = store.fetchMintsFromFollows();
        await jest.advanceTimersByTimeAsync(8000);
        await Promise.all([all, trusted]);

        expect(MockNDK).toHaveBeenCalledTimes(1);
        expect(instances[0].fetchEvents).not.toHaveBeenCalled();
        expect(store.loading).toBe(false);
        expect(store.loadingTrustedMints).toBe(false);
        expect(store.error).toBe(true);
        expect(store.ndkUsers.size).toBe(0);
        expect(store.ndk).toBeUndefined();
    });

    it('lets a discovery whose connect is still pending on reset finish', async () => {
        // Like NDK, connect() resolves when its timeout elapses, and only the
        // relays still in the pool can be connected.
        connect.mockImplementation(
            () => new Promise<void>((resolve) => setTimeout(resolve, 2000))
        );
        connectedRelays.mockImplementation(() =>
            Array.from(instances[0].pool.relays.values())
        );
        const store = newStore() as any;
        store.stopConnectivityMonitoring = jest.fn();

        const all = store.fetchMints();
        await Promise.resolve();
        store.reset();

        await jest.advanceTimersByTimeAsync(10000);
        await all;

        expect(store.error).toBe(false);
        expect(store.error_msg).toBeUndefined();
        expect(store.loading).toBe(false);
        expect(instances[0].subscribe).toHaveBeenCalledTimes(1);
        expect(instances[0].pool.removeRelay).toHaveBeenCalledTimes(4);
        expect(store.ndk).toBeUndefined();
        expect(store.ndkUsers.size).toBe(0);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('resolves the collector on the single subscription EOSE', async () => {
        const store = newStore();

        // Fake timers are installed and never advanced: waiting for the 10s
        // timeout would leave this promise pending.
        await store.fetchMints();

        expect(store.loading).toBe(false);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('makes concurrent callers wait on a single connect', async () => {
        let finishConnect!: () => void;
        connect.mockReturnValue(
            new Promise<void>((resolve) => (finishConnect = resolve))
        );
        const store = newStore() as any;

        let settled = 0;
        const calls = [store.getNdk(), store.getNdk()].map((p) =>
            p.then((ndk: any) => {
                settled++;
                return ndk;
            })
        );
        await Promise.resolve();
        expect(settled).toBe(0);

        finishConnect();
        const [first, second] = await Promise.all(calls);

        expect(first).toBe(second);
        expect(MockNDK).toHaveBeenCalledTimes(1);
        expect(connect).toHaveBeenCalledTimes(1);
    });

    it('starts over after a failed connect', async () => {
        connect.mockRejectedValueOnce(new Error('connect failed'));
        const store = newStore() as any;

        await expect(store.getNdk()).rejects.toThrow('connect failed');
        await expect(store.getNdk()).resolves.toBeDefined();

        expect(MockNDK).toHaveBeenCalledTimes(2);
        expect(connect).toHaveBeenCalledTimes(2);
    });
});

describe('CashuStore payment plans belong to the invoice they were quoted for', () => {
    const mints = ['https://mint.one', 'https://mint.two'];
    const amounts: { [invoice: string]: number } = {
        lnbc1first: 90000,
        lnbc1second: 100
    };
    // Different fees, so a payer that reads the other invoice's fee
    // reaches a different balance decision
    const fees: { [invoice: string]: number } = {
        lnbc1first: 5000,
        lnbc1second: 10
    };

    // The mint answers a quote request when the test calls answer[invoice]()
    const storeWithMint = (multiMint = false) => {
        const store = new CashuStore(
            { settings: { ecash: { enableMultiMint: multiMint } } } as any,
            {} as any,
            {} as any,
            { checkAndTriggerRatingModal: jest.fn() } as any
        );
        store.mintUrls = mints;
        store.selectedMintUrl = mints[0];
        store.multiMintSelectedUrls = multiMint ? mints : [];
        store.cashuWallets = { [mints[0]]: {} as any };
        store.mintBalances = { [mints[0]]: 100000 };
        const answer: { [invoice: string]: () => void } = {};
        jest.spyOn(store, 'createMeltQuoteCDK').mockImplementation(
            (_, invoice) =>
                new Promise((resolve) => {
                    answer[invoice] = () =>
                        resolve({
                            id: `quote for ${invoice}`,
                            amount: amounts[invoice],
                            fee_reserve: fees[invoice]
                        } as any);
                })
        );
        jest.spyOn(store as any, 'ensureMintAdded').mockResolvedValue(
            undefined
        );
        jest.spyOn(store, 'syncCDKBalances').mockResolvedValue(undefined);
        return { store, answer };
    };
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const load = async (
        { store, answer }: ReturnType<typeof storeWithMint>,
        invoice: string
    ) => {
        const loaded = store.getPayReq(invoice);
        await flush();
        answer[invoice]();
        return loaded;
    };
    // The multi-mint planner falls back to one regular quote, see below
    const quoteOf = (plan: CashuPaymentPlan, multiMint: boolean) =>
        multiMint ? plan.meltQuotes[0]?.meltQuote.id : plan.meltQuote?.quote;

    beforeEach(() => {
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(Bolt11Utils, 'decode').mockImplementation(
            (invoice) =>
                ({
                    num_satoshis: amounts[invoice],
                    payment_hash: `hash of ${invoice}`
                } as any)
        );
        Object.assign(CashuDevKit, {
            // only the first mint is funded: the multi-mint planner falls
            // back to one regular quote
            getBalances: jest.fn().mockResolvedValue({ [mints[0]]: 100000 }),
            getMintBalance: jest.fn().mockResolvedValue(100000),
            melt: jest
                .fn()
                .mockResolvedValue({ state: 'Paid', amount: 0, fee_paid: 0 }),
            restore: jest.fn().mockResolvedValue(0)
        });
    });

    afterEach(() => jest.restoreAllMocks());

    it.each([false, true])(
        'keeps the quote of a plan when another invoice is quoted after it (multi-mint: %p)',
        async (multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store, answer } = wallet;
            const first = await load(wallet, 'lnbc1first');

            const second = store.getPayReq('lnbc1second');
            await flush();

            expect(quoteOf(first, multiMint)).toBe('quote for lnbc1first');
            expect(first.feeEstimate).toBe(5000);
            await store.payLnInvoiceFromEcash({ plan: first });
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            expect(CashuDevKit.melt).toHaveBeenCalledWith(
                mints[0],
                'quote for lnbc1first'
            );

            answer.lnbc1second();
            expect(quoteOf(await second, multiMint)).toBe(
                'quote for lnbc1second'
            );
        }
    );

    it.each([false, true])(
        'gives overlapping quotes of two invoices each their own plan, whichever answers last (multi-mint: %p)',
        async (multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store, answer } = wallet;
            const firstLoading = store.getPayReq('lnbc1first');
            await flush();
            const second = await load(wallet, 'lnbc1second');

            answer.lnbc1first();
            const first = await firstLoading;

            expect(first.paymentRequest).toBe('lnbc1first');
            expect(first.payReq?.payment_hash).toBe('hash of lnbc1first');
            expect(quoteOf(first, multiMint)).toBe('quote for lnbc1first');
            expect(first.feeEstimate).toBe(5000);
            expect(second.paymentRequest).toBe('lnbc1second');
            expect(second.payReq?.payment_hash).toBe('hash of lnbc1second');
            expect(quoteOf(second, multiMint)).toBe('quote for lnbc1second');
            expect(second.feeEstimate).toBe(10);
            await store.payLnInvoiceFromEcash({ plan: first });
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            expect(CashuDevKit.melt).toHaveBeenCalledWith(
                mints[0],
                'quote for lnbc1first'
            );
        }
    );

    it.each([false, true])(
        'pays the invoice of the plan it is handed, not the one quoted last (multi-mint: %p)',
        async (multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store } = wallet;
            const second = await load(wallet, 'lnbc1second');
            await load(wallet, 'lnbc1first');

            const payment = await store.payLnInvoiceFromEcash({
                plan: second
            });

            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            expect(CashuDevKit.melt).toHaveBeenCalledWith(
                mints[0],
                'quote for lnbc1second'
            );
            expect(payment?.getPaymentRequest).toBe('lnbc1second');
            expect(payment?.paymentHash).toBe('hash of lnbc1second');
        }
    );

    it.each([
        ['missing', false],
        ['missing', true],
        ['without an invoice', false],
        ['without an invoice', true]
    ])(
        'pays nothing when the plan is %s (multi-mint: %p)',
        async (kind, multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store } = wallet;
            const loaded = await load(wallet, 'lnbc1second');
            const plan =
                kind === 'missing'
                    ? undefined
                    : { ...loaded, paymentRequest: '' };

            await expect(
                store.payLnInvoiceFromEcash({ plan })
            ).resolves.toBeUndefined();

            expect(CashuDevKit.melt).not.toHaveBeenCalled();
            expect(store.paymentError).toBe(true);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.noPaymentRequestAvailable'
            );
        }
    );

    it('pays nothing and sets no error for a donation without a plan', async () => {
        const wallet = storeWithMint();
        const { store } = wallet;

        await expect(
            store.payLnInvoiceFromEcash({
                plan: undefined,
                isDonationPayment: true
            })
        ).resolves.toBeUndefined();

        expect(CashuDevKit.melt).not.toHaveBeenCalled();
        expect(store.paymentError).toBeUndefined();
        expect(store.paymentErrorMsg).toBeUndefined();
    });

    // Every field getPayReq could write before it returned plans
    const sharedState = (store: CashuStore) => ({
        loading: store.loading,
        error: store.error,
        error_msg: store.error_msg,
        paymentPreimage: store.paymentPreimage,
        paymentSuccess: store.paymentSuccess,
        paymentError: store.paymentError,
        paymentErrorMsg: store.paymentErrorMsg,
        paymentFee: store.paymentFee,
        paymentStartTime: store.paymentStartTime,
        paymentDuration: store.paymentDuration,
        noteKey: store.noteKey,
        payments: store.payments,
        pendingMelts: [...store.pendingMelts],
        mintBalances: { ...store.mintBalances },
        hashesInFlight: [...(store as any).paymentHashesInFlight]
    });

    it.each([
        ['quoted', true],
        ['quoted', false],
        ['refused by the mint', true],
        ['refused by the mint', false]
    ])(
        'writes nothing to the store when the invoice is %s (loading before: %p)',
        async (outcome, loading) => {
            const wallet = storeWithMint();
            const { store } = wallet;
            Object.assign(store, {
                loading,
                paymentPreimage: 'preimage of an earlier payment',
                paymentSuccess: true,
                paymentError: false,
                paymentErrorMsg: '',
                paymentFee: 1,
                noteKey: 'note of an earlier payment'
            });
            if (outcome !== 'quoted') {
                (store.createMeltQuoteCDK as jest.Mock).mockRejectedValue(
                    new Error('mint offline')
                );
            }
            const before = sharedState(store);

            const loadingPlan = store.getPayReq('lnbc1second');
            expect(sharedState(store)).toEqual(before);
            await flush();
            if (outcome === 'quoted') wallet.answer.lnbc1second();
            const plan = await loadingPlan;

            expect(plan.error).toBe(
                outcome === 'quoted' ? undefined : 'mint offline'
            );
            expect(sharedState(store)).toEqual(before);
        }
    );

    it('records the invoice of its plan when another one is quoted during the balance check', async () => {
        const wallet = storeWithMint();
        const { store } = wallet;
        const second = await load(wallet, 'lnbc1second');
        let first: CashuPaymentPlan | undefined;
        // Enough for lnbc1second and its fee, not for lnbc1first's fee
        (CashuDevKit.getMintBalance as jest.Mock).mockImplementation(
            async () => {
                first = await load(wallet, 'lnbc1first');
                return 1000;
            }
        );

        const payment = await store.payLnInvoiceFromEcash({ plan: second });

        expect(first?.meltQuote?.quote).toBe('quote for lnbc1first');
        expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.melt).toHaveBeenCalledWith(
            mints[0],
            'quote for lnbc1second'
        );
        expect(payment?.getPaymentRequest).toBe('lnbc1second');
        expect(payment?.paymentHash).toBe('hash of lnbc1second');
        expect(payment?.meltResponse.quote?.quote).toBe(
            'quote for lnbc1second'
        );
    });

    it('records the invoice of its plan when another one is quoted during a multi-mint melt', async () => {
        const wallet = storeWithMint(true);
        const { store } = wallet;
        const second = await load(wallet, 'lnbc1second');
        let first: CashuPaymentPlan | undefined;
        (CashuDevKit.melt as jest.Mock).mockImplementation(async () => {
            first = await load(wallet, 'lnbc1first');
            return { state: 'Paid', amount: 100, fee_paid: 0 };
        });

        const payment = await store.payLnInvoiceFromEcash({ plan: second });

        expect(first && quoteOf(first, true)).toBe('quote for lnbc1first');
        expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.melt).toHaveBeenCalledWith(
            mints[0],
            'quote for lnbc1second'
        );
        expect(payment?.getPaymentRequest).toBe('lnbc1second');
        expect(payment?.paymentHash).toBe('hash of lnbc1second');
        expect(payment?.meltResponse.quote?.quote).toBe(
            'quote for lnbc1second'
        );
    });

    // The melt of the first payment does not resolve until the test says so
    const holdMelt = () => {
        let release: () => void = () => {};
        (CashuDevKit.melt as jest.Mock).mockImplementation(
            () =>
                new Promise((resolve) => {
                    release = () =>
                        resolve({ state: 'Paid', amount: 100, fee_paid: 0 });
                })
        );
        return () => release();
    };

    it.each([false, true])(
        'refuses a second payment of a plan that is still being paid (multi-mint: %p)',
        async (multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store } = wallet;
            const plan = await load(wallet, 'lnbc1second');
            const release = holdMelt();

            const first = store.payLnInvoiceFromEcash({ plan });
            await flush();
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);

            await expect(
                store.payLnInvoiceFromEcash({ plan })
            ).resolves.toBeUndefined();
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            // the refused attempt leaves the first payment's state alone
            expect(store.paymentError).toBe(false);

            release();
            await first;
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
        }
    );

    // The screen and the NWC service each hold their own plan
    it.each([false, true])(
        'refuses another plan of an invoice that is still being paid (multi-mint: %p)',
        async (multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store } = wallet;
            const plan = await load(wallet, 'lnbc1second');
            const other = await load(wallet, 'lnbc1second');
            expect(other).not.toBe(plan);
            const release = holdMelt();

            const first = store.payLnInvoiceFromEcash({ plan });
            await flush();

            await expect(
                store.payLnInvoiceFromEcash({ plan: other })
            ).resolves.toBeUndefined();
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            expect(store.paymentError).toBe(false);

            release();
            await first;
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
        }
    );

    // Nothing may await between the in-flight check and adding the hash,
    // or two calls started together both get past the check
    it.each([false, true])(
        'refuses a second payment started in the same tick as the first (multi-mint: %p)',
        async (multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store } = wallet;
            const plan = await load(wallet, 'lnbc1second');
            const release = holdMelt();

            const first = store.payLnInvoiceFromEcash({ plan });
            const second = store.payLnInvoiceFromEcash({ plan });
            await flush();

            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            await expect(second).resolves.toBeUndefined();
            expect(store.paymentError).toBe(false);

            release();
            await first;
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
        }
    );

    it.each([false, true])(
        'does not quote an invoice again while it is being paid (multi-mint: %p)',
        async (multiMint) => {
            const wallet = storeWithMint(multiMint);
            const { store } = wallet;
            const plan = await load(wallet, 'lnbc1second');
            const release = holdMelt();

            const first = store.payLnInvoiceFromEcash({ plan });
            await flush();
            const quotes = (store.createMeltQuoteCDK as jest.Mock).mock.calls
                .length;

            const requoted = await store.getPayReq('lnbc1second');

            expect(requoted.error).toBe('stores.CashuStore.pending');
            expect(requoted.payReq?.payment_hash).toBe('hash of lnbc1second');
            expect(requoted.meltQuote).toBeUndefined();
            expect(requoted.meltQuotes).toEqual([]);
            expect(requoted.feeEstimate).toBeUndefined();
            expect(
                (store.createMeltQuoteCDK as jest.Mock).mock.calls.length
            ).toBe(quotes);
            await expect(
                store.payLnInvoiceFromEcash({ plan: requoted })
            ).resolves.toBeUndefined();
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);

            release();
            await first;
        }
    );

    // The mint keeps the melt after payLnInvoiceFromEcash has returned, and
    // may still pay it. Other mints don't know that
    describe('while the mint has not settled an earlier payment', () => {
        const otherMint = 'https://mint.other';
        // Ends with the melt of lnbc1second left pending at the first mint
        // and another mint selected, which would not refuse the invoice
        const leftPending = async (multiMint: boolean) => {
            const wallet = storeWithMint(multiMint);
            const { store } = wallet;
            const plan = await load(wallet, 'lnbc1second');
            const stale = await load(wallet, 'lnbc1second');
            (CashuDevKit.melt as jest.Mock).mockResolvedValueOnce({
                state: 'Pending',
                amount: 100,
                fee_paid: 0
            });
            await store.payLnInvoiceFromEcash({ plan });
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            expect(store.pendingMelts).toEqual([
                expect.objectContaining({
                    source: 'payment',
                    request: 'lnbc1second'
                })
            ]);

            store.mintUrls = [mints[0], otherMint];
            store.selectedMintUrl = otherMint;
            store.multiMintSelectedUrls = [mints[0], otherMint];
            store.cashuWallets = {
                [mints[0]]: {} as any,
                [otherMint]: {} as any
            };
            store.mintBalances = { [mints[0]]: 0, [otherMint]: 100000 };
            (CashuDevKit.getBalances as jest.Mock).mockResolvedValue({
                [otherMint]: 100000
            });
            (store.createMeltQuoteCDK as jest.Mock).mockClear();
            return { ...wallet, stale };
        };

        it.each([false, true])(
            'does not quote the invoice again (multi-mint: %p)',
            async (multiMint) => {
                const { store } = await leftPending(multiMint);

                const requoted = await store.getPayReq('lnbc1second');

                expect(requoted.error).toBe(
                    'stores.CashuStore.paymentInFlight'
                );
                expect(requoted.payReq?.payment_hash).toBe(
                    'hash of lnbc1second'
                );
                expect(requoted.meltQuote).toBeUndefined();
                expect(requoted.meltQuotes).toEqual([]);
                expect(store.createMeltQuoteCDK).not.toHaveBeenCalled();
            }
        );

        it.each([false, true])(
            'does not pay the invoice with a plan quoted before (multi-mint: %p)',
            async (multiMint) => {
                const { store, stale } = await leftPending(multiMint);
                const payments = store.payments;
                (store.syncCDKBalances as jest.Mock).mockClear();

                await expect(
                    store.payLnInvoiceFromEcash({ plan: stale })
                ).resolves.toBeUndefined();

                expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
                // no proofs moved
                expect(store.syncCDKBalances).not.toHaveBeenCalled();
                // the first attempt has ended, so the screen of this one
                // needs an outcome to show
                expect(store.paymentError).toBe(true);
                expect(store.paymentErrorMsg).toBe(
                    'stores.CashuStore.paymentInFlight'
                );
                expect(store.payments).toEqual(payments);
                expect(store.pendingMelts).toHaveLength(1);
                expect((store as any).paymentHashesInFlight.size).toBe(0);
            }
        );

        it('does not re-quote an expired plan for the invoice', async () => {
            const { store, stale } = await leftPending(false);
            stale.meltQuote!.expiry = 1;

            await store.payLnInvoiceFromEcash({ plan: stale });

            expect(store.createMeltQuoteCDK).not.toHaveBeenCalled();
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
        });

        it('refuses the invoice in upper case, as QR codes hold it', async () => {
            const { store } = await leftPending(false);
            amounts.LNBC1SECOND = amounts.lnbc1second;

            const requoted = await store.getPayReq('LNBC1SECOND');
            delete amounts.LNBC1SECOND;

            expect(requoted.error).toBe('stores.CashuStore.paymentInFlight');
            expect(store.createMeltQuoteCDK).not.toHaveBeenCalled();
        });

        it('still quotes and pays another invoice', async () => {
            const wallet = await leftPending(false);
            const plan = await load(wallet, 'lnbc1first');

            expect(plan.error).toBeUndefined();
            await wallet.store.payLnInvoiceFromEcash({ plan });
            expect(CashuDevKit.melt).toHaveBeenLastCalledWith(
                otherMint,
                'quote for lnbc1first'
            );
            expect(wallet.store.paymentSuccess).toBe(true);
        });

        it('quotes and pays the invoice again once reconcile finds the mint did not pay it', async () => {
            const wallet = await leftPending(false);
            const { store } = wallet;
            store.cdkInitialized = true;
            (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValueOnce({
                state: 'Unpaid'
            });

            await store.reconcilePendingMelts();

            expect(store.pendingMelts).toEqual([]);
            const plan = await load(wallet, 'lnbc1second');
            expect(plan.error).toBeUndefined();
            await store.payLnInvoiceFromEcash({ plan });
            expect(CashuDevKit.melt).toHaveBeenLastCalledWith(
                otherMint,
                'quote for lnbc1second'
            );
            expect(store.paymentSuccess).toBe(true);
        });

        // Those pay invoices of the user's own node
        it.each(['sweep', 'claim'] as const)(
            'does not refuse the invoice for a pending %s',
            async (source) => {
                const wallet = await leftPending(false);
                const { store } = wallet;
                store.pendingMelts = store.pendingMelts.map((melt) => ({
                    ...melt,
                    source
                }));

                const plan = await load(wallet, 'lnbc1second');

                expect(plan.error).toBeUndefined();
                expect(plan.meltQuote?.quote).toBe('quote for lnbc1second');
            }
        );
    });

    it('quotes the invoice again once its payment has ended', async () => {
        const wallet = storeWithMint(true);
        const { store } = wallet;
        const plan = await load(wallet, 'lnbc1second');
        await store.payLnInvoiceFromEcash({ plan });

        const requoted = await load(wallet, 'lnbc1second');

        expect(requoted.error).toBeUndefined();
        expect(quoteOf(requoted, true)).toBe('quote for lnbc1second');
    });
});

describe('CashuStore single-mint melt state', () => {
    const payingStore = () => {
        const store: any = new CashuStore(
            { implementation: 'lnd', settings: {}, lndDir: 'lnd' } as any,
            {} as any,
            {} as any,
            { checkAndTriggerRatingModal: jest.fn() } as any
        );
        // cdkInitialized stays false so syncCDKBalances early-returns
        store.selectedMintUrl = 'https://mint.example.com';
        store.payments = [];
        return store;
    };
    const testPlan = (payReq: any = {}): CashuPaymentPlan => ({
        paymentRequest: 'lnbc10n1ptestinvoice',
        plannerSkips: [],
        payReq,
        meltQuote: {
            quote: 'quote-1',
            amount: 1000,
            fee_reserve: 10,
            state: 'Unpaid',
            expiry: 9999999999
        },
        mintUrl: 'https://mint.example.com',
        meltQuotes: [],
        multiMint: false,
        mintBalance: 0,
        amount: 0
    });
    // Quotes lnbc1other with the store paying the test plan, as the NWC
    // service or another screen would
    const quoteOtherInvoice = (store: any) => {
        store.mintUrls = ['https://mint.example.com'];
        store.cashuWallets = { 'https://mint.example.com': {} };
        jest.spyOn(Bolt11Utils, 'decode').mockReturnValue({
            num_satoshis: 500,
            payment_hash: 'hash of lnbc1other'
        } as any);
        jest.spyOn(store, 'createMeltQuoteCDK').mockResolvedValue({
            id: 'quote for lnbc1other',
            amount: 500,
            fee_reserve: 1
        });
        return store.getPayReq('lnbc1other');
    };

    beforeEach(() => {
        jest.clearAllMocks();
        // the success path schedules the rating modal, which would otherwise
        // outlive the test and force the worker to exit
        jest.useFakeTimers();
        (CashuDevKit.getMintBalance as jest.Mock).mockResolvedValue(1_000_000);
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.clearAllTimers();
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    // CDK 0.18 waits out Pending and only resolves Paid, but the bridge
    // types allow any state. The single-mint path used to report any
    // resolved melt as a paid invoice, with an empty preimage.
    it('does not report a resolved Pending melt as a successful payment', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Pending',
            amount: 1000,
            fee_paid: 0
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe('stores.CashuStore.paymentInFlight');
        expect(store.paymentPreimage).toBe('');
        // the payment is recorded as in flight, with no preimage, so a mint
        // that settles it later can still be reconciled against it
        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(true);
        expect(store.payments[0].payment_preimage).toBe('');
        // callers such as NWC tell this apart from a failure
        expect(store.inFlightPayment).toBe(store.payments[0]);
        expect(store.pendingMelts).toEqual([
            expect.objectContaining({
                quote: 'quote-1',
                mintUrl: 'https://mint.example.com',
                source: 'payment',
                amount: 1000,
                feeReserve: 10
            })
        ]);
    });

    // A mint that has settled the quote without paying it is finished with
    // the melt: nothing is in flight, so nothing should be left behind
    it('leaves nothing behind when the mint settles the melt unpaid', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Unpaid',
            amount: 1000,
            fee_paid: 0
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe(
            'stores.CashuStore.errorPayingInvoice'
        );
        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toEqual([]);
    });

    // A donation is paid after the payment the caller asked about, so its
    // melt must not be reported as that payment's
    it('does not set inFlightPayment for a donation melt left Pending', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Pending',
            amount: 1000,
            fee_paid: 0
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan(),
            isDonationPayment: true
        });

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(true);
        expect(store.inFlightPayment).toBeUndefined();
    });

    it('does not set inFlightPayment for a donation melt that threw while CDK holds the quote', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockRejectedValue(new Error('lost'));
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            state: 'Pending'
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan(),
            isDonationPayment: true
        });

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(true);
        expect(store.inFlightPayment).toBeUndefined();
    });

    it.each(['resetPaymentState', 'clearPaymentResult'])(
        '%s clears the in-flight payment',
        async (method) => {
            const store = payingStore();
            (CashuDevKit.melt as jest.Mock).mockResolvedValue({
                state: 'Pending',
                amount: 1000,
                fee_paid: 0
            });
            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: testPlan()
            });
            expect(store.inFlightPayment).toBeDefined();

            store[method]();

            expect(store.inFlightPayment).toBeUndefined();
            // the recorded payment is what NWC falls back to
            expect(store.payments[0].isInTransit).toBe(true);
        }
    );

    it('clears the in-flight payment from a previous attempt', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValueOnce({
            state: 'Pending',
            amount: 1000,
            fee_paid: 0
        });
        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });
        expect(store.inFlightPayment).toBeDefined();
        // the mint has settled it since, or the invoice would be refused
        store.pendingMelts = [];

        (CashuDevKit.melt as jest.Mock).mockResolvedValueOnce({
            state: 'Unpaid',
            amount: 1000,
            fee_paid: 0
        });
        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(store.inFlightPayment).toBeUndefined();
    });

    // The melt is tracked before it is executed, so a crash mid-melt is
    // recoverable. A melt that resolves Paid has to clear that tracking.
    it('records a Paid melt as a successful payment and stops tracking it', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Paid',
            amount: 1000,
            fee_paid: 2,
            preimage: 'a'.repeat(64)
        });
        // set by a mint or token operation, which the payment leaves alone
        store.loading = true;

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(store.paymentError).toBe(false);
        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentPreimage).toBe('a'.repeat(64));
        expect(store.paymentFee).toBe(2);
        expect(store.inFlightPayment).toBeUndefined();
        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(false);
        expect(store.pendingMelts).toEqual([]);
        expect(store.loading).toBe(true);
    });

    // CDK history keeps no outgoing record, so a kill after the untrack but
    // before the payment write would lose a paid invoice from activity
    it('stores a Paid payment before it stops tracking the melt', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Paid',
            amount: 1000,
            fee_paid: 2,
            preimage: 'a'.repeat(64)
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        const keys = (Storage.setItem as jest.Mock).mock.calls.map(
            ([key]) => key
        );
        const paymentsWrite = keys.indexOf('lnd-cashu-payments');
        const untrackWrite = keys.lastIndexOf('lnd-cashu-pending-melts');
        expect(paymentsWrite).toBeGreaterThan(-1);
        expect(untrackWrite).toBeGreaterThan(paymentsWrite);
    });

    it('keeps tracking a Paid melt whose payment could not be stored', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Paid',
            amount: 1000,
            fee_paid: 2,
            preimage: 'a'.repeat(64)
        });
        (Storage.setItem as jest.Mock).mockImplementation(async (key) => {
            if (key === 'lnd-cashu-payments') throw new Error('disk full');
            return true;
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        // reconcile settles it from the mint on the next pass
        expect(store.pendingMelts).toEqual([
            expect.objectContaining({ quote: 'quote-1' })
        ]);
    });

    // What CDK does with a melt the mint has not settled: it waits, and if
    // it stops waiting it throws while its saga still holds the quote. The
    // quote CDK then returns is its local copy, still Unpaid.
    it('reports a melt that threw while CDK still holds it as in flight', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockRejectedValue(
            new Error('Subscription closed')
        );
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid',
            used_by_operation: 'op-1'
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledWith(
            'https://mint.example.com',
            'quote-1'
        );
        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentErrorMsg).toBe('stores.CashuStore.paymentInFlight');
        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(true);
        expect(store.payments[0].bolt11).toBe('lnbc10n1ptestinvoice');
        expect(store.inFlightPayment).toBe(store.payments[0]);
        expect(store.pendingMelts).toHaveLength(1);
    });

    describe('when the payment history write fails', () => {
        const rejectPaymentsWrite = () =>
            (Storage.setItem as jest.Mock).mockImplementation((key: string) =>
                key.endsWith('-cashu-payments')
                    ? Promise.reject(new Error('Keychain write failed'))
                    : Promise.resolve(true)
            );

        it('still reports a resolved Pending melt as in flight', async () => {
            const store = payingStore();
            rejectPaymentsWrite();
            (CashuDevKit.melt as jest.Mock).mockResolvedValue({
                state: 'Pending',
                amount: 1000,
                fee_paid: 0
            });

            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: testPlan()
            });

            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.payments).toHaveLength(1);
            expect(store.inFlightPayment).toBe(store.payments[0]);
            expect(store.pendingMelts).toHaveLength(1);
        });

        it('still reports a melt that threw while CDK holds it as in flight', async () => {
            const store = payingStore();
            rejectPaymentsWrite();
            (CashuDevKit.melt as jest.Mock).mockRejectedValue(
                new Error('Subscription closed')
            );
            (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-1',
                state: 'Unpaid',
                used_by_operation: 'op-1'
            });

            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: testPlan()
            });

            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.payments).toHaveLength(1);
            expect(store.inFlightPayment).toBe(store.payments[0]);
            expect(store.pendingMelts).toHaveLength(1);
        });
    });

    // The in-flight record must use the plan's invoice, not the one quoted
    // last by the time melt() throws (#5137)
    it('records an in-flight payment for the invoice of its plan when another one is quoted meanwhile', async () => {
        const store = payingStore();
        let other: CashuPaymentPlan | undefined;
        (CashuDevKit.melt as jest.Mock).mockImplementation(async () => {
            other = await quoteOtherInvoice(store);
            throw new Error('Subscription closed');
        });
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid',
            used_by_operation: 'op-1'
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan({ payment_hash: 'hash of the paid invoice' })
        });

        expect(other?.meltQuote?.quote).toBe('quote for lnbc1other');
        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].bolt11).toBe('lnbc10n1ptestinvoice');
        expect(store.payments[0].payment_hash).toBe('hash of the paid invoice');
        expect(store.pendingMelts[0].request).toBe('lnbc10n1ptestinvoice');
    });

    it('records a Pending melt under the invoice of its plan when another one is quoted meanwhile', async () => {
        const store = payingStore();
        let other: CashuPaymentPlan | undefined;
        (CashuDevKit.melt as jest.Mock).mockImplementation(async () => {
            other = await quoteOtherInvoice(store);
            return { state: 'Pending', amount: 1000, fee_paid: 0 };
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan({ payment_hash: 'hash of the paid invoice' })
        });

        expect(other?.meltQuote?.quote).toBe('quote for lnbc1other');
        expect(store.paymentErrorMsg).toBe('stores.CashuStore.paymentInFlight');
        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].bolt11).toBe('lnbc10n1ptestinvoice');
        expect(store.payments[0].payment_hash).toBe('hash of the paid invoice');
    });

    // The mint paid after CDK stopped waiting; checking the quote finalizes
    // the melt, so this is a payment, not one in flight
    it('reports a melt that threw as paid when its quote says the mint paid', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockRejectedValue(
            new Error('Subscription closed')
        );
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Paid',
            payment_preimage: 'c'.repeat(64)
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(store.paymentError).toBe(false);
        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentPreimage).toBe('c'.repeat(64));
        // the quote does not carry the fee
        expect(store.paymentFee).toBeUndefined();
        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(false);
        expect(store.payments[0].getAmount).toBe(1000);
        expect(store.payments[0].getFee).toBe('');
        expect(store.pendingMelts).toEqual([]);
    });

    // CDK released the quote: the saga compensated and the proofs are back
    it('stops tracking a melt that threw once CDK has released the quote', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockRejectedValue(
            new Error('Payment failed')
        );
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid'
        });

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).not.toBe(
            'stores.CashuStore.paymentInFlight'
        );
        expect(store.inFlightPayment).toBeUndefined();
        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toEqual([]);
    });

    it('keeps tracking a melt whose state cannot be checked', async () => {
        const store = payingStore();
        (CashuDevKit.melt as jest.Mock).mockRejectedValue(
            new Error('network request failed')
        );
        (CashuDevKit.checkMeltQuote as jest.Mock).mockRejectedValue(
            new Error('network request failed')
        );

        await store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });

        expect(store.paymentSuccess).toBe(false);
        expect(store.payments).toEqual([]);
        // the mint may have taken the ecash and be paying: reconciliation
        // decides, not the failed round trip
        expect(store.pendingMelts).toHaveLength(1);
    });

    // CDK reserves the proofs a melt moved for as long as the mint may
    // settle it, so the balance from before the attempt is stale
    it.each(['Pending', 'Unpaid'])(
        'refreshes balances after a %s melt',
        async (state) => {
            const store = payingStore();
            store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
            (CashuDevKit.melt as jest.Mock).mockResolvedValue({
                state,
                amount: 1000,
                fee_paid: 0
            });

            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: testPlan()
            });

            expect(store.paymentSuccess).toBe(false);
            expect(store.syncCDKBalances).toHaveBeenCalledWith(true);
        }
    );

    // The quote is tracked before the melt starts. A reconcile pass in
    // between would find an Unpaid quote no saga holds yet and untrack it,
    // losing the record a kill mid-melt depends on.
    it('keeps a quote from reconcile while it is being tracked', async () => {
        const store = payingStore();
        store.cdkInitialized = true;
        store.mintUrls = ['https://mint.example.com'];
        store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
        let persistTracked: (value: boolean) => void = () => {};
        (Storage.setItem as jest.Mock).mockImplementationOnce(
            () => new Promise((resolve) => (persistTracked = resolve))
        );
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid'
        });
        let finishMelt: (value: any) => void = () => {};
        (CashuDevKit.melt as jest.Mock).mockImplementation(
            () => new Promise((resolve) => (finishMelt = resolve))
        );

        // fake timers are on, so drain microtasks rather than wait
        const settle = async () => {
            for (let i = 0; i < 20; i++) await Promise.resolve();
        };

        const paying = store.payLnInvoiceFromEcash({
            amount: '1000',
            plan: testPlan()
        });
        await settle();
        expect(store.pendingMelts).toHaveLength(1);

        await store.reconcilePendingMelts();

        expect(CashuDevKit.checkMeltQuote).not.toHaveBeenCalled();
        expect(store.pendingMelts).toHaveLength(1);

        persistTracked(true);
        await settle();
        expect(CashuDevKit.melt).toHaveBeenCalledWith(
            'https://mint.example.com',
            'quote-1'
        );
        finishMelt({
            state: 'Paid',
            amount: 1000,
            fee_paid: 1,
            preimage: 'a'.repeat(64)
        });
        await paying;

        expect(store.paymentSuccess).toBe(true);
        expect(store.pendingMelts).toEqual([]);
    });

    // After a melt throws, the pay path checks the quote itself. A reconcile
    // pass checking it at the same time recorded the payment, and the pay
    // path then stored it again, or got CDK's "Concurrent update detected"
    // and reported a paid invoice as failed.
    describe('while the pay path checks a melt that threw', () => {
        const reconcilablePayingStore = () => {
            const store = payingStore();
            store.cdkInitialized = true;
            store.mintUrls = ['https://mint.example.com'];
            store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
            return store;
        };

        const settle = async () => {
            for (let i = 0; i < 50; i++) await Promise.resolve();
        };

        const startPaying = async (store: any, check: Promise<any>) => {
            (CashuDevKit.melt as jest.Mock).mockRejectedValue(
                new Error('Subscription closed')
            );
            (CashuDevKit.checkMeltQuote as jest.Mock)
                .mockReset()
                .mockReturnValueOnce(check);
            const paying = store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: testPlan()
            });
            await settle();
            expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);
            // wrapped: an async function returning the promise would wait
            // for the payment to finish
            return { paying };
        };

        it('leaves a quote that turns out paid to the pay path', async () => {
            const store = reconcilablePayingStore();
            let answer: (quote: any) => void = () => {};
            const { paying } = await startPaying(
                store,
                new Promise((resolve) => (answer = resolve))
            );
            (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-1',
                state: 'Paid',
                payment_preimage: 'c'.repeat(64)
            });

            await store.reconcilePendingMelts();
            answer({
                id: 'quote-1',
                state: 'Paid',
                payment_preimage: 'c'.repeat(64)
            });
            await paying;

            expect(store.paymentSuccess).toBe(true);
            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].isInTransit).toBe(false);
            expect(store.pendingMelts).toEqual([]);
            expect(store.meltsInProgress.size).toBe(0);
            // reconcile never asked
            expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);
        });

        it('records a melt still in flight once, then leaves it to reconcile', async () => {
            const store = reconcilablePayingStore();
            let answer: (quote: any) => void = () => {};
            const { paying } = await startPaying(
                store,
                new Promise((resolve) => (answer = resolve))
            );
            const inFlight = {
                id: 'quote-1',
                state: 'Unpaid',
                used_by_operation: 'op-1'
            };
            (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue(
                inFlight
            );

            await store.reconcilePendingMelts();
            answer(inFlight);
            await paying;

            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].isInTransit).toBe(true);
            expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);

            // released once the pay path is done with it
            await store.reconcilePendingMelts();
            expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(2);
            expect(store.payments).toHaveLength(1);
            expect(store.pendingMelts).toHaveLength(1);
        });

        // A mint that never answers would otherwise keep the payment screen
        // waiting, and the quote from reconcile, until restart
        it('reports the payment in flight when the mint does not answer the check', async () => {
            const store = reconcilablePayingStore();
            const { paying } = await startPaying(store, new Promise(() => {}));

            await jest.advanceTimersByTimeAsync(10_000);
            await paying;

            expect(store.paymentSuccess).toBe(false);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].isInTransit).toBe(true);
            expect(store.pendingMelts).toHaveLength(1);
            expect(store.meltsInProgress.size).toBe(0);
        });
    });

    // CDK has no timeout on the melt call. With the mint gone mid-melt, the
    // Sending screen kept waiting for as long as CDK did.
    describe('a melt that does not return in time', () => {
        let finishMelt: (result: any) => void = () => {};
        let failMelt: (error: Error) => void = () => {};

        const timedOutStore = () => {
            const store = payingStore();
            store.cdkInitialized = true;
            store.mintUrls = ['https://mint.example.com'];
            store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
            // what earlier tests set would answer a reconcile pass here
            (CashuDevKit.checkMeltQuote as jest.Mock).mockReset();
            (CashuDevKit.melt as jest.Mock).mockImplementation(
                () =>
                    new Promise((resolve, reject) => {
                        finishMelt = resolve;
                        failMelt = reject;
                    })
            );
            return store;
        };

        const pay = (store: any) =>
            store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: testPlan({ payment_hash: 'hash-1' })
            });

        const payUntilTimeout = async (store: any) => {
            const paying = pay(store);
            await jest.advanceTimersByTimeAsync(60_000);
            await paying;
        };

        const settle = async () => {
            for (let i = 0; i < 100; i++) await Promise.resolve();
        };

        const expectReleased = (store: any) => {
            expect(store.meltsInProgress.size).toBe(0);
            expect(store.paymentHashesInFlight.size).toBe(0);
        };

        it('waits 60 s for the melt', async () => {
            const store = timedOutStore();
            pay(store);

            await jest.advanceTimersByTimeAsync(59_999);
            expect(store.paymentError).toBe(false);
            expect(store.payments).toEqual([]);

            await jest.advanceTimersByTimeAsync(1);
            await settle();
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
        });

        it('ends the payment in flight and keeps the quote and the payment hash held', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);

            expect(store.paymentSuccess).toBe(false);
            expect(store.paymentError).toBe(true);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].isInTransit).toBe(true);
            expect(store.pendingMelts).toHaveLength(1);
            expect(store.meltsInProgress.has('quote-1')).toBe(true);
            expect(store.paymentHashesInFlight.has('hash-1')).toBe(true);
        });

        // The NWC leg holds the budget for this payment
        it('sets the in-flight payment after the timeout', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);

            expect(store.inFlightPayment).toBe(store.payments[0]);
            expect(store.inFlightPayment.bolt11).toBe('lnbc10n1ptestinvoice');
            expect(store.inFlightPayment.meltResponse.quote.quote).toBe(
                'quote-1'
            );
        });

        it('does not set the in-flight payment for a donation', async () => {
            const store = timedOutStore();
            const paying = store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: testPlan({ payment_hash: 'hash-1' }),
                isDonationPayment: true
            });
            await jest.advanceTimersByTimeAsync(60_000);
            await paying;

            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].isInTransit).toBe(true);
            expect(store.inFlightPayment).toBeUndefined();
        });

        it('does not melt the invoice again while the first melt call is out', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);

            await pay(store);

            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
            expect(store.payments).toHaveLength(1);
        });

        it('keeps the quote from reconcile while the melt call is out', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);

            await store.reconcilePendingMelts();

            expect(CashuDevKit.checkMeltQuote).not.toHaveBeenCalled();
            expect(store.payments).toHaveLength(1);
            expect(store.pendingMelts).toHaveLength(1);
        });

        it('settles the in-flight record when the melt then returns Paid', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);
            // the pay path synced and refreshed the activity at the timeout
            const syncCalls = store.syncCDKBalances.mock.calls.length;
            (activityStore.getSortedActivity as jest.Mock).mockClear();

            finishMelt({
                state: 'Paid',
                amount: 1000,
                fee_paid: 3,
                preimage: 'b'.repeat(64)
            });
            await settle();

            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].isInTransit).toBe(false);
            expect(store.payments[0].status).toBe('SUCCEEDED');
            expect(store.payments[0].payment_preimage).toBe('b'.repeat(64));
            // the melt result has the fee, unlike a quote reconcile settles
            expect(store.payments[0].getFee).toBe('3');
            expect(store.pendingMelts).toEqual([]);
            expect(store.syncCDKBalances).toHaveBeenCalledTimes(syncCalls + 1);
            expect(store.syncCDKBalances).toHaveBeenLastCalledWith(true);
            expect(activityStore.getSortedActivity).toHaveBeenCalled();
            expectReleased(store);
        });

        it.each(['Unpaid', 'Failed'])(
            'drops the in-flight record when the melt then returns %s',
            async (state) => {
                const store = timedOutStore();
                await payUntilTimeout(store);
                const syncCalls = store.syncCDKBalances.mock.calls.length;
                (activityStore.getSortedActivity as jest.Mock).mockClear();

                finishMelt({ state, amount: 1000, fee_paid: 0 });
                await settle();

                expect(store.payments).toEqual([]);
                expect(store.pendingMelts).toEqual([]);
                expect(store.syncCDKBalances).toHaveBeenCalledTimes(
                    syncCalls + 1
                );
                expect(activityStore.getSortedActivity).toHaveBeenCalled();
                expectReleased(store);
            }
        );

        // CDK also throws when it stops waiting while its saga still holds
        // the quote, so reconcile asks the mint before anything is dropped
        describe.each([
            ['throws', () => failMelt(new Error('Subscription closed'))],
            [
                'returns Pending',
                () =>
                    finishMelt({ state: 'Pending', amount: 1000, fee_paid: 0 })
            ]
        ])('when the melt then %s', (_label, endMelt) => {
            it('drops the record once the mint has released the quote', async () => {
                const store = timedOutStore();
                await payUntilTimeout(store);
                (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
                    id: 'quote-1',
                    state: 'Unpaid'
                });

                endMelt();
                await settle();

                expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledWith(
                    'https://mint.example.com',
                    'quote-1'
                );
                expect(store.payments).toEqual([]);
                expect(store.pendingMelts).toEqual([]);
                expectReleased(store);
            });

            it('keeps the record while the mint still holds the quote', async () => {
                const store = timedOutStore();
                await payUntilTimeout(store);
                (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
                    id: 'quote-1',
                    state: 'Unpaid',
                    used_by_operation: 'op-1'
                });

                endMelt();
                await settle();

                expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);
                expect(store.payments).toHaveLength(1);
                expect(store.payments[0].isInTransit).toBe(true);
                expect(store.pendingMelts).toHaveLength(1);
                expectReleased(store);
            });
        });

        // The melt returns while the pay path is recording the payment as
        // in flight: the late result must settle that record, not leave it
        it('settles the record when the melt returns while it is being recorded', async () => {
            const store = timedOutStore();
            const recordInFlight = store.recordInFlightPayment;
            store.recordInFlightPayment = (...args: any[]) => {
                finishMelt({
                    state: 'Paid',
                    amount: 1000,
                    fee_paid: 3,
                    preimage: 'b'.repeat(64)
                });
                return recordInFlight(...args);
            };

            await payUntilTimeout(store);
            await settle();

            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].status).toBe('SUCCEEDED');
            const writes = (Storage.setItem as jest.Mock).mock.calls.filter(
                ([key]) => key === 'lnd-cashu-payments'
            );
            expect(writes[writes.length - 1][1]).toEqual([
                expect.objectContaining({ status: 'SUCCEEDED' })
            ]);
            expect(store.pendingMelts).toEqual([]);
            expectReleased(store);
        });

        // The melt is still tracked in its own wallet's storage, and
        // reconcile settles it when that wallet loads again
        it('records nothing in the wallet loaded by the time the melt returns', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);
            store.walletSession++;
            store.payments = [];
            (Storage.setItem as jest.Mock).mockClear();

            finishMelt({
                state: 'Paid',
                amount: 1000,
                fee_paid: 3,
                preimage: 'b'.repeat(64)
            });
            await settle();

            expect(store.payments).toEqual([]);
            expect(Storage.setItem).not.toHaveBeenCalled();
            expectReleased(store);
        });

        // The Sending screen does not block back, so the user can switch
        // wallets before the timeout
        it('records nothing when another wallet is loaded before the timeout', async () => {
            const store = timedOutStore();
            const paying = pay(store);
            await jest.advanceTimersByTimeAsync(30_000);
            store.walletSession++;
            store.getNodeDir = () => 'walletB';
            store.payments = [];
            (Storage.setItem as jest.Mock).mockClear();
            await jest.advanceTimersByTimeAsync(30_000);
            await paying;

            finishMelt({
                state: 'Paid',
                amount: 1000,
                fee_paid: 3,
                preimage: 'b'.repeat(64)
            });
            await settle();

            const paymentWrites = (
                Storage.setItem as jest.Mock
            ).mock.calls.filter(([key]) => key.endsWith('-cashu-payments'));
            expect(paymentWrites).toEqual([]);
            expect(store.payments).toEqual([]);
            expectReleased(store);
        });

        // No record to find in the loaded payments: without the in-flight
        // payment the NWC leg would answer that the payment failed
        it('sets the in-flight payment when another wallet is loaded before the timeout', async () => {
            const store = timedOutStore();
            const paying = pay(store);
            await jest.advanceTimersByTimeAsync(30_000);
            store.walletSession++;
            store.getNodeDir = () => 'walletB';
            store.payments = [];
            await jest.advanceTimersByTimeAsync(30_000);
            await paying;

            expect(store.payments).toEqual([]);
            expect(store.inFlightPayment.isInTransit).toBe(true);
            expect(store.inFlightPayment.bolt11).toBe('lnbc10n1ptestinvoice');
            expect(store.inFlightPayment.meltResponse.quote.quote).toBe(
                'quote-1'
            );
        });

        it('does not ask the mint about the melt from another wallet', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);
            store.walletSession++;

            failMelt(new Error('Subscription closed'));
            await settle();

            expect(CashuDevKit.checkMeltQuote).not.toHaveBeenCalled();
            expectReleased(store);
        });

        it('logs a reconcile pass that fails after the melt throws', async () => {
            const store = timedOutStore();
            await payUntilTimeout(store);
            const failure = new Error('disk full');
            store.reconcilePendingMelts = jest.fn(() =>
                Promise.reject(failure)
            );

            failMelt(new Error('Subscription closed'));
            await settle();

            expect(store.reconcilePendingMelts).toHaveBeenCalledTimes(1);
            expect(console.error).toHaveBeenCalledWith(
                'CashuStore: Error reconciling pending melts:',
                failure
            );
        });

        // The quote and the payment hash are handed over before the record
        // is written. A failed write throws out of the pay path, which would
        // release them and let the invoice be paid a second time
        it('keeps the quote and the payment hash held when the in-flight record cannot be written', async () => {
            const store = timedOutStore();
            (Storage.setItem as jest.Mock).mockImplementation((key: string) =>
                key.endsWith('-cashu-payments')
                    ? Promise.reject(new Error('disk full'))
                    : Promise.resolve(true)
            );
            await payUntilTimeout(store);

            expect(store.paymentError).toBe(true);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.meltsInProgress.has('quote-1')).toBe(true);
            expect(store.paymentHashesInFlight.has('hash-1')).toBe(true);

            (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
            pay(store);
            await settle();
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);

            finishMelt({
                state: 'Paid',
                amount: 1000,
                fee_paid: 3,
                preimage: 'b'.repeat(64)
            });
            await settle();

            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].status).toBe('SUCCEEDED');
            expect(Storage.setItem).toHaveBeenCalledWith('lnd-cashu-payments', [
                expect.objectContaining({ status: 'SUCCEEDED' })
            ]);
            expect(store.pendingMelts).toEqual([]);
            expectReleased(store);
        });

        // Nothing awaits settleAbandonedMelt, so it must catch this itself.
        // The melt stays tracked, and reconcile settles it
        it('keeps the melt tracked when the late result cannot be written', async () => {
            const store = timedOutStore();
            const settleAbandoned = store.settleAbandonedMelt;
            let abandoned: Promise<void> | undefined;
            store.settleAbandonedMelt = (...args: any[]) =>
                (abandoned = settleAbandoned(...args));
            await payUntilTimeout(store);
            const failure = new Error('disk full');
            (Storage.setItem as jest.Mock).mockImplementation((key: string) =>
                key.endsWith('-cashu-payments')
                    ? Promise.reject(failure)
                    : Promise.resolve(true)
            );

            finishMelt({
                state: 'Paid',
                amount: 1000,
                fee_paid: 3,
                preimage: 'b'.repeat(64)
            });
            await expect(abandoned).resolves.toBeUndefined();

            expect(console.error).toHaveBeenCalledWith(
                'CashuStore: Error recording melt quote-1:',
                failure
            );
            expect(store.pendingMelts).toHaveLength(1);
            expectReleased(store);

            (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
            (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-1',
                state: 'Paid',
                payment_preimage: 'b'.repeat(64)
            });
            await store.reconcilePendingMelts();

            expect(Storage.setItem).toHaveBeenCalledWith('lnd-cashu-payments', [
                expect.objectContaining({ status: 'SUCCEEDED' })
            ]);
            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].getFee).toBe('3');
            expect(store.pendingMelts).toEqual([]);
        });
    });

    describe('an expired melt quote', () => {
        const payingStoreForMelt = () => {
            const store = payingStore();
            store.cdkInitialized = true;
            store.mintUrls = ['https://mint.example.com'];
            store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
            (CashuDevKit.checkMeltQuote as jest.Mock).mockReset();
            (CashuDevKit.melt as jest.Mock).mockResolvedValue({
                state: 'Paid',
                amount: 1000,
                fee_paid: 2,
                preimage: 'preimage-1',
                change: []
            });
            return store;
        };

        const futureExpiry = () => Math.floor(Date.now() / 1000) + 3600;

        const planWithExpiry = (
            expiry: number,
            payReq: any = { payment_hash: 'hash-1' }
        ) => {
            const plan = testPlan(payReq);
            plan.meltQuote = { ...(plan.meltQuote as any), expiry };
            return plan;
        };

        beforeEach(() => {
            (CashuDevKit.createMeltQuote as jest.Mock).mockReset();
        });

        it('re-quotes an expired single-mint plan and melts the new quote', async () => {
            const store = payingStoreForMelt();
            (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-fresh',
                amount: 1000,
                fee_reserve: 10,
                state: 'Unpaid',
                expiry: futureExpiry()
            });

            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: planWithExpiry(1)
            });

            expect(CashuDevKit.createMeltQuote).toHaveBeenCalledTimes(1);
            const [mintArg, invoiceArg] = (
                CashuDevKit.createMeltQuote as jest.Mock
            ).mock.calls[0];
            expect(mintArg).toBe('https://mint.example.com');
            expect(invoiceArg).toBe('lnbc10n1ptestinvoice');
            expect((CashuDevKit.melt as jest.Mock).mock.calls[0]).toContain(
                'quote-fresh'
            );
            expect(store.payments?.[0]?.meltResponse?.quote?.quote).toBe(
                'quote-fresh'
            );
            expect(store.paymentSuccess).toBe(true);
        });

        it('refuses when the re-quoted fee reserve no longer fits the balance', async () => {
            const store = payingStoreForMelt();
            (CashuDevKit.getMintBalance as jest.Mock).mockResolvedValue(1005);
            (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-fresh',
                amount: 1000,
                fee_reserve: 10,
                state: 'Unpaid',
                expiry: futureExpiry()
            });

            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: planWithExpiry(1)
            });

            expect(CashuDevKit.melt).not.toHaveBeenCalled();
            expect(store.payments ?? []).toHaveLength(0);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.notEnoughFunds'
            );
        });

        it('refuses when the re-quoted fee reserve is higher than the reviewed fee', async () => {
            const store = payingStoreForMelt();
            (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-fresh',
                amount: 1000,
                fee_reserve: 10,
                state: 'Unpaid',
                expiry: futureExpiry()
            });

            const plan = planWithExpiry(1);
            plan.feeEstimate = 2;
            plan.meltQuote = { ...(plan.meltQuote as any), fee_reserve: 2 };

            await store.payLnInvoiceFromEcash({ amount: '1000', plan });

            expect(CashuDevKit.melt).not.toHaveBeenCalled();
            expect(store.payments ?? []).toHaveLength(0);
            expect(store.paymentError).toBe(true);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.feeIncreased'
            );
        });

        it('melts an unexpired quote without requesting a new one', async () => {
            const store = payingStoreForMelt();

            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: planWithExpiry(9999999999)
            });

            expect(CashuDevKit.createMeltQuote).not.toHaveBeenCalled();
            expect((CashuDevKit.melt as jest.Mock).mock.calls[0]).toContain(
                'quote-1'
            );
            expect(store.payments?.[0]?.meltResponse?.quote?.quote).toBe(
                'quote-1'
            );
        });

        it('treats a quote within the expiry margin as stale', async () => {
            const store = payingStoreForMelt();
            (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-fresh',
                amount: 1000,
                fee_reserve: 10,
                state: 'Unpaid',
                expiry: futureExpiry()
            });

            const nowSec = Math.floor(Date.now() / 1000);
            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: planWithExpiry(nowSec + 3)
            });

            expect(CashuDevKit.createMeltQuote).toHaveBeenCalledTimes(1);
        });

        it('does not re-quote when the plan has no expiry', async () => {
            const store = payingStoreForMelt();
            const plan = testPlan({ payment_hash: 'hash-1' });
            plan.meltQuote = { ...(plan.meltQuote as any), expiry: 0 };

            await store.payLnInvoiceFromEcash({ amount: '1000', plan });

            expect(CashuDevKit.createMeltQuote).not.toHaveBeenCalled();
        });

        it('melts nothing when the re-quote fails', async () => {
            const store = payingStoreForMelt();
            (CashuDevKit.createMeltQuote as jest.Mock).mockRejectedValue(
                new Error('mint unreachable')
            );

            await store.payLnInvoiceFromEcash({
                amount: '1000',
                plan: planWithExpiry(1)
            });

            expect(CashuDevKit.melt).not.toHaveBeenCalled();
            expect(store.payments ?? []).toHaveLength(0);
            expect(store.paymentError).toBe(true);
        });

        it('a double press does not request two quotes', async () => {
            const store = payingStoreForMelt();
            (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-fresh',
                amount: 1000,
                fee_reserve: 10,
                state: 'Unpaid',
                expiry: futureExpiry()
            });

            const plan = planWithExpiry(1);
            const first = store.payLnInvoiceFromEcash({
                amount: '1000',
                plan
            });
            const second = store.payLnInvoiceFromEcash({
                amount: '1000',
                plan
            });
            await Promise.all([first, second]);

            expect(CashuDevKit.createMeltQuote).toHaveBeenCalledTimes(1);
            expect(CashuDevKit.melt).toHaveBeenCalledTimes(1);
        });

        it('releases the in-flight guard so a retry succeeds after a failed re-quote', async () => {
            const store = payingStoreForMelt();
            (CashuDevKit.createMeltQuote as jest.Mock).mockRejectedValueOnce(
                new Error('mint unreachable')
            );

            const plan = planWithExpiry(1);
            await store.payLnInvoiceFromEcash({ amount: '1000', plan });
            expect(store.paymentError).toBe(true);
            expect(CashuDevKit.melt).not.toHaveBeenCalled();

            (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
                id: 'quote-fresh',
                amount: 1000,
                fee_reserve: 10,
                state: 'Unpaid',
                expiry: futureExpiry()
            });

            await store.payLnInvoiceFromEcash({ amount: '1000', plan });
            expect(CashuDevKit.melt).toHaveBeenCalled();
            expect(store.paymentSuccess).toBe(true);
        });
    });
});

describe('CashuStore meltCDK and sweepMint melt state', () => {
    const mintUrl = 'https://mint.example.com';

    const meltingStore = () => {
        const store: any = new CashuStore(
            { implementation: 'lnd', settings: {}, lndDir: 'lnd' } as any,
            {
                createInvoice: jest.fn().mockResolvedValue({
                    paymentRequest: 'lnbc10n1psweepinvoice'
                })
            } as any,
            {} as any,
            {} as any
        );
        store.cdkInitialized = true;
        store.mintUrls = [mintUrl];
        store.ensureMintAdded = jest.fn().mockResolvedValue(undefined);
        store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
        // payment proof has its own tests above
        store.isOwnInvoicePaid = jest.fn().mockResolvedValue(true);
        store.estimateMeltInputFee = jest.fn().mockResolvedValue(0);
        return store;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            amount: 990,
            fee_reserve: 10,
            expiry: 9999999999
        });
        (CashuDevKit.getMintBalance as jest.Mock).mockResolvedValue(1000);
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    // The mint may still pay a Pending melt, so it stays tracked for
    // reconcilePendingMelts; a settled-unpaid one has nothing left to track
    it.each([
        ['Pending', 1],
        ['Unpaid', 0],
        ['Failed', 0]
    ])('meltCDK refuses a %s melt as a payment', async (state, tracked) => {
        const store = meltingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state,
            amount: 990
        });

        await expect(
            store.meltCDK(mintUrl, 'lnbc10n1pclaiminvoice')
        ).rejects.toThrow('stores.CashuStore.errorPayingInvoice');

        expect(store.pendingMelts).toHaveLength(tracked);
        if (tracked) {
            expect(store.pendingMelts[0]).toMatchObject({
                quote: 'quote-1',
                source: 'claim',
                request: 'lnbc10n1pclaiminvoice'
            });
        }
    });

    it('meltCDK returns a Paid melt and stops tracking it', async () => {
        const store = meltingStore();
        const result = { state: 'Paid', amount: 990, fee_paid: 2 };
        (CashuDevKit.melt as jest.Mock).mockResolvedValue(result);

        await expect(
            store.meltCDK(mintUrl, 'lnbc10n1pclaiminvoice')
        ).resolves.toEqual(result);

        expect(store.pendingMelts).toEqual([]);
        expect(store.syncCDKBalances).toHaveBeenCalled();
    });

    it.each([
        ['Pending', 1],
        ['Unpaid', 0],
        ['Failed', 0]
    ])(
        'sweepMint does not report a %s melt as a sweep',
        async (state, tracked) => {
            const store = meltingStore();
            (CashuDevKit.melt as jest.Mock).mockResolvedValue({
                state,
                amount: 990
            });

            await expect(store.sweepMint(mintUrl)).resolves.toBe(false);

            expect(store.error).toBe(true);
            expect(store.syncCDKBalances).toHaveBeenCalledWith(true);
            expect(store.pendingMelts).toHaveLength(tracked);
            if (tracked) {
                expect(store.pendingMelts[0]).toMatchObject({
                    quote: 'quote-1',
                    source: 'sweep',
                    request: 'lnbc10n1psweepinvoice'
                });
            }
        }
    );

    it('sweepMint reports a Paid melt as a sweep and stops tracking it', async () => {
        const store = meltingStore();
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Paid',
            amount: 990,
            fee_paid: 2
        });

        await expect(store.sweepMint(mintUrl)).resolves.toBe(true);

        expect(store.pendingMelts).toEqual([]);
        expect(store.syncCDKBalances).toHaveBeenCalledWith(true);
    });
});

describe('CashuStore self-custody claim', () => {
    const mintUrl = 'https://mint.example.com';

    const claimingStore = () => {
        const store: any = new CashuStore(
            { implementation: 'lnd', settings: {}, lndDir: 'lnd' } as any,
            {
                createInvoice: jest.fn().mockResolvedValue({
                    paymentRequest: 'lnbc10n1ptestinvoice'
                })
            } as any,
            {} as any,
            {} as any
        );
        store.cdkInitialized = true;
        store.mintUrls = [mintUrl];
        store.receiveTokenCDK = jest.fn().mockResolvedValue(1000);
        store.createMeltQuoteCDK = jest.fn().mockResolvedValue({
            id: 'quote-1',
            amount: 1000,
            fee_reserve: 0,
            expiry: 9999999999
        });
        store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
        // payment proof has its own tests above
        store.isOwnInvoicePaid = jest.fn().mockResolvedValue(true);
        store.estimateMeltInputFee = jest.fn().mockResolvedValue(0);
        return store;
    };

    const token = { mint: mintUrl, getAmount: 1000, proofs: [] } as any;

    beforeEach(() => {
        jest.clearAllMocks();
        (CashuDevKit.isValidToken as jest.Mock).mockResolvedValue(true);
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    // The token is received before the sweep runs, so a melt that does not
    // pay leaves the ecash claimed and unclaimable again: reporting a failed
    // claim would send the user looking for a token they already hold
    it('reports a claim whose sweep did not complete as a warning', async () => {
        const store = claimingStore();
        store.meltCDK = jest
            .fn()
            .mockRejectedValue(
                new Error('stores.CashuStore.errorPayingInvoice')
            );

        const result = await store.claimToken('cashuAtoken', token, true);

        expect(store.receiveTokenCDK).toHaveBeenCalled();
        // the melt may have reserved proofs, so the balance is refreshed
        expect(store.syncCDKBalances).toHaveBeenCalledWith(true);
        expect(result.success).toBe(true);
        expect(result.errorMessage).toBe('');
        expect(result.warningMessage).toBe(
            'stores.CashuStore.claimedButNotSwept'
        );
    });

    it('reports a completed self-custody claim as a plain success', async () => {
        const store = claimingStore();
        store.meltCDK = jest.fn().mockResolvedValue({ state: 'Paid' });

        const result = await store.claimToken('cashuAtoken', token, true);

        expect(result.success).toBe(true);
        expect(result.warningMessage).toBeUndefined();
    });
});

// The sweeps run in the background (after a claim, a paid ecash invoice or
// on wallet load) while a screen can be waiting on InvoicesStore: Receive,
// Swaps, Refund or the WIF sweeper read onChainAddress and payment_request
// once their createUnifiedInvoice resolves.
describe('CashuStore sweeps and the invoice a screen is waiting for', () => {
    const mintUrl = 'https://mint.example.com';
    const token = { mint: mintUrl, getAmount: 1000, proofs: [] } as any;

    const deferred = () => {
        let resolve: (value: any) => void = () => {};
        const promise = new Promise((res) => (resolve = res));
        return { promise, resolve };
    };

    const setup = () => {
        const invoicesStore = new InvoicesStore(
            { settings: {} } as any,
            { resetFee: jest.fn(), clearFee: jest.fn() } as any,
            {} as any,
            {} as any
        );
        const store: any = new CashuStore(
            { implementation: 'lnd', settings: {}, lndDir: 'lnd' } as any,
            invoicesStore,
            {} as any,
            {} as any
        );
        store.cdkInitialized = true;
        store.mintUrls = [mintUrl];
        store.ensureMintAdded = jest.fn().mockResolvedValue(undefined);
        store.receiveTokenCDK = jest.fn().mockResolvedValue(undefined);
        store.createMeltQuoteCDK = jest.fn().mockResolvedValue({
            id: 'quote-1',
            amount: 1000,
            fee_reserve: 0,
            expiry: 9999999999
        });
        store.meltCDK = jest.fn().mockResolvedValue({ state: 'Paid' });
        store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
        store.isOwnInvoicePaid = jest.fn().mockResolvedValue(true);
        return { store, invoicesStore };
    };

    const sweeps: Array<[string, (store: any) => Promise<any>]> = [
        ['a self-custody claim', (store) => store.claimToken('t', token, true)],
        ['an auto-sweep', (store) => store.sweepMint(mintUrl)]
    ];

    beforeEach(() => {
        jest.clearAllMocks();
        (BackendUtils.createInvoice as jest.Mock).mockReset();
        (BackendUtils.getNewAddress as jest.Mock).mockReset();
        (CashuDevKit.isValidToken as jest.Mock).mockResolvedValue(true);
        (CashuDevKit.getMintBalance as jest.Mock).mockResolvedValue(1000);
        (CashuDevKit.createMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            amount: 1000,
            fee_reserve: 0,
            expiry: 9999999999
        });
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'Paid',
            amount: 1000
        });
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        (BackendUtils.supportsOnchainReceiving as jest.Mock).mockReturnValue(
            false
        );
        jest.restoreAllMocks();
    });

    it.each(sweeps)(
        'does not take over the invoice a screen awaits during %s',
        async (_, sweep) => {
            const { store, invoicesStore } = setup();
            (
                BackendUtils.supportsOnchainReceiving as jest.Mock
            ).mockReturnValue(true);
            const shown = deferred();
            (BackendUtils.createInvoice as jest.Mock)
                .mockReturnValueOnce(shown.promise)
                .mockResolvedValue({
                    payment_request: 'lnbc-sweep',
                    r_hash: 'ss'
                });
            (BackendUtils.getNewAddress as jest.Mock).mockResolvedValue({
                address: 'bc1-screen'
            });

            // e.g. Swaps asking for a refund address
            const screen = invoicesStore.createUnifiedInvoice({
                memo: '',
                value: '0',
                expirySeconds: '3600'
            });
            await sweep(store);
            expect(invoicesStore.payment_request).toBeNull();
            shown.resolve({ payment_request: 'lnbc-screen', r_hash: 'aa' });
            await screen;

            expect(invoicesStore.onChainAddress).toBe('bc1-screen');
            expect(invoicesStore.payment_request).toBe('lnbc-screen');
            expect(invoicesStore.creatingInvoice).toBe(false);
        }
    );

    it('reports the backend error of a self-custody claim', async () => {
        const { store, invoicesStore } = setup();
        (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
            error: true,
            message: 'node offline'
        });

        const result = await store.claimToken('t', token, true);

        expect(result).toEqual({
            success: false,
            errorMessage: 'node offline'
        });
        expect(store.loading).toBe(false);
        // nothing for the Receive screen to show
        expect(invoicesStore.error_msg).toBeFalsy();
    });

    it('reports the backend error of an auto-sweep', async () => {
        const { store, invoicesStore } = setup();
        (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
            error: true,
            message: 'node offline'
        });

        await expect(store.sweepMint(mintUrl)).resolves.toBe(false);

        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(
            `stores.CashuStore.sweepError (${mintUrl}): node offline`
        );
        expect(store.loading).toBe(false);
        expect(invoicesStore.error_msg).toBeFalsy();
    });
});

describe('CashuStore reconcilePendingMelts', () => {
    const mintUrl = 'https://mint.example.com';

    const reconcilingStore = (pendingMelt: any, payments: any[] = []) => {
        const store: any = new CashuStore(
            { implementation: 'lnd', settings: {}, lndDir: 'lnd' } as any,
            {} as any,
            {} as any,
            {} as any
        );
        store.cdkInitialized = true;
        store.mintUrls = [mintUrl];
        store.pendingMelts = [pendingMelt];
        store.payments = payments;
        store.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
        return store;
    };

    const pendingMelt = (source = 'payment') => ({
        quote: 'quote-1',
        mintUrl,
        source,
        amount: 1000,
        feeReserve: 10,
        request: 'lnbc10n1ptestinvoice',
        expiry: 9999999999,
        createdAt: 1_700_000_000_000
    });

    const inFlightPayment = (quote = 'quote-1') =>
        new CashuPayment({
            bolt11: 'lnbc10n1ptestinvoice',
            meltResponse: { quote: { quote, amount: 1000 } },
            amount: 1000,
            fee: 0,
            status: 'IN_FLIGHT',
            payment_preimage: '',
            mintUrl
        });

    beforeEach(() => {
        jest.clearAllMocks();
        (Storage.setItem as jest.Mock).mockReset().mockResolvedValue(true);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('records the payment a melt turned out to be once the mint pays it', async () => {
        const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Paid',
            payment_preimage: 'b'.repeat(64)
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(false);
        expect(store.payments[0].payment_preimage).toBe('b'.repeat(64));
        // the quote does not say what the mint spent, so no fee is shown
        // rather than a free payment
        expect(store.payments[0].fee_unknown).toBe(true);
        expect(store.payments[0].getFee).toBe('');
        expect(store.pendingMelts).toEqual([]);
        expect(store.syncCDKBalances).toHaveBeenCalled();
    });

    // A kill after the pay path stored the payment but before it untracked
    // the melt leaves both behind
    it('settles a stored payment in place rather than adding a second', async () => {
        const stored = new CashuPayment({
            bolt11: 'lnbc10n1ptestinvoice',
            meltResponse: {
                quote: {
                    quote: 'quote-1',
                    amount: 1000,
                    fee_reserve: 10,
                    state: 'Unpaid',
                    expiry: 9999999999
                }
            },
            amount: 1000,
            fee: 2,
            payment_preimage: 'b'.repeat(64),
            mintUrl
        });
        const store = reconcilingStore(pendingMelt(), [stored]);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Paid',
            payment_preimage: 'b'.repeat(64)
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].getFee).toBe('2');
        expect(store.payments[0].fee_unknown).toBe(false);
        expect(store.payments[0].payment_preimage).toBe('b'.repeat(64));
        expect(store.pendingMelts).toEqual([]);
    });

    // The pay path may never have recorded anything: a melt whose execution
    // threw is tracked with no payment entry to update
    it('creates the payment when the melt was never recorded', async () => {
        const store = reconcilingStore(pendingMelt());
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Paid',
            payment_preimage: 'b'.repeat(64)
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].getAmount).toBe(1000);
        expect(store.payments[0].payment_preimage).toBe('b'.repeat(64));
        // dated when the melt started, not 1970
        expect(store.payments[0].getTimestamp).toBe(1_700_000_000);
        expect(store.payments[0].getFee).toBe('');
        expect(store.pendingMelts).toEqual([]);
    });

    it('drops the in-flight payment when the mint settles the melt unpaid', async () => {
        const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid'
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toEqual([]);
    });

    // CDK returns Pending when the mint says so for a quote no saga holds,
    // and its local Unpaid copy while a saga still holds the quote
    it.each([
        ['Pending', { state: 'Pending' }],
        [
            'Unpaid held by a saga',
            { state: 'Unpaid', used_by_operation: 'op-1' }
        ]
    ])('leaves a still-pending melt alone (%s)', async (_, quote) => {
        const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            ...quote
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(true);
        expect(store.pendingMelts).toHaveLength(1);
        expect(store.syncCDKBalances).not.toHaveBeenCalled();
    });

    // A kill mid-melt leaves the melt tracked with no payment entry
    it('records an in-flight payment for a pending melt that has none', async () => {
        const store = reconcilingStore(pendingMelt());
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid',
            used_by_operation: 'op-1'
        });

        await store.reconcilePendingMelts();
        await store.reconcilePendingMelts();

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(true);
        expect(store.payments[0].bolt11).toBe('lnbc10n1ptestinvoice');
        expect(store.payments[0].getAmount).toBe(1000);
        expect(store.payments[0].getTimestamp).toBe(1_700_000_000);
        expect(store.payments[0].getFee).toBe('');
        expect(store.pendingMelts).toHaveLength(1);
    });

    it('records no ecash payment for a pending sweep', async () => {
        const store = reconcilingStore(pendingMelt('sweep'));
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid',
            used_by_operation: 'op-1'
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toHaveLength(1);
    });

    // The melt call is still waiting on the mint and settles the melt itself
    it('skips a melt whose melt call has not returned', async () => {
        const store = reconcilingStore(pendingMelt());
        store.meltsInProgress.add('quote-1');

        await store.reconcilePendingMelts();

        expect(CashuDevKit.checkMeltQuote).not.toHaveBeenCalled();
        expect(store.pendingMelts).toHaveLength(1);
    });

    // The quotes to check are copied up front; one whose caller settled it
    // while an earlier quote was being checked is no longer tracked
    it('skips a melt untracked while an earlier one was being checked', async () => {
        const store = reconcilingStore(pendingMelt());
        store.pendingMelts = [
            pendingMelt(),
            { ...pendingMelt(), quote: 'quote-2' }
        ];
        (CashuDevKit.checkMeltQuote as jest.Mock).mockImplementation(
            async () => {
                store.pendingMelts = store.pendingMelts.filter(
                    (melt: any) => melt.quote !== 'quote-2'
                );
                return { id: 'quote-1', state: 'Pending' };
            }
        );

        await store.reconcilePendingMelts();

        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledWith(
            mintUrl,
            'quote-1'
        );
    });

    // A mint being unreachable says nothing about the payment
    it('keeps tracking when the mint cannot be reached', async () => {
        const store = reconcilingStore(pendingMelt());
        (CashuDevKit.checkMeltQuote as jest.Mock).mockRejectedValue(
            new Error('mint unreachable')
        );

        await store.reconcilePendingMelts();

        expect(store.pendingMelts).toHaveLength(1);
    });

    // Past its expiry the quote can no longer settle, so an unanswerable one
    // is not retried forever
    it('stops tracking an expired melt the mint will not answer for', async () => {
        const store = reconcilingStore({ ...pendingMelt(), expiry: 1 }, [
            inFlightPayment()
        ]);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockRejectedValue(
            new Error('unknown quote')
        );

        await store.reconcilePendingMelts();

        expect(store.pendingMelts).toEqual([]);
        // the in-flight entry goes with it rather than staying in flight
        // with nothing left to settle it
        expect(store.payments).toEqual([]);
    });

    // Sweeps and self-custody claims pay an invoice from the user's own node,
    // which records the incoming payment itself
    it('records no ecash payment for a settled sweep', async () => {
        const store = reconcilingStore(pendingMelt('sweep'));
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Paid',
            payment_preimage: 'b'.repeat(64)
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toEqual([]);
        expect(store.syncCDKBalances).toHaveBeenCalled();
    });

    it('skips melts from mints the user has since removed', async () => {
        const store = reconcilingStore(pendingMelt());
        store.mintUrls = ['https://other.example.com'];

        await store.reconcilePendingMelts();

        expect(CashuDevKit.checkMeltQuote).not.toHaveBeenCalled();
        expect(store.pendingMelts).toHaveLength(1);
    });

    const deferred = <T>() => {
        let resolve!: (value: T) => void;
        let reject!: (reason: any) => void;
        const promise = new Promise<T>((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    const flush = () => new Promise((resolve) => setImmediate(resolve));

    // Device test of #5640: opening Wallet and Activity while a melt was in
    // flight started three reconciles. One got Paid and recorded the
    // payment; the other two got CDK's "Concurrent update detected", saw the
    // quote past its expiry and dropped the record the first had just
    // settled.
    it('keeps the settled payment when three reconciles race on an expired quote', async () => {
        const store = reconcilingStore({ ...pendingMelt(), expiry: 1 }, [
            inFlightPayment()
        ]);
        const paid = deferred<any>();
        const raced = [deferred<any>(), deferred<any>()];
        // with one pass the raced checks are never asked for
        raced.forEach((run) => run.promise.catch(() => {}));
        const checks = [paid, ...raced];
        let call = 0;
        (CashuDevKit.checkMeltQuote as jest.Mock).mockImplementation(
            () => checks[call++].promise
        );

        const runs = [
            store.reconcilePendingMelts(),
            store.reconcilePendingMelts(),
            store.reconcilePendingMelts()
        ];
        await flush();
        paid.resolve({
            id: 'quote-1',
            state: 'Paid',
            payment_preimage: 'b'.repeat(64)
        });
        await flush();
        raced.forEach((run) =>
            run.reject({
                type: 'Generic',
                message: 'Concurrent update detected'
            })
        );
        await Promise.all(runs);

        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].status).toBe('SUCCEEDED');
        expect(store.payments[0].payment_preimage).toBe('b'.repeat(64));
        expect(store.pendingMelts).toEqual([]);
        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);
    });

    it('joins a reconcile already running instead of checking the quote again', async () => {
        const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
        const check = deferred<any>();
        (CashuDevKit.checkMeltQuote as jest.Mock).mockImplementation(
            () => check.promise
        );

        const first = store.reconcilePendingMelts();
        const second = store.reconcilePendingMelts();
        await flush();
        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);

        check.resolve({ id: 'quote-1', state: 'Pending' });
        await Promise.all([first, second]);
        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(1);

        // once it has finished, the next call checks again
        await store.reconcilePendingMelts();
        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(2);
    });

    it('starts a new reconcile after one that threw', async () => {
        const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
        store.syncCDKBalances = jest
            .fn()
            .mockRejectedValueOnce(new Error('sync failed'))
            .mockResolvedValue(undefined);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Paid',
            payment_preimage: 'b'.repeat(64)
        });

        await expect(store.reconcilePendingMelts()).rejects.toThrow(
            'sync failed'
        );
        store.pendingMelts = [pendingMelt()];
        await store.reconcilePendingMelts();

        expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(2);
    });

    // CDK reports this when two operations update the same quote at once.
    // It says nothing about the payment, even past the quote's expiry.
    it('keeps tracking an expired melt when CDK reports a concurrent update', async () => {
        const store = reconcilingStore({ ...pendingMelt(), expiry: 1 }, [
            inFlightPayment()
        ]);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockRejectedValue({
            type: 'Generic',
            message: 'Concurrent update detected'
        });

        await store.reconcilePendingMelts();

        expect(store.pendingMelts).toHaveLength(1);
        expect(store.payments).toHaveLength(1);
        expect(store.payments[0].isInTransit).toBe(true);
    });

    it('still drops an expired melt the mint settled unpaid', async () => {
        const store = reconcilingStore({ ...pendingMelt(), expiry: 1 }, [
            inFlightPayment()
        ]);
        (CashuDevKit.checkMeltQuote as jest.Mock).mockResolvedValue({
            id: 'quote-1',
            state: 'Unpaid'
        });

        await store.reconcilePendingMelts();

        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toEqual([]);
    });

    // The pay path settles its own melt and untracks it while the check is
    // still waiting on the mint
    it('leaves a melt alone once its caller untracked it during the check', async () => {
        const store = reconcilingStore(pendingMelt());
        (CashuDevKit.checkMeltQuote as jest.Mock).mockImplementation(
            async () => {
                store.pendingMelts = [];
                return { id: 'quote-1', state: 'Pending' };
            }
        );

        await store.reconcilePendingMelts();

        // no in-flight entry for a melt nothing tracks any more
        expect(store.payments).toHaveLength(0);
        expect(store.syncCDKBalances).not.toHaveBeenCalled();
    });

    // A pass for the previous wallet can still be waiting on its mint when
    // the user switches wallets
    describe('after a wallet switch', () => {
        const nextMelt = () => ({ ...pendingMelt(), quote: 'quote-2' });

        const switchWallet = (store: any) => {
            store.reset();
            store.cdkInitialized = true;
            store.mintUrls = [mintUrl];
            store.pendingMelts = [nextMelt()];
            store.payments = [inFlightPayment('quote-2')];
        };

        // clearAllMocks keeps queued mockReturnValueOnce answers, which a
        // failed test here would leave for the next
        beforeEach(() => (CashuDevKit.checkMeltQuote as jest.Mock).mockReset());

        it("starts a new pass for the next wallet's melts", async () => {
            const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
            const previous = deferred<any>();
            (CashuDevKit.checkMeltQuote as jest.Mock)
                .mockReturnValueOnce(previous.promise)
                .mockResolvedValueOnce({ id: 'quote-2', state: 'Pending' });

            const first = store.reconcilePendingMelts();
            await flush();
            switchWallet(store);
            const second = store.reconcilePendingMelts();

            expect(second).not.toBe(first);
            await second;
            expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(2);
            expect(CashuDevKit.checkMeltQuote).toHaveBeenLastCalledWith(
                mintUrl,
                'quote-2'
            );

            previous.resolve({ id: 'quote-1', state: 'Pending' });
            await first;
        });

        it("records nothing from the previous wallet's late answer", async () => {
            const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
            const previous = deferred<any>();
            (CashuDevKit.checkMeltQuote as jest.Mock)
                .mockReturnValueOnce(previous.promise)
                .mockResolvedValueOnce({ id: 'quote-2', state: 'Pending' });

            const first = store.reconcilePendingMelts();
            await flush();
            switchWallet(store);
            const second = store.reconcilePendingMelts();
            await flush();
            (Storage.setItem as jest.Mock).mockClear();

            previous.resolve({
                id: 'quote-1',
                state: 'Paid',
                payment_preimage: 'b'.repeat(64)
            });
            await Promise.all([first, second]);

            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].meltResponse.quote.quote).toBe('quote-2');
            expect(store.payments[0].isInTransit).toBe(true);
            expect(store.pendingMelts).toEqual([nextMelt()]);
            expect(Storage.setItem).not.toHaveBeenCalled();
            expect(store.syncCDKBalances).not.toHaveBeenCalled();
        });

        // The previous pass settling must not clear the slot the next
        // wallet's pass now holds
        it("keeps the next wallet's pass when the previous one settles", async () => {
            const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
            const previous = deferred<any>();
            const next = deferred<any>();
            (CashuDevKit.checkMeltQuote as jest.Mock)
                .mockReturnValueOnce(previous.promise)
                .mockReturnValueOnce(next.promise);

            const first = store.reconcilePendingMelts();
            await flush();
            switchWallet(store);
            const second = store.reconcilePendingMelts();
            await flush();
            previous.resolve({ id: 'quote-1', state: 'Pending' });
            await first;

            expect(store.reconcilePendingMelts()).toBe(second);
            expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(2);

            next.resolve({ id: 'quote-2', state: 'Pending' });
            await second;
        });
    });

    // A mint that accepts the connection and never answers must not hold
    // the shared pass, and with it every later reconcile, until restart
    describe('a mint that never answers the check', () => {
        beforeEach(() => jest.useFakeTimers());
        afterEach(() => jest.useRealTimers());

        // A timeout says nothing about the payment, so even an expired
        // quote is kept for the next sweep
        it.each([
            ['unexpired', 9999999999],
            ['expired', 1]
        ])(
            'ends the pass after the timeout and leaves the melt tracked (%s)',
            async (_, expiry) => {
                const store = reconcilingStore({ ...pendingMelt(), expiry }, [
                    inFlightPayment()
                ]);
                (CashuDevKit.checkMeltQuote as jest.Mock).mockReturnValue(
                    new Promise(() => {})
                );

                let settled = false;
                store.reconcilePendingMelts().then(() => (settled = true));
                await jest.advanceTimersByTimeAsync(10_000);

                expect(settled).toBe(true);
                expect(store.pendingMelts).toHaveLength(1);
                expect(store.payments).toHaveLength(1);
                expect(store.payments[0].isInTransit).toBe(true);
            }
        );

        it('starts a fresh pass on the next call, which reconciles the melt', async () => {
            const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
            (CashuDevKit.checkMeltQuote as jest.Mock)
                .mockReturnValueOnce(new Promise(() => {}))
                .mockResolvedValueOnce({
                    id: 'quote-1',
                    state: 'Paid',
                    payment_preimage: 'b'.repeat(64)
                });

            store.reconcilePendingMelts();
            await jest.advanceTimersByTimeAsync(10_000);
            let settled = false;
            store.reconcilePendingMelts().then(() => (settled = true));
            await jest.advanceTimersByTimeAsync(0);

            expect(settled).toBe(true);
            expect(CashuDevKit.checkMeltQuote).toHaveBeenCalledTimes(2);
            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].status).toBe('SUCCEEDED');
            expect(store.pendingMelts).toEqual([]);
        });

        it('ignores the answer of a check that timed out', async () => {
            const store = reconcilingStore(pendingMelt(), [inFlightPayment()]);
            const late = deferred<any>();
            (CashuDevKit.checkMeltQuote as jest.Mock).mockReturnValue(
                late.promise
            );

            store.reconcilePendingMelts();
            await jest.advanceTimersByTimeAsync(10_000);
            (Storage.setItem as jest.Mock).mockClear();
            late.resolve({
                id: 'quote-1',
                state: 'Paid',
                payment_preimage: 'b'.repeat(64)
            });
            await jest.advanceTimersByTimeAsync(0);

            expect(store.payments).toHaveLength(1);
            expect(store.payments[0].isInTransit).toBe(true);
            expect(store.pendingMelts).toHaveLength(1);
            expect(Storage.setItem).not.toHaveBeenCalled();
            expect(store.syncCDKBalances).not.toHaveBeenCalled();
        });
    });

    // Reconcile and the pay path both check through checkMeltQuoteInTime.
    // A timer left running after the mint answers fires 10 s later for
    // nothing.
    describe('a check the mint answers in time', () => {
        beforeEach(() => jest.useFakeTimers());
        afterEach(() => jest.useRealTimers());

        it.each([
            [
                'answers',
                () =>
                    Promise.resolve({
                        id: 'quote-1',
                        state: 'Paid',
                        payment_preimage: 'b'.repeat(64)
                    })
            ],
            ['fails', () => Promise.reject(new Error('Mint unreachable'))]
        ])('clears its timer when the mint %s', async (_, answer) => {
            const store = reconcilingStore(pendingMelt());
            (CashuDevKit.checkMeltQuote as jest.Mock).mockImplementation(
                answer
            );

            await store
                .checkMeltQuoteInTime(mintUrl, 'quote-1')
                .catch(() => {});

            expect(jest.getTimerCount()).toBe(0);
        });

        // pins the lower bound of MELT_QUOTE_CHECK_TIMEOUT_MS: a slow mint
        // that answers 1 ms before the 10 s timeout is still read
        it("resolves with the mint's answer when it comes after 9999 ms", async () => {
            const store = reconcilingStore(pendingMelt());
            const answer = {
                id: 'quote-1',
                state: 'Paid',
                payment_preimage: 'b'.repeat(64)
            };
            (CashuDevKit.checkMeltQuote as jest.Mock).mockImplementation(
                () =>
                    new Promise((resolve) =>
                        setTimeout(() => resolve(answer), 9999)
                    )
            );

            const check = store.checkMeltQuoteInTime(mintUrl, 'quote-1');
            const outcome = check.then(
                (quote: any) => ({ quote }),
                (error: any) => ({ error })
            );
            await jest.advanceTimersByTimeAsync(9999);

            expect(await outcome).toEqual({ quote: answer });
            expect(jest.getTimerCount()).toBe(0);
        });
    });

    describe('dropInFlightPayment', () => {
        const settledPayment = (status?: string) =>
            new CashuPayment({
                bolt11: 'lnbc10n1ptestinvoice',
                meltResponse: { quote: { quote: 'quote-1', amount: 1000 } },
                amount: 1000,
                fee: 2,
                ...(status ? { status } : {}),
                payment_preimage: 'b'.repeat(64),
                mintUrl
            });

        // The pay path stores a paid melt without a status
        it.each([['SUCCEEDED'], [undefined]])(
            'leaves a settled payment in place (status %s)',
            async (status) => {
                const payment = settledPayment(status);
                const store = reconcilingStore(pendingMelt(), [payment]);

                expect(await store.dropInFlightPayment('quote-1')).toBe(false);

                expect(store.payments).toHaveLength(1);
                expect(store.payments[0]).toBe(payment);
                expect(Storage.setItem).not.toHaveBeenCalled();
            }
        );

        it('drops only the in-flight record for the quote', async () => {
            const settled = settledPayment('SUCCEEDED');
            const store = reconcilingStore(pendingMelt(), [
                settled,
                inFlightPayment()
            ]);

            expect(await store.dropInFlightPayment('quote-1')).toBe(true);

            expect(store.payments).toHaveLength(1);
            expect(store.payments[0]).toBe(settled);
        });
    });
});

describe('CashuStore cdkPayments', () => {
    const mintUrl = 'https://mint.example.com';

    const pendingCdkMelt = (overrides: any = {}) => ({
        id: 'a'.repeat(64),
        direction: 'outgoing',
        amount: 21000,
        fee: 0,
        mint_url: mintUrl,
        timestamp: 1756200000,
        quote_id: 'q1',
        payment_request: 'lnbc210u1invoice',
        state: 'Pending',
        ...overrides
    });

    const loadedStore = async (transactions: any[]) => {
        const store: any = new CashuStore(
            { implementation: 'lnd', settings: {}, lndDir: 'lnd' } as any,
            {} as any,
            {} as any,
            {} as any
        );
        store.cdkInitialized = true;
        (CashuDevKit as any).listTransactions = jest
            .fn()
            .mockResolvedValue(transactions);
        await store.loadTransactions();
        return store;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
        delete (CashuDevKit as any).listTransactions;
        (nodeInfoStore as any).nodeInfo = {};
    });

    // BOLT11 spec reference invoice and the payee its signature recovers to
    const invoice =
        'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr';
    const invoicePayee =
        '03e7156ae33b0a208d0744199163177e909e80176e55d97a2f221ede0f934dd9ad';
    const otherNode = '02' + '11'.repeat(32);

    it('leaves out a sweep, a melt that paid an invoice from the own node', async () => {
        (nodeInfoStore as any).nodeInfo = { nodeId: invoicePayee };
        const store = await loadedStore([
            pendingCdkMelt({
                state: 'Completed',
                quote_id: 'sweep-quote',
                payment_request: invoice
            })
        ]);

        expect(store.cdkTransactions).toHaveLength(1);
        expect(store.cdkPayments).toEqual([]);
    });

    it('keeps a CDK melt that paid another node', async () => {
        (nodeInfoStore as any).nodeInfo = { nodeId: otherNode };
        const store = await loadedStore([
            pendingCdkMelt({ state: 'Completed', payment_request: invoice })
        ]);

        expect(store.cdkPayments.map((p: any) => p.cdkQuoteId)).toEqual(['q1']);
        expect(store.cdkPayments[0].isInTransit).toBe(false);
    });

    it('keeps the in-flight multi-mint part with no local record, and drops the parts recorded by quote id', async () => {
        (nodeInfoStore as any).nodeInfo = { nodeId: otherNode };
        const store = await loadedStore([
            pendingCdkMelt({
                state: 'Completed',
                quote_id: 'part-a',
                mint_url: 'https://mint-a.example.com',
                amount: 1439,
                payment_request: invoice
            }),
            pendingCdkMelt({
                quote_id: 'part-b',
                mint_url: 'https://mint-b.example.com',
                amount: 1561,
                payment_request: invoice
            })
        ]);
        store.payments = [
            new CashuPayment({
                meltResponse: { quote: { quote: 'part-a', amount: 1439 } },
                amount: 1439,
                payment_preimage: '',
                mintUrl: 'https://mint-a.example.com'
            })
        ];

        expect(store.cdkPayments.map((p: any) => p.cdkQuoteId)).toEqual([
            'part-b'
        ]);
        expect(store.cdkPayments[0].isInTransit).toBe(true);

        // reconcile records the in-flight part locally under its quote id
        store.payments = [
            ...store.payments,
            new CashuPayment({
                meltResponse: { quote: { quote: 'part-b', amount: 1561 } },
                amount: 1561,
                status: 'IN_FLIGHT',
                payment_preimage: '',
                mintUrl: 'https://mint-b.example.com'
            })
        ];

        expect(store.cdkPayments).toEqual([]);
    });

    it('drops a CDK melt once a local payment with its quote id is recorded, without a reload', async () => {
        const store = await loadedStore([pendingCdkMelt()]);

        expect(store.cdkPayments).toHaveLength(1);
        expect(store.cdkPayments[0].cdkQuoteId).toBe('q1');
        expect(store.cdkPayments[0].isInTransit).toBe(true);

        store.payments = [
            new CashuPayment({
                meltResponse: { quote: { quote: 'q1', amount: 21000 } },
                amount: 21000,
                status: 'IN_FLIGHT',
                payment_preimage: '',
                mintUrl
            })
        ];

        expect(store.cdkPayments).toHaveLength(0);
        expect(CashuDevKit.listTransactions).toHaveBeenCalledTimes(1);
    });

    it('drops a CDK melt once a local payment with its preimage and amount is recorded, without a reload', async () => {
        const store = await loadedStore([
            pendingCdkMelt({ state: 'Completed', payment_proof: 'deadbeef' })
        ]);

        expect(store.cdkPayments).toHaveLength(1);

        // a different quote id, as an MPP part is recorded locally
        store.payments = [
            new CashuPayment({
                meltResponse: { quote: { quote: 'planner-quote' } },
                amount: 21000,
                payment_preimage: 'deadbeef',
                mintUrl
            })
        ];

        expect(store.cdkPayments).toHaveLength(0);
        expect(CashuDevKit.listTransactions).toHaveBeenCalledTimes(1);
    });

    it('keeps a CDK melt that no local payment matches', async () => {
        const store = await loadedStore([pendingCdkMelt()]);

        store.payments = [
            new CashuPayment({
                meltResponse: { quote: { quote: 'q2' } },
                amount: 21000,
                payment_preimage: '',
                mintUrl
            })
        ];

        expect(store.cdkPayments).toHaveLength(1);
    });

    it('leaves incoming CDK transactions out', async () => {
        const store = await loadedStore([
            pendingCdkMelt({ direction: 'incoming' }),
            pendingCdkMelt({ quote_id: 'q3' })
        ]);

        expect(store.cdkTransactions.map((tx: any) => tx.quote_id)).toEqual([
            'q3'
        ]);
        expect(store.cdkPayments.map((p: any) => p.cdkQuoteId)).toEqual(['q3']);
    });

    it('clears the CDK melts on reset', async () => {
        const store = await loadedStore([pendingCdkMelt()]);
        expect(store.cdkPayments).toHaveLength(1);

        store.reset();

        expect(store.cdkTransactions).toEqual([]);
        expect(store.cdkPayments).toEqual([]);
    });
});

describe('CashuStore deleteCashuData', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        Platform.OS = 'android';
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('removes the pending melts with the rest of the cashu data', async () => {
        const store = newStore();
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(null);
        store.mintUrls = ['https://mint.example'];
        store.pendingMelts = [
            {
                quote: 'q1',
                mintUrl: 'https://mint.example',
                source: 'payment',
                amount: 21,
                feeReserve: 2,
                createdAt: 1700000000000
            }
        ];

        await store.deleteCashuData();

        expect(Storage.removeItem).toHaveBeenCalledWith(
            'lnd-cashu-pending-melts'
        );
        expect(store.pendingMelts).toEqual([]);
    });
});

describe('CashuStore connectivity monitoring', () => {
    beforeEach(() => jest.clearAllMocks());

    it('registers the reconnect callback once across repeated starts and resets', () => {
        const store = newStore();

        store.startConnectivityMonitoring();
        store.startConnectivityMonitoring();
        store.reset();
        store.startConnectivityMonitoring();

        expect(connectivityStore.onReconnect).toHaveBeenCalledTimes(1);
        expect(connectivityStore.start).toHaveBeenCalledTimes(3);
        expect(connectivityStore.stop).toHaveBeenCalledTimes(1);
    });

    it('sweeps and checks pending items once per reconnect', () => {
        jest.useFakeTimers();
        const store = newStore();
        const sweep = jest
            .spyOn(store, 'sweepOfflinePendingTokens')
            .mockResolvedValue(undefined as any);
        const check = jest
            .spyOn(store, 'checkPendingItems')
            .mockResolvedValue(undefined as any);

        store.startConnectivityMonitoring();
        store.startConnectivityMonitoring();
        // Fire every registered callback, as ConnectivityStore does
        (connectivityStore.onReconnect as jest.Mock).mock.calls.forEach(
            ([onReconnect]) => onReconnect()
        );
        jest.advanceTimersByTime(3000);

        expect(sweep).toHaveBeenCalledTimes(1);
        expect(check).toHaveBeenCalledTimes(1);
        jest.useRealTimers();
        jest.restoreAllMocks();
    });
});

// An lnurl-withdraw callback the wallet must not fetch is refused before a
// mint quote is requested, so no invoice is created that the service would
// never pay.
describe('CashuStore.createInvoice lnurl-withdraw callback', () => {
    afterEach(() => jest.restoreAllMocks());

    const withdrawTo = async (callback: string) => {
        const store = newStore();
        jest.spyOn(store, 'isProperlyConfigured').mockReturnValue(true);
        const createMintQuote = jest
            .spyOn(store, 'createMintQuoteCDK')
            .mockRejectedValue(new Error('mint offline'));
        const result = await store.createInvoice({
            memo: 'x',
            value: '1000',
            lnurl: { callback, k1: 'K1', domain: 'service.example' } as any
        });
        return { store, result, createMintQuote };
    };

    it.each([
        'https://192.168.1.1/cb',
        'http://cleartext.example/cb',
        'https://１２７.０.０.１/cb'
    ])('refuses %s without requesting a mint quote', async (callback) => {
        const { store, result, createMintQuote } = await withdrawTo(callback);

        expect(createMintQuote).not.toHaveBeenCalled();
        expect(result).toBeUndefined();
        expect(store.invoice).toBeUndefined();
        expect(store.creatingInvoice).toBe(false);
        expect(store.creatingInvoiceError).toBe(true);
        expect(store.error_msg).toContain('utils.lnurl.unsafeCallback');
    });

    it('requests a mint quote for a public https callback', async () => {
        const { createMintQuote } = await withdrawTo(
            'https://service.example/cb'
        );

        expect(createMintQuote).toHaveBeenCalled();
    });
});

// Switching wallets calls reset() and then initializeWallets() for the next
// wallet. Native initializeWallet keeps the previous wallet's handles when
// building the new ones fails, so the store must not treat CDK as ready
// until the next wallet's init succeeds.
describe('CashuStore reset on a wallet switch', () => {
    const SHARED_MINT = 'https://shared.mint';
    // BIP-39 all-ones test vector, never a real wallet.
    const nextMnemonic = `${'zoo '.repeat(11)}wrong`;
    let stored: Record<string, string>;

    const switchableStore = () => {
        const settingsStore: any = {
            implementation: 'lnd',
            lndDir: 'wallet-a',
            settings: {}
        };
        const store = new CashuStore(
            settingsStore,
            {} as any,
            {} as any,
            {} as any
        );
        jest.spyOn(store, 'startConnectivityMonitoring').mockReturnValue(
            undefined
        );
        jest.spyOn(store, 'initializeWallet').mockResolvedValue(
            undefined as any
        );
        jest.spyOn(store, 'fetchMintInfo').mockResolvedValue(undefined as any);
        jest.spyOn(store, 'checkPendingItems').mockResolvedValue(
            undefined as any
        );
        return { store, settingsStore };
    };

    const initFirstWallet = async (store: CashuStore) => {
        store.seedPhrase = words;
        expect(await store.initializeCDK()).toBe(true);
        expect(store.cdkInitialized).toBe(true);
        (CashuDevKit.initializeWallet as jest.Mock).mockClear();
    };

    beforeEach(() => {
        jest.clearAllMocks();
        Platform.OS = 'ios';
        stored = {
            'wallet-b-cashu-mintUrls': JSON.stringify([SHARED_MINT]),
            'wallet-b-cashu-selectedMintUrl': SHARED_MINT
        };
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) => stored[key] ?? false
        );
        (getRawItem as jest.Mock).mockReset().mockResolvedValue(null);
        (CashuDevKit.getMintUrls as jest.Mock).mockResolvedValue([SHARED_MINT]);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        (Storage.getItem as jest.Mock).mockReset();
        (CashuDevKit.getMintUrls as jest.Mock).mockReset();
        jest.restoreAllMocks();
    });

    it('clears cdkInitialized and the CDK balances and history', async () => {
        const { store } = switchableStore();
        await initFirstWallet(store);
        store.mintBalances = { [SHARED_MINT]: 21 };
        store.cdkInvoices = [{ quote: 'q1' } as any];

        store.reset();

        expect(store.cdkInitialized).toBe(false);
        expect(store.mintBalances).toEqual({});
        expect(store.cdkInvoices).toEqual([]);
    });

    it("does not use the previous wallet's CDK when the next wallet fails to initialize", async () => {
        const { store, settingsStore } = switchableStore();
        await initFirstWallet(store);

        settingsStore.lndDir = 'wallet-b';
        store.reset();
        // The next wallet has no local seed and its synchronizable-partition
        // check fails, so initializeCDK fails closed before native init
        (getRawItem as jest.Mock).mockRejectedValue(
            new Error('keychain unavailable')
        );
        await store.initializeWallets();

        expect(CashuDevKit.initializeWallet).not.toHaveBeenCalled();
        expect(store.mintUrls).toEqual([SHARED_MINT]);
        expect(store.cdkInitialized).toBe(false);

        await store.syncCDKBalances();
        expect(CashuDevKit.getBalances).not.toHaveBeenCalled();
        expect(CashuDevKit.getTotalBalance).not.toHaveBeenCalled();

        await expect(store.receiveTokenCDK('cashuBtoken')).rejects.toThrow(
            'CDK not initialized'
        );
        await expect(
            store.meltCDK(SHARED_MINT, 'lnbc1invoice')
        ).rejects.toThrow('CDK not initialized');
        await expect(store.createMintQuoteCDK(SHARED_MINT, 21)).rejects.toThrow(
            'CDK not initialized'
        );
        expect(CashuDevKit.receive).not.toHaveBeenCalled();
        expect(CashuDevKit.createMeltQuote).not.toHaveBeenCalled();
        expect(CashuDevKit.addMint).not.toHaveBeenCalled();
    });

    it('initializes the next wallet on a normal switch', async () => {
        const { store, settingsStore } = switchableStore();
        await initFirstWallet(store);

        settingsStore.lndDir = 'wallet-b';
        stored['wallet-b-cashu-seed-phrase'] = JSON.stringify(
            nextMnemonic.split(' ')
        );
        stored['wallet-b-cashu-seed-version'] = 'v2-bip39';
        store.reset();
        await store.initializeWallets();

        expect(CashuDevKit.initializeWallet).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.initializeWallet).toHaveBeenCalledWith(
            nextMnemonic,
            'sat'
        );
        expect(store.cdkInitialized).toBe(true);
        expect(store.mintUrls).toEqual([SHARED_MINT]);
        expect(CashuDevKit.getBalances).toHaveBeenCalled();
    });
});

describe('CashuStore NDK teardown with the real NDK', () => {
    const RealNDK = jest.requireActual('@nostr-dev-kit/ndk').default;
    const realWebSocket = (global as any).WebSocket;

    // androidClose: close() on a CONNECTING socket does nothing and the
    // socket still opens later, as with React Native's Android WebSocketModule
    const stubWebSocket = (androidClose = false, down = 'relay.down') => {
        const sockets: any[] = [];
        (global as any).WebSocket = class {
            static CONNECTING = 0;
            static OPEN = 1;
            static CLOSING = 2;
            static CLOSED = 3;
            readyState = 0;
            onopen?: () => void;
            onclose?: () => void;
            onerror?: () => void;
            onmessage?: (e: { data: string }) => void;
            constructor(public url: string) {
                sockets.push(this);
                setTimeout(
                    () => {
                        if (url.includes(down)) {
                            this.readyState = 3;
                            this.onerror?.();
                            this.onclose?.();
                        } else if (
                            this.readyState === 0 ||
                            (androidClose && this.readyState === 2)
                        ) {
                            this.readyState = 1;
                            this.onopen?.();
                        }
                    },
                    url.includes('relay.slow') ? 3000 : 10
                );
            }
            addEventListener() {}
            removeEventListener() {}
            // answers a REQ with EOSE, as a relay with no matching event does
            send(data: string) {
                const [type, id] = JSON.parse(data);
                if (type !== 'REQ') return;
                setTimeout(() => {
                    if (this.readyState !== 1) return;
                    this.onmessage?.({ data: JSON.stringify(['EOSE', id]) });
                }, 10);
            }
            close() {
                if (this.readyState >= 2) return;
                const connecting = this.readyState === 0;
                this.readyState = 2;
                if (androidClose && connecting) return;
                setTimeout(() => {
                    this.readyState = 3;
                    this.onclose?.();
                }, 0);
            }
        };
        return sockets;
    };

    const connected = async (urls: string[]) => {
        const ndk = new RealNDK({
            explicitRelayUrls: urls,
            enableOutboxModel: false
        });
        const connecting = ndk.connect(2000);
        await jest.advanceTimersByTimeAsync(2000);
        await connecting;
        return ndk;
    };

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => {
        (global as any).WebSocket = realWebSocket;
        jest.useRealTimers();
    });

    it('leaves no timer running after teardown', async () => {
        stubWebSocket();
        const ndk = await connected(['wss://relay.up', 'wss://relay.down']);
        (newStore() as any).disconnectNdk(ndk);
        await jest.advanceTimersByTimeAsync(31000);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('does not reopen a relay whose wake probe is in flight at teardown', async () => {
        const sockets = stubWebSocket();
        const ndk = await connected(['wss://relay.up']);
        // app suspended for 20 s: the next sleep detector tick probes
        jest.setSystemTime(Date.now() + 20000);
        await jest.advanceTimersByTimeAsync(10000);
        (newStore() as any).disconnectNdk(ndk);
        await jest.advanceTimersByTimeAsync(31000);
        expect(sockets).toHaveLength(1);
        expect(jest.getTimerCount()).toBe(0);
    });

    it('closes a relay that connects after teardown (Android)', async () => {
        const sockets = stubWebSocket(true);
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});
        const ndk = await connected(['wss://relay.slow']);
        const [relay] = Array.from(ndk.pool.relays.values()) as any[];
        (newStore() as any).disconnectNdk(ndk);
        await jest.advanceTimersByTimeAsync(31000);
        expect(relay.status).not.toBe(5); // CONNECTED
        expect(sockets).toHaveLength(1);
        expect(sockets[0].readyState).toBe(3); // CLOSED
        // the pool's handlers are gone, so it does not log "NDK BUG: relay
        // not found in pool" for the removed relay
        expect(error).not.toHaveBeenCalled();
        expect(jest.getTimerCount()).toBe(0);
        error.mockRestore();
    });

    it('ends fetchMints on the subscription EOSE while a relay is down', async () => {
        // relay.four never connects. For a filter without authors, NDK uses
        // the explicit relay URLs as given and compares them with its
        // normalized relay URLs, so it only treats the EOSEs of the other
        // three as enough when the URLs were normalized.
        const sockets = stubWebSocket(false, 'relay.four');
        const MockNDK = NDK as unknown as jest.Mock;
        MockNDK.mockImplementation((opts: any) => new RealNDK(opts));
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        const store = newStore();

        const discovery = store.fetchMints();
        // the 2 s connect and the EOSEs, well short of the 10 s timeout
        await jest.advanceTimersByTimeAsync(3000);

        expect(store.loading).toBe(false);
        expect(log).toHaveBeenCalledWith('Mint discovery: EOSE received');
        await discovery;
        await jest.advanceTimersByTimeAsync(31000);
        expect(sockets).toHaveLength(4);
        sockets.forEach((socket) => expect(socket.readyState).toBe(3));
        expect(jest.getTimerCount()).toBe(0);
        log.mockRestore();
        MockNDK.mockReset();
    });

    it('ends fetchMints on the subscription EOSE after a reset during the collector', async () => {
        const sockets = stubWebSocket();
        const MockNDK = NDK as unknown as jest.Mock;
        MockNDK.mockImplementation((opts: any) => new RealNDK(opts));
        const log = jest.spyOn(console, 'log').mockImplementation(() => {});
        const store = newStore() as any;
        store.stopConnectivityMonitoring = jest.fn();
        // A wallet switch resets the store after the discovery sent its
        // REQ, before any relay answered.
        const { prototype } = (global as any).WebSocket;
        const send = prototype.send;
        let reset: Promise<void> | undefined;
        prototype.send = function (data: string) {
            send.call(this, data);
            if (!reset && JSON.parse(data)[0] === 'REQ') {
                reset = Promise.resolve().then(() => store.reset());
            }
        };

        const discovery = store.fetchMints();
        // the 2 s connect and the EOSEs, well short of the 10 s timeout
        await jest.advanceTimersByTimeAsync(3000);

        expect(reset).toBeDefined();
        expect(store.loading).toBe(false);
        expect(store.error).toBe(false);
        expect(log).toHaveBeenCalledWith('Mint discovery: EOSE received');
        await discovery;
        await jest.advanceTimersByTimeAsync(31000);
        sockets.forEach((socket) => expect(socket.readyState).toBe(3));
        expect(jest.getTimerCount()).toBe(0);
        log.mockRestore();
        MockNDK.mockReset();
    });
});

describe('CashuStore.createInvoice LNURL-withdraw callback host', () => {
    // decodes with timestamp 1700074718 and expiry 3600 (see Bolt11Utils.test.ts)
    const paymentRequest =
        'lnbcrt1230n1pj429x7pp57t97q4awqj3f529snr0pa6senk83sq5pp760qf5a4jzvd7xgwcksdqqcqzzsxqrrsssp57eqtv7vxr46arupna3w4ct0lkf2mqmz9wt044cwkks0rwlnhfr5s9qyyssqragwpwav7nfwv2xyuuamxxj4pnnpzv2hlw7j473repd3sq7st698ta9kmzmygt0w7tmncl56a6mnma0w7e5dlpqd0wy6x3v35rssldspjhh8p0';

    it('names the host the callback is sent to in a service error', async () => {
        mockBlobUtilFetch.mockResolvedValue({
            info: () => ({ status: 200, headers: {} }),
            json: () => ({ status: 'ERROR', reason: 'Limit exceeded' })
        });
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => {});
        const store: any = newStore();
        store.isProperlyConfigured = () => true;
        store.selectedMintUrl = 'https://mint.example';
        store.getNodeDir = () => 'node';
        store.invoices = [];
        store.createMintQuoteCDK = jest.fn().mockResolvedValue({
            id: 'quote',
            request: paymentRequest,
            state: 'UNPAID',
            expiry: 1700078318
        });

        await store.createInvoice({
            memo: '',
            value: '123',
            lnurl: {
                tag: 'withdrawRequest',
                k1: 'k1',
                // js-lnurl's getDomain reads faucet.example out of this
                callback: 'https://other.example\\@faucet.example/withdraw',
                domain: 'faucet.example'
            }
        });
        // the callback request is not awaited by createInvoice
        await new Promise(setImmediate);

        expect(mockBlobUtilFetch).toHaveBeenCalledWith(
            'get',
            expect.stringMatching(/^https:\/\/other\.example\//)
        );
        expect(alertSpy).toHaveBeenCalledWith(
            '[error] other.example says:',
            'Limit exceeded',
            expect.any(Array),
            { cancelable: false }
        );
        alertSpy.mockRestore();
    });
});

describe('CashuStore.deleteCashuData wallet isolation', () => {
    const MINT_A = 'https://a.mint';
    const MINT_B = 'https://b.mint';
    const MNEMONIC_A = `${'abandon '.repeat(11)}about`;
    const EXPECTED_DB_A = `cashu_wallet_${sha256StringToHex(MNEMONIC_A).slice(
        0,
        16
    )}.db`;

    const makeStore = () => {
        const settings = {
            implementation: 'embedded-lnd',
            lndDir: 'walletA',
            settings: {}
        } as any;
        const store = new CashuStore(settings, {} as any, {} as any, {} as any);
        store.cdkInitialized = true;
        store.mintUrls = [MINT_A];
        store.selectedMintUrl = MINT_A;
        store.seedPhrase = MNEMONIC_A.split(' ');
        store.invoices = [];
        store.sentTokens = [];
        jest.spyOn(store, 'stopConnectivityMonitoring').mockImplementation(
            () => {}
        );
        return { store, settings };
    };

    beforeEach(() => {
        jest.clearAllMocks();
        Platform.OS = 'android';
        (CashuDevKit.isAvailable as jest.Mock).mockReturnValue(true);
        (CashuDevKit.getDatabasePath as jest.Mock).mockResolvedValue('');
        (CashuDevKit.removeMint as jest.Mock).mockResolvedValue(undefined);
        (CashuDevKit.deleteWalletDatabase as jest.Mock).mockResolvedValue(true);
        (Storage.setItem as jest.Mock).mockResolvedValue(true);
        (Storage.removeItem as jest.Mock).mockResolvedValue(true);
        (deriveMintBackupKeypair as jest.Mock).mockImplementation(
            (seed: Uint8Array) => ({
                privateKeyHex: `priv_${seed[0]}`,
                publicKeyHex: `pub_${seed[0]}`
            })
        );
        (backupMintsToNostr as jest.Mock).mockResolvedValue(1234567890);
        jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('passes the wallet-specific db basename, skips unbound removeMint, clears storage before backup, and publishes empty backup for wallet A', async () => {
        const { store } = makeStore();
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(
            new Uint8Array(32).fill(1)
        );
        const events: string[] = [];
        (CashuDevKit.deleteWalletDatabase as jest.Mock).mockImplementation(
            async () => {
                events.push('deleteDb');
                return true;
            }
        );
        (Storage.setItem as jest.Mock).mockImplementation(
            async (key: string) => {
                if (key === 'walletA-cashu-mintUrls') {
                    events.push('clearMintUrls');
                }
                return true;
            }
        );
        (Storage.removeItem as jest.Mock).mockImplementation(
            async (key: string) => {
                if (key === 'walletA-cashu-seed-phrase') {
                    events.push('removeSeed');
                }
                return true;
            }
        );
        (backupMintsToNostr as jest.Mock).mockImplementation(async () => {
            events.push('nostrBackup');
            return 1234567890;
        });

        await store.deleteCashuData();

        expect(CashuDevKit.removeMint).not.toHaveBeenCalled();
        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenCalledWith(
            EXPECTED_DB_A
        );
        expect(events).toEqual([
            'deleteDb',
            'clearMintUrls',
            'removeSeed',
            'nostrBackup'
        ]);
        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv_1',
            'pub_1',
            [],
            expect.any(Array)
        );
        expect(store.loading).toBe(false);
        expect(store.cdkInitialized).toBe(false);
        expect(Alert.alert).toHaveBeenCalled();
    });

    it('aborts before deleting native db or publishing backup when switching wallets while loading stored seed', async () => {
        const { store, settings } = makeStore();
        store.seedPhrase = undefined;
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(null);
        let releaseSeedRead = () => {};
        (Storage.getItem as jest.Mock).mockImplementation((key: string) => {
            if (key === 'walletA-cashu-seed-phrase') {
                return new Promise<string>((resolve) => {
                    releaseSeedRead = () =>
                        resolve(JSON.stringify(MNEMONIC_A.split(' ')));
                });
            }
            return Promise.resolve(null);
        });

        const pending = store.deleteCashuData();
        for (
            let i = 0;
            i < 8 && (Storage.getItem as jest.Mock).mock.calls.length === 0;
            i++
        ) {
            await new Promise(setImmediate);
        }

        // User navigates back and switches to wallet B
        settings.lndDir = 'walletB';
        store.reset();
        store.cdkInitialized = true;
        store.mintUrls = [MINT_B];
        store.selectedMintUrl = MINT_B;

        releaseSeedRead();
        await pending;

        expect(CashuDevKit.deleteWalletDatabase).not.toHaveBeenCalled();
        expect(Storage.removeItem).not.toHaveBeenCalled();
        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(store.cdkInitialized).toBe(true);
        expect(store.mintUrls).toEqual([MINT_B]);
        expect(store.loading).toBe(false);
        expect(Alert.alert).not.toHaveBeenCalled();
    });

    it('aborts without wiping wallet A seed or wallet B state when native rejects mismatched db during switch', async () => {
        const { store, settings } = makeStore();
        let rejectDelete: (err: Error) => void = () => {};
        (CashuDevKit.deleteWalletDatabase as jest.Mock).mockImplementation(
            () =>
                new Promise<boolean>((_resolve, reject) => {
                    rejectDelete = reject;
                })
        );

        const pending = store.deleteCashuData();
        for (
            let i = 0;
            i < 16 &&
            (CashuDevKit.deleteWalletDatabase as jest.Mock).mock.calls
                .length === 0;
            i++
        ) {
            await new Promise(setImmediate);
        }

        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenCalledWith(
            EXPECTED_DB_A
        );

        // Wallet switch landed before native locked handleLock, so native
        // rejected DATABASE_MISMATCH without touching wallet B's db
        settings.lndDir = 'walletB';
        store.reset();
        store.cdkInitialized = true;
        store.mintUrls = [MINT_B];

        rejectDelete(
            new Error('Open Cashu database does not match target wallet')
        );
        await pending;

        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(Storage.removeItem).not.toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );
        expect(store.cdkInitialized).toBe(true);
        expect(store.mintUrls).toEqual([MINT_B]);
        expect(Alert.alert).not.toHaveBeenCalled();
    });

    it('preserves recovery data and shows error when deleteWalletDatabase returns false with wallet unchanged', async () => {
        const { store } = makeStore();
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(
            new Uint8Array(32).fill(1)
        );
        (CashuDevKit.deleteWalletDatabase as jest.Mock).mockResolvedValue(
            false
        );

        await store.deleteCashuData();

        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenCalledWith(
            EXPECTED_DB_A
        );
        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(Storage.removeItem).not.toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );
        expect(Storage.setItem).not.toHaveBeenCalledWith(
            'walletA-cashu-mintUrls',
            '[]'
        );
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(store.cdkInitialized).toBe(true);
        expect(Alert.alert).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('Failed to delete Cashu database')
        );
    });

    it('preserves recovery data and shows error when native rejects DATABASE_MISMATCH even if cdkInitialized is false', async () => {
        const { store } = makeStore();
        store.cdkInitialized = false;
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(
            new Uint8Array(32).fill(1)
        );
        (CashuDevKit.deleteWalletDatabase as jest.Mock).mockRejectedValue(
            new Error('Open Cashu database does not match target wallet')
        );

        await store.deleteCashuData();

        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenCalledWith(
            EXPECTED_DB_A
        );
        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(Storage.removeItem).not.toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(Alert.alert).toHaveBeenCalled();
    });

    it('never calls unscoped deleteWalletDatabase or reads getDatabasePath when seed is unavailable', async () => {
        const { store } = makeStore();
        store.seedPhrase = undefined;
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(null);
        (Storage.getItem as jest.Mock).mockResolvedValue(null);
        (CashuDevKit.getDatabasePath as jest.Mock).mockResolvedValue(
            '/data/files/cashu_wallet_bbbbbbbbbbbbbbbb.db'
        );

        // When cdkInitialized is true, missing db identity must abort before
        // any destructive action instead of passing undefined/null
        await store.deleteCashuData();

        expect(CashuDevKit.getDatabasePath).not.toHaveBeenCalled();
        expect(CashuDevKit.deleteWalletDatabase).not.toHaveBeenCalled();
        expect(Storage.removeItem).not.toHaveBeenCalled();
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(Alert.alert).toHaveBeenCalled();

        // When cdkInitialized is false (no CDK db opened and no seed stored),
        // storage cleanup proceeds without calling deleteWalletDatabase
        jest.clearAllMocks();
        store.cdkInitialized = false;
        store.error = false;
        (Storage.getItem as jest.Mock).mockResolvedValue(null);

        await store.deleteCashuData();

        expect(CashuDevKit.getDatabasePath).not.toHaveBeenCalled();
        expect(CashuDevKit.deleteWalletDatabase).not.toHaveBeenCalled();
        expect(Storage.setItem).toHaveBeenCalledWith(
            'walletA-cashu-mintUrls',
            '[]'
        );
        expect(store.loading).toBe(false);
    });

    it('catches invalid stored seed word count inside try, shows error alert, and resets loading', async () => {
        const { store } = makeStore();
        store.seedPhrase = ['invalid', 'word', 'count'];

        await store.deleteCashuData();

        expect(CashuDevKit.deleteWalletDatabase).not.toHaveBeenCalled();
        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(Storage.removeItem).not.toHaveBeenCalled();
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(Alert.alert).toHaveBeenCalled();
    });

    it('uses pre-captured wallet A seed for Nostr backup, clears wallet A storage before publish, and does not reset wallet B if switched during publish', async () => {
        const { store, settings } = makeStore();
        jest.spyOn(store, 'getNostrBackupSeed').mockImplementation(() =>
            new Uint8Array(32).fill(settings.lndDir === 'walletA' ? 1 : 2)
        );
        let releaseBackup = () => {};
        (backupMintsToNostr as jest.Mock).mockImplementation(
            () =>
                new Promise<number>((resolve) => {
                    releaseBackup = () => resolve(42);
                })
        );

        const pending = store.deleteCashuData();
        for (
            let i = 0;
            i < 20 && (backupMintsToNostr as jest.Mock).mock.calls.length === 0;
            i++
        ) {
            await new Promise(setImmediate);
        }

        // Local storage and seed are already wiped before the 10s relay wait
        // starts, so reconnecting to wallet A mid-publish will not reload
        // deleted mints
        expect(Storage.setItem).toHaveBeenCalledWith(
            'walletA-cashu-mintUrls',
            '[]'
        );
        expect(Storage.removeItem).toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );

        // Wallet switch happens during the 10-second Nostr relay publish
        settings.lndDir = 'walletB';
        store.reset();
        store.cdkInitialized = true;
        store.mintUrls = [MINT_B];
        store.selectedMintUrl = MINT_B;

        releaseBackup();
        await pending;

        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv_1',
            'pub_1',
            [],
            expect.any(Array)
        );
        expect(backupMintsToNostr).not.toHaveBeenCalledWith(
            'priv_2',
            'pub_2',
            [],
            expect.any(Array)
        );
        expect(store.cdkInitialized).toBe(true);
        expect(store.mintUrls).toEqual([MINT_B]);
        expect(store.selectedMintUrl).toBe(MINT_B);
        expect(Alert.alert).not.toHaveBeenCalled();
    });

    it('clears cdkInitialized after confirmed DB deletion so retry finishes after Storage.removeItem failure', async () => {
        const { store } = makeStore();
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(
            new Uint8Array(32).fill(1)
        );
        (CashuDevKit.deleteWalletDatabase as jest.Mock)
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false);
        (Storage.removeItem as jest.Mock).mockImplementationOnce(async () => {
            throw new Error('removeItem failed');
        });

        await store.deleteCashuData();

        expect(store.cdkInitialized).toBe(false);
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(Alert.alert).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('removeItem failed')
        );

        (Alert.alert as jest.Mock).mockClear();
        await store.deleteCashuData();

        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenCalledTimes(2);
        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenNthCalledWith(
            2,
            EXPECTED_DB_A
        );
        expect(Storage.setItem).toHaveBeenCalledWith(
            'walletA-cashu-mintUrls',
            '[]'
        );
        expect(Storage.removeItem).toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );
        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv_1',
            'pub_1',
            [],
            expect.any(Array)
        );
        expect(store.loading).toBe(false);
        expect(Alert.alert).toHaveBeenCalledWith(
            'general.success',
            'stores.CashuStore.dataDeletedMessage'
        );
    });

    it('clears cdkInitialized after confirmed DB deletion so retry finishes after Storage.setItem failure', async () => {
        const { store } = makeStore();
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(
            new Uint8Array(32).fill(1)
        );
        (CashuDevKit.deleteWalletDatabase as jest.Mock)
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false);
        (Storage.setItem as jest.Mock).mockRejectedValueOnce(
            new Error('setItem failed')
        );

        await store.deleteCashuData();

        expect(store.cdkInitialized).toBe(false);
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(Alert.alert).toHaveBeenCalledWith(
            expect.any(String),
            expect.stringContaining('setItem failed')
        );

        (Alert.alert as jest.Mock).mockClear();
        await store.deleteCashuData();

        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenCalledTimes(2);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'walletA-cashu-mintUrls',
            '[]'
        );
        expect(Storage.removeItem).toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );
        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv_1',
            'pub_1',
            [],
            expect.any(Array)
        );
        expect(store.loading).toBe(false);
        expect(Alert.alert).toHaveBeenCalledWith(
            'general.success',
            'stores.CashuStore.dataDeletedMessage'
        );
    });

    it('treats Storage.setItem resolving false for the empty mint list as a failure and allows retry', async () => {
        const { store } = makeStore();
        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(
            new Uint8Array(32).fill(1)
        );
        (CashuDevKit.deleteWalletDatabase as jest.Mock)
            .mockResolvedValueOnce(true)
            .mockResolvedValueOnce(false);
        (Storage.setItem as jest.Mock).mockResolvedValueOnce(false);

        await store.deleteCashuData();

        expect(store.cdkInitialized).toBe(false);
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(Storage.removeItem).not.toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );
        expect(backupMintsToNostr).not.toHaveBeenCalled();
        expect(Alert.alert).toHaveBeenCalledWith(
            'general.error',
            expect.stringContaining('Failed to persist empty Cashu mint list')
        );

        (Alert.alert as jest.Mock).mockClear();
        await store.deleteCashuData();

        expect(CashuDevKit.deleteWalletDatabase).toHaveBeenCalledTimes(2);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'walletA-cashu-mintUrls',
            '[]'
        );
        expect(Storage.removeItem).toHaveBeenCalledWith(
            'walletA-cashu-seed-phrase'
        );
        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv_1',
            'pub_1',
            [],
            expect.any(Array)
        );
        expect(store.loading).toBe(false);
        expect(Alert.alert).toHaveBeenCalledWith(
            'general.success',
            'stores.CashuStore.dataDeletedMessage'
        );
    });

    it('does not clear wallet B cdkInitialized when native delete resolves true after a wallet switch', async () => {
        const { store, settings } = makeStore();
        let resolveDelete: (deleted: boolean) => void = () => {};
        (CashuDevKit.deleteWalletDatabase as jest.Mock).mockImplementation(
            () =>
                new Promise<boolean>((resolve) => {
                    resolveDelete = resolve;
                })
        );

        const pending = store.deleteCashuData();
        for (
            let i = 0;
            i < 16 &&
            (CashuDevKit.deleteWalletDatabase as jest.Mock).mock.calls
                .length === 0;
            i++
        ) {
            await new Promise(setImmediate);
        }

        settings.lndDir = 'walletB';
        store.reset();
        store.cdkInitialized = true;
        store.mintUrls = [MINT_B];

        resolveDelete(true);
        await pending;

        expect(store.cdkInitialized).toBe(true);
        expect(store.mintUrls).toEqual([MINT_B]);
        expect(Alert.alert).not.toHaveBeenCalled();
    });
});
