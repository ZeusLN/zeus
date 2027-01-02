// The one-time v1 legacy restore scans every mint that had proofs. A mint
// that fails (unreachable, erroring) must be scanned again on the next
// start, without scanning the mints that already succeeded again.
jest.mock('./Stores', () => ({
    activityStore: { getSortedActivity: jest.fn() },
    connectivityStore: {
        start: jest.fn(),
        stop: jest.fn(),
        onReconnect: jest.fn()
    }
}));
jest.mock('./SettingsStore', () => ({
    DEFAULT_NOSTR_RELAYS: ['wss://relay.one']
}));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('@nostr-dev-kit/ndk', () => ({
    __esModule: true,
    default: jest.fn()
}));
jest.mock('../utils/NostrUtils', () => ({}));
jest.mock('../utils/NostrMintBackup', () => {
    class MintBackupRelaysUnreachableError extends Error {}
    return {
        MintBackupRelaysUnreachableError,
        deriveMintBackupKeypair: jest.fn(),
        backupMintsToNostr: jest.fn(),
        restoreMintsFromNostr: jest.fn()
    };
});
jest.mock('../utils/MigrationUtils', () => ({
    __esModule: true,
    default: {
        migrateCashuSeedVersion: jest.fn().mockResolvedValue(undefined)
    }
}));
jest.mock('../utils/ThemeUtils', () => ({}));
jest.mock('../utils/LocaleUtils');
jest.mock('../NavigationService', () => ({}));
jest.mock('../cashu-cdk', () => ({
    isAvailable: jest.fn(() => true),
    getMintUrls: jest.fn().mockResolvedValue([]),
    addMint: jest.fn().mockResolvedValue(undefined),
    removeMint: jest.fn().mockResolvedValue(undefined),
    restore: jest.fn().mockResolvedValue(0),
    restoreFromSeed: jest.fn().mockResolvedValue(0)
}));
jest.mock('../storage', () => ({
    setItem: jest.fn().mockResolvedValue(true),
    getItem: jest.fn().mockResolvedValue(null),
    removeItem: jest.fn().mockResolvedValue(true),
    getRawItem: jest.fn(),
    KEY_PREFIX: 'zeus:'
}));

import CashuStore from './CashuStore';
import Storage from '../storage';
import CashuDevKit from '../cashu-cdk';

const MINT_A = 'https://mint.a.example';
const MINT_B = 'https://mint.b.example';
const DONE_KEY = 'lnd-cashu-v1-restore-done';
const RETRY_KEY = 'lnd-cashu-v1-restore-retry-mints';

// In-memory storage so a second initializeWallets sees what the first wrote
let stored: { [key: string]: string };

const newStore = (failingMints: string[]) => {
    const settingsStore: any = {
        implementation: 'embedded-lnd',
        lndDir: 'lnd',
        settings: { ecash: {} },
        updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
    };
    const store = new CashuStore(
        settingsStore,
        {} as any,
        {} as any,
        {} as any
    );
    const s: any = store;
    s.initializeCDK = jest.fn().mockResolvedValue(true);
    s.initializeWallet = jest.fn().mockResolvedValue(undefined);
    s.syncCDKBalances = jest.fn().mockResolvedValue(undefined);
    s.enrichTokensWithProofs = jest.fn().mockResolvedValue(undefined);
    s.fetchMintInfo = jest.fn().mockResolvedValue(undefined);
    s.checkPendingItems = jest.fn();
    s.sweepOfflinePendingTokens = jest.fn();
    s.restoreV1Proofs = jest.fn(async (mintUrl: string) => {
        if (failingMints.includes(mintUrl)) {
            throw new Error('mint unreachable');
        }
        return 0;
    });
    return store;
};

const scannedMints = (store: CashuStore) =>
    ((store as any).restoreV1Proofs as jest.Mock).mock.calls.map(
        ([mintUrl]) => mintUrl
    );

describe('CashuStore one-time v1 legacy restore', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        stored = {
            'lnd-cashu-mintUrls': JSON.stringify([MINT_A, MINT_B]),
            'lnd-cashu-original-seed-version': 'v1',
            [`lnd==${MINT_A}-counter`]: '5',
            [`lnd==${MINT_B}-counter`]: '3'
        };
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) => stored[key] ?? null
        );
        (Storage.setItem as jest.Mock).mockImplementation(
            async (key: string, value: string) => {
                stored[key] = value;
                return true;
            }
        );
        (Storage.removeItem as jest.Mock).mockImplementation(
            async (key: string) => {
                delete stored[key];
                return true;
            }
        );
        (CashuDevKit.getMintUrls as jest.Mock).mockResolvedValue([
            MINT_A,
            MINT_B
        ]);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('scans every mint with proofs once and is not repeated', async () => {
        const first = newStore([]);
        await first.initializeWallets();

        expect(scannedMints(first)).toEqual([MINT_A, MINT_B]);
        expect(stored[DONE_KEY]).toBe('true');
        expect(stored[RETRY_KEY]).toBeUndefined();

        const second = newStore([]);
        await second.initializeWallets();

        expect(scannedMints(second)).toEqual([]);
    });

    it('retries only the mint that failed on the next start', async () => {
        const first = newStore([MINT_A]);
        await first.initializeWallets();

        expect(scannedMints(first)).toEqual([MINT_A, MINT_B]);
        expect(stored[DONE_KEY]).toBe('true');
        expect(stored[RETRY_KEY]).toEqual(JSON.stringify([MINT_A]));

        // Still failing: kept for another try, MINT_B is not rescanned
        const second = newStore([MINT_A]);
        await second.initializeWallets();

        expect(scannedMints(second)).toEqual([MINT_A]);
        expect(stored[RETRY_KEY]).toEqual(JSON.stringify([MINT_A]));

        // Succeeds: the retry list is cleared
        const third = newStore([]);
        await third.initializeWallets();

        expect(scannedMints(third)).toEqual([MINT_A]);
        expect(stored[RETRY_KEY]).toBeUndefined();

        const fourth = newStore([]);
        await fourth.initializeWallets();

        expect(scannedMints(fourth)).toEqual([]);
    });

    it('drops a pending retry for a mint that was removed', async () => {
        stored[DONE_KEY] = 'true';
        stored[RETRY_KEY] = JSON.stringify(['https://mint.removed.example']);

        const store = newStore([]);
        await store.initializeWallets();

        expect(scannedMints(store)).toEqual([]);
        expect(stored[RETRY_KEY]).toBeUndefined();
    });
});

describe('CashuStore.restoreV1Proofs', () => {
    const SEED_PHRASE =
        'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'.split(
            ' '
        );

    const storeWithSeed = (seedPhrase?: string[]) => {
        const store: any = new CashuStore(
            { seedPhrase, settings: { ecash: {} } } as any,
            {} as any,
            {} as any,
            {} as any
        );
        store.ensureMintAdded = jest.fn().mockResolvedValue(undefined);
        return store;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('rethrows when restoreFromSeed fails', async () => {
        const err = new Error('mint unreachable');
        (CashuDevKit.restoreFromSeed as jest.Mock).mockRejectedValueOnce(err);
        const store = storeWithSeed(SEED_PHRASE);

        await expect(store.restoreV1Proofs(MINT_A)).rejects.toBe(err);
        expect(CashuDevKit.restoreFromSeed).toHaveBeenCalledWith(
            MINT_A,
            expect.stringMatching(/^[0-9a-f]{64}$/)
        );
    });

    it('returns the restored amount when restoreFromSeed succeeds', async () => {
        (CashuDevKit.restoreFromSeed as jest.Mock).mockResolvedValueOnce(21);
        const store = storeWithSeed(SEED_PHRASE);

        await expect(store.restoreV1Proofs(MINT_A)).resolves.toBe(21);
    });

    it('returns 0 without scanning when there is no seed phrase', async () => {
        for (const seedPhrase of [undefined, []]) {
            const store = storeWithSeed(seedPhrase);
            await expect(store.restoreV1Proofs(MINT_A)).resolves.toBe(0);
        }
        expect(CashuDevKit.restoreFromSeed).not.toHaveBeenCalled();
    });
});
