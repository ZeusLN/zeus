// The startup restore of the mint list from Nostr runs only while no mint
// list has been stored for the wallet. When no relay can be reached it must
// leave the list unstored, so the next start asks again, and must not
// publish a backup over the one it could not read.
jest.mock('./Stores', () => ({
    activityStore: { getSortedActivity: jest.fn() },
    connectivityStore: {
        start: jest.fn(),
        stop: jest.fn(),
        onReconnect: jest.fn()
    }
}));
jest.mock('./SettingsStore', () => ({
    DEFAULT_NOSTR_RELAYS: ['wss://relay.one', 'wss://relay.two']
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
        deriveMintBackupKeypair: jest.fn(() => ({
            privateKeyHex: 'priv',
            publicKeyHex: 'pub'
        })),
        backupMintsToNostr: jest.fn().mockResolvedValue(1768435200),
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
    deleteWalletDatabase: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../storage', () => ({
    setItem: jest.fn().mockResolvedValue(true),
    getItem: jest.fn().mockResolvedValue(null),
    removeItem: jest.fn().mockResolvedValue(true),
    getRawItem: jest.fn(),
    removeRawItem: jest.fn().mockResolvedValue(undefined),
    KEY_PREFIX: 'zeus:'
}));

import CashuStore from './CashuStore';
import Storage from '../storage';
import CashuDevKit from '../cashu-cdk';
import {
    MintBackupRelaysUnreachableError,
    backupMintsToNostr,
    restoreMintsFromNostr
} from '../utils/NostrMintBackup';

const MINT_URLS_KEY = 'lnd-cashu-mintUrls';
const SAVED_MINT = 'https://mint.savings.example';

const newStore = (initialMintUrls?: string[]) => {
    const settingsStore: any = {
        implementation: 'embedded-lnd',
        lndDir: 'lnd',
        settings: { ecash: { initialMintUrls } },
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
    s.restoreV1Proofs = jest.fn().mockResolvedValue(false);
    s.getNostrBackupSeed = jest.fn(() => new Uint8Array(32));
    return store;
};

const OTHER_MINT = 'https://mint.spending.example';

// A promise the test settles by hand
const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason?: any) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

// Lets initializeWallets run until the mock has been called
const untilCalled = async (mock: any) => {
    for (let i = 0; i < 50; i++) {
        if ((mock as jest.Mock).mock.calls.length > 0) return;
        await new Promise((resolve) => setImmediate(resolve));
    }
    throw new Error('mock was not called');
};

const storedMintLists = () =>
    (Storage.setItem as jest.Mock).mock.calls
        .filter(([key]) => key === MINT_URLS_KEY)
        .map(([, value]) => value);

describe('CashuStore startup restore of the mint list from Nostr', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (Storage.getItem as jest.Mock).mockResolvedValue(null);
        (CashuDevKit.getMintUrls as jest.Mock).mockResolvedValue([]);
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    describe('when no relay can be reached', () => {
        beforeEach(() => {
            (restoreMintsFromNostr as jest.Mock).mockRejectedValue(
                new MintBackupRelaysUnreachableError()
            );
        });

        it('does not store an empty mint list', async () => {
            await newStore().initializeWallets();

            expect(storedMintLists()).toEqual([]);
        });

        // A CDK mint missing from the list (from a token swept to
        // self-custody) is kept out of it until its recovery removes it
        it('does not store a mint list when CDK has a mint that is not in it', async () => {
            (CashuDevKit.getMintUrls as jest.Mock).mockResolvedValue([
                'https://m'
            ]);

            const store = newStore();
            await store.initializeWallets();

            expect(store.mintUrls).toEqual([]);
            expect(storedMintLists()).toEqual([]);
        });

        it('does not add the onboarding mints over the unread backup', async () => {
            const store = newStore(['https://onboarding.example']);
            const addMint = jest
                .spyOn(store, 'addMint')
                .mockResolvedValue({} as any);

            await store.initializeWallets();

            expect(addMint).not.toHaveBeenCalled();
        });

        it('does not publish a backup until the restore has been read', async () => {
            const store = newStore();
            await store.initializeWallets();

            await expect(store.nostrBackupMints()).resolves.toBe('heldBack');

            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });

        it('restores the mint list once a relay answers', async () => {
            const store = newStore();
            await store.initializeWallets();

            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            await store.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(storedMintLists()[0]).toEqual(JSON.stringify([SAVED_MINT]));
            expect(CashuDevKit.addMint).toHaveBeenCalledWith(SAVED_MINT);

            await expect(store.nostrBackupMints()).resolves.toBe('published');
            expect(backupMintsToNostr).toHaveBeenCalled();
        });
    });

    describe('while the relays are being asked', () => {
        // A restore that stays unanswered until the test settles it
        const deferRestore = () => {
            let resolve!: (value: any) => void;
            let reject!: (reason: any) => void;
            (restoreMintsFromNostr as jest.Mock).mockReturnValueOnce(
                new Promise((res, rej) => {
                    resolve = res;
                    reject = rej;
                })
            );
            return { resolve, reject };
        };

        // Lets initializeWallets run up to the pending restore
        const untilRestoreStarted = async (calls: number) => {
            for (let i = 0; i < 50; i++) {
                if (
                    (restoreMintsFromNostr as jest.Mock).mock.calls.length ===
                    calls
                ) {
                    return;
                }
                await new Promise((resolve) => setImmediate(resolve));
            }
            throw new Error('restore was not started');
        };

        it('does not publish a backup during a retry of a restore that reached no relay', async () => {
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );
            const store = newStore();
            await store.initializeWallets();

            const restore = deferRestore();
            const init = store.initializeWallets();
            await untilRestoreStarted(2);

            await store.nostrBackupMints();
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            restore.resolve({ mints: [SAVED_MINT], timestamp: 1768435200 });
            await init;

            expect(storedMintLists()[0]).toEqual(JSON.stringify([SAVED_MINT]));
            await store.nostrBackupMints();
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
        });

        it('does not publish a backup while CDK starts for a retry', async () => {
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );
            const store = newStore();
            await store.initializeWallets();

            (restoreMintsFromNostr as jest.Mock).mockResolvedValue(null);
            (store as any).initializeCDK = jest.fn(async () => {
                await store.nostrBackupMints();
                return true;
            });
            await store.initializeWallets();

            expect((store as any).initializeCDK).toHaveBeenCalledTimes(1);
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });

        it('does not publish a backup during the first restore', async () => {
            const restore = deferRestore();
            const store = newStore();
            const init = store.initializeWallets();
            await untilRestoreStarted(1);

            await store.nostrBackupMints();
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            restore.resolve(null);
            await init;

            await store.nostrBackupMints();
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
        });

        it('keeps backups held back when the first restore throws an unexpected error', async () => {
            const store = newStore();
            (store as any).getNostrBackupSeed.mockImplementationOnce(() => {
                throw new Error('seed read failed');
            });

            await store.initializeWallets();

            expect(restoreMintsFromNostr).not.toHaveBeenCalled();
            expect(storedMintLists()).toEqual([]);
            await expect(store.nostrBackupMints()).resolves.toBe('heldBack');
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });

        it('keeps backups held back when the retry reaches no relay either', async () => {
            (restoreMintsFromNostr as jest.Mock).mockRejectedValue(
                new MintBackupRelaysUnreachableError()
            );
            const store = newStore();
            await store.initializeWallets();
            await store.initializeWallets();

            await store.nostrBackupMints();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });
    });

    describe('while the restored mints are added', () => {
        it('does not publish a backup until the restored mints are in the list', async () => {
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT, OTHER_MINT],
                timestamp: 1768435200
            });
            // CDK lists the mints that were added to it
            (CashuDevKit.getMintUrls as jest.Mock).mockImplementation(
                async () =>
                    (CashuDevKit.addMint as jest.Mock).mock.calls.map(
                        ([url]) => url
                    )
            );
            const firstAdd = deferred<void>();
            (CashuDevKit.addMint as jest.Mock).mockReturnValueOnce(
                firstAdd.promise
            );
            const store = newStore();
            const init = store.initializeWallets();
            await untilCalled(CashuDevKit.addMint);

            await store.nostrBackupMints();
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            firstAdd.resolve();
            await init;

            await store.nostrBackupMints();
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
            expect((backupMintsToNostr as jest.Mock).mock.calls[0][2]).toEqual([
                SAVED_MINT,
                OTHER_MINT
            ]);
        });

        it('allows backups again when a step after the answer fails', async () => {
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue(null);
            (CashuDevKit.getMintUrls as jest.Mock).mockRejectedValue(
                new Error('getMintUrls failed')
            );
            const store = newStore();

            await store.initializeWallets();

            await store.nostrBackupMints();
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
        });

        it('keeps backups held back when no relay answered and a later step fails', async () => {
            (restoreMintsFromNostr as jest.Mock).mockRejectedValue(
                new MintBackupRelaysUnreachableError()
            );
            (CashuDevKit.getMintUrls as jest.Mock).mockRejectedValue(
                new Error('getMintUrls failed')
            );
            const store = newStore();

            await store.initializeWallets();

            await store.nostrBackupMints();
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });
    });

    describe('on a first start', () => {
        it('does not publish a backup while CDK starts', async () => {
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue(null);
            const cdkStarted = deferred<boolean>();
            const store = newStore();
            const s: any = store;
            s.initializeCDK = jest.fn(() => cdkStarted.promise);
            const init = store.initializeWallets();
            await untilCalled(s.initializeCDK);

            await store.nostrBackupMints();
            expect(backupMintsToNostr).not.toHaveBeenCalled();
            expect(restoreMintsFromNostr).not.toHaveBeenCalled();

            cdkStarted.resolve(true);
            await init;

            await store.nostrBackupMints();
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
        });

        it('keeps backups held back when CDK does not start', async () => {
            const store = newStore();
            (store as any).initializeCDK = jest.fn().mockResolvedValue(false);

            await store.initializeWallets();

            expect(restoreMintsFromNostr).not.toHaveBeenCalled();
            await store.nostrBackupMints();
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });
    });

    it('allows a backup at once when a mint list is stored', async () => {
        (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
            new MintBackupRelaysUnreachableError()
        );
        const store = newStore();
        await store.initializeWallets();

        // The list is stored by the time of the next start
        (Storage.getItem as jest.Mock).mockImplementation(async (key) =>
            key === MINT_URLS_KEY ? '[]' : null
        );
        const s: any = store;
        let publishedDuringInit = 0;
        s.initializeCDK = jest.fn(async () => {
            await store.nostrBackupMints();
            publishedDuringInit = (backupMintsToNostr as jest.Mock).mock.calls
                .length;
            return true;
        });
        await store.initializeWallets();

        expect(publishedDuringInit).toBe(1);
        expect(restoreMintsFromNostr).toHaveBeenCalledTimes(1);
    });

    it('stores the empty mint list when a relay answered with no backup', async () => {
        (restoreMintsFromNostr as jest.Mock).mockResolvedValue(null);
        const store = newStore();

        await store.initializeWallets();

        expect(storedMintLists()).toEqual(['[]']);
        await store.nostrBackupMints();
        expect(backupMintsToNostr).toHaveBeenCalled();
    });

    it('does not ask the relays when a mint list is stored', async () => {
        (Storage.getItem as jest.Mock).mockImplementation(async (key) =>
            key === MINT_URLS_KEY ? '[]' : null
        );

        await newStore().initializeWallets();

        expect(restoreMintsFromNostr).not.toHaveBeenCalled();
    });

    // Adding or removing a mint stores the mint list, which alone used to
    // end the restore
    describe('when a mint is added before a relay could be reached', () => {
        const PENDING_KEY = 'lnd-cashu-nostrMintRestorePending';
        const THIRD_MINT = 'https://mint.third.example';
        let storage: Map<string, string>;
        let cdkMints: Set<string>;
        // Writes (set or remove) to these keys fail this many more times
        let failingWrites: Map<string, number>;

        const failIfFailing = (key: string) => {
            const left = failingWrites.get(key) ?? 0;
            if (left > 0) {
                failingWrites.set(key, left - 1);
                throw new Error('keychain write failed');
            }
        };

        beforeEach(() => {
            storage = new Map();
            failingWrites = new Map();
            (Storage.getItem as jest.Mock).mockImplementation(
                async (key: string) => storage.get(key) ?? null
            );
            (Storage.setItem as jest.Mock).mockImplementation(
                async (key: string, value: string) => {
                    failIfFailing(key);
                    storage.set(key, value);
                    return true;
                }
            );
            (Storage.removeItem as jest.Mock).mockImplementation(
                async (key: string) => {
                    failIfFailing(key);
                    storage.delete(key);
                    return true;
                }
            );
            // CDK keeps its mints across starts
            cdkMints = new Set();
            (CashuDevKit.getMintUrls as jest.Mock).mockImplementation(
                async () => [...cdkMints]
            );
            (CashuDevKit.addMint as jest.Mock).mockImplementation(
                async (url: string) => {
                    cdkMints.add(url);
                }
            );
        });

        // First start with no relay reachable, then the user adds a mint
        const addMintWhileUnreachable = async () => {
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );
            const store = newStore();
            await store.initializeWallets();
            await store.addMint(OTHER_MINT);
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT])
            );
        };

        it('asks the relays again at the next start and keeps the added mint', async () => {
            await addMintWhileUnreachable();

            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            const store = newStore();
            await store.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(CashuDevKit.addMint).toHaveBeenCalledWith(SAVED_MINT);
            expect(store.mintUrls).toEqual([OTHER_MINT, SAVED_MINT]);
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT, SAVED_MINT])
            );
            await store.nostrBackupMints();
            expect((backupMintsToNostr as jest.Mock).mock.calls[0][2]).toEqual([
                OTHER_MINT,
                SAVED_MINT
            ]);
        });

        it('does not publish a backup at the next start while no relay can be reached', async () => {
            await addMintWhileUnreachable();

            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );
            const store = newStore();
            await store.initializeWallets();
            // reported as held back, so the manual backup does not show
            // success
            await expect(store.nostrBackupMints()).resolves.toBe('heldBack');

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(backupMintsToNostr).not.toHaveBeenCalled();
            expect(storage.get(PENDING_KEY)).toEqual('true');
        });

        it('stops asking once a relay has answered', async () => {
            await addMintWhileUnreachable();
            expect(storage.get(PENDING_KEY)).toEqual('true');

            (restoreMintsFromNostr as jest.Mock).mockResolvedValue(null);
            const store = newStore();
            await store.initializeWallets();

            expect(storage.has(PENDING_KEY)).toBe(false);
            expect(store.mintUrls).toEqual([OTHER_MINT]);
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT])
            );

            // a mint added once nothing is owed does not store the key
            await store.addMint(THIRD_MINT);
            expect(storage.has(PENDING_KEY)).toBe(false);

            await newStore().initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
        });

        it('asks the relays again when the pending key could not be stored at the first start', async () => {
            // the write at startup fails, the one before addMint stores the
            // list succeeds
            failingWrites.set(PENDING_KEY, 1);
            await addMintWhileUnreachable();
            expect(storage.get(PENDING_KEY)).toEqual('true');
            // the failed write did not end the start up in the fallback
            expect(console.warn).not.toHaveBeenCalledWith(
                'CDK initialization failed:',
                expect.anything()
            );

            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            const store = newStore();
            await store.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(store.mintUrls).toEqual([OTHER_MINT, SAVED_MINT]);
            await store.nostrBackupMints();
            expect((backupMintsToNostr as jest.Mock).mock.calls[0][2]).toEqual([
                OTHER_MINT,
                SAVED_MINT
            ]);
        });

        it('does not store the mint list while the pending key cannot be stored', async () => {
            failingWrites.set(PENDING_KEY, Infinity);
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );
            const first = newStore();
            await first.initializeWallets();
            await first.addMint(OTHER_MINT);

            expect(first.errorAddingMint).toBe(true);
            expect(storage.has(MINT_URLS_KEY)).toBe(false);
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            // the unset list makes the next start ask
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            const store = newStore();
            await store.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(store.mintUrls).toEqual([SAVED_MINT]);
        });

        it('does not store the mint list when the pending key write returns false', async () => {
            (Storage.setItem as jest.Mock).mockImplementation(
                async (key: string, value: string) => {
                    if (key === PENDING_KEY) {
                        return false;
                    }
                    storage.set(key, value);
                    return true;
                }
            );
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );
            const first = newStore();
            await first.initializeWallets();
            await first.addMint(OTHER_MINT);

            expect(first.errorAddingMint).toBe(true);
            expect(storage.has(PENDING_KEY)).toBe(false);
            expect(storage.has(MINT_URLS_KEY)).toBe(false);
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            // the unset list makes the next start ask
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            const store = newStore();
            await store.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(store.mintUrls).toEqual([SAVED_MINT]);
        });

        it('fails addMint when the pending key stores but the mint list write returns false', async () => {
            (Storage.setItem as jest.Mock).mockImplementation(
                async (key: string, value: string) => {
                    if (key === MINT_URLS_KEY) {
                        return false;
                    }
                    storage.set(key, value);
                    return true;
                }
            );
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );
            const first = newStore();
            await first.initializeWallets();
            await first.addMint(OTHER_MINT);

            expect(first.errorAddingMint).toBe(true);
            expect(first.loading).toBe(false);
            expect(storage.get(PENDING_KEY)).toEqual('true');
            expect(storage.has(MINT_URLS_KEY)).toBe(false);
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });

        it('asks the relays once more when the pending key could not be removed', async () => {
            await addMintWhileUnreachable();

            failingWrites.set(PENDING_KEY, 1);
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            await newStore().initializeWallets();
            expect(storage.get(PENDING_KEY)).toEqual('true');

            const store = newStore();
            await store.initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(3);
            expect(storage.has(PENDING_KEY)).toBe(false);
            expect(store.mintUrls).toEqual([OTHER_MINT, SAVED_MINT]);

            await newStore().initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(3);
        });

        it('keeps the restored mints when the backup time cannot be stored', async () => {
            await addMintWhileUnreachable();

            failingWrites.set('lnd-cashu-nostrMintBackupTimestamp', 1);
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            const store = newStore();
            await store.initializeWallets();

            expect(storage.has('lnd-cashu-nostrMintBackupTimestamp')).toBe(
                false
            );
            expect(store.mintUrls).toEqual([OTHER_MINT, SAVED_MINT]);
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT, SAVED_MINT])
            );
            expect(storage.has(PENDING_KEY)).toBe(false);
            await store.nostrBackupMints();
            expect((backupMintsToNostr as jest.Mock).mock.calls[0][2]).toEqual([
                OTHER_MINT,
                SAVED_MINT
            ]);
        });

        // Another wallet is opened while the relays are asked
        const switchWalletDuringRestore = async (
            nextWalletOwesRestore: boolean,
            settle: (restore: {
                resolve: (value: any) => void;
                reject: (e: any) => void;
            }) => void
        ) => {
            let restore!: {
                resolve: (value: any) => void;
                reject: (e: any) => void;
            };
            (restoreMintsFromNostr as jest.Mock).mockReturnValueOnce(
                new Promise((resolve, reject) => {
                    restore = { resolve, reject };
                })
            );
            const store = newStore();
            const run = store.initializeWallets();
            await untilCalled(restoreMintsFromNostr);
            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            // set by the next wallet's own start
            (store as any).nostrMintRestorePending = nextWalletOwesRestore;
            settle(restore);
            await run;
            return store;
        };

        const nextWalletKeys = () =>
            [...storage.keys()].filter((key) => key.startsWith('lnd2-'));

        it('applies a restore that a relay answered after a wallet switch only to its own wallet', async () => {
            const store = await switchWalletDuringRestore(true, ({ resolve }) =>
                resolve({ mints: [SAVED_MINT], timestamp: 1768435200 })
            );

            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([SAVED_MINT])
            );
            expect(storage.get('lnd-cashu-nostrMintBackupTimestamp')).toEqual(
                '1768435200'
            );
            expect(nextWalletKeys()).toEqual([]);
            expect(CashuDevKit.addMint).not.toHaveBeenCalled();
            expect(store.mintUrls).toEqual([]);
            expect(store.nostrMintBackupTimestamp).toBeUndefined();
            expect((store as any).nostrMintRestorePending).toBe(true);

            // the wallet's next start adds the restored mint to CDK
            await newStore().initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(1);
            expect(CashuDevKit.addMint).toHaveBeenCalledWith(SAVED_MINT);
        });

        it('stores the pending key of a restore that reached no relay after a wallet switch under its own wallet', async () => {
            const store = await switchWalletDuringRestore(false, ({ reject }) =>
                reject(new MintBackupRelaysUnreachableError())
            );

            expect(storage.get(PENDING_KEY)).toEqual('true');
            expect(nextWalletKeys()).toEqual([]);
            expect(store.mintUrls).toEqual([]);
            expect((store as any).nostrMintRestorePending).toBe(false);

            await newStore().initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
        });

        it('applies a backup timestamp after a wallet switch only to its own wallet', async () => {
            const publish = deferred<number>();
            (backupMintsToNostr as jest.Mock).mockReturnValueOnce(
                publish.promise
            );
            const store = newStore();
            store.mintUrls = [OTHER_MINT];
            const run = store.nostrBackupMints();
            await untilCalled(backupMintsToNostr);

            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            store.nostrMintBackupTimestamp = 1000;

            publish.resolve(1768435200);
            await expect(run).resolves.toBe('published');

            expect(storage.get('lnd-cashu-nostrMintBackupTimestamp')).toEqual(
                '1768435200'
            );
            expect(nextWalletKeys()).toEqual([]);
            expect(store.nostrMintBackupTimestamp).toBe(1000);
        });

        it('stores the originating wallet mint list when the wallet switches during the pending key write', async () => {
            const NEXT_WALLET_MINT = 'https://mint.next.example';
            const pendingWrite = deferred<boolean>();
            const defaultSetItem = (
                Storage.setItem as jest.Mock
            ).getMockImplementation()!;
            (Storage.setItem as jest.Mock).mockImplementation(
                async (key: string, value: string) => {
                    if (key === PENDING_KEY) {
                        const ok = await pendingWrite.promise;
                        if (ok) storage.set(key, value);
                        return ok;
                    }
                    return defaultSetItem(key, value);
                }
            );

            const store = newStore();
            store.mintUrls = [OTHER_MINT];
            (store as any).nostrMintRestorePending = true;
            const run = (store as any).storeMintUrls();
            await untilCalled(Storage.setItem);

            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            store.mintUrls = [NEXT_WALLET_MINT];

            pendingWrite.resolve(true);
            await run;

            expect(storage.get(PENDING_KEY)).toEqual('true');
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT])
            );
            expect(nextWalletKeys()).toEqual([]);
        });

        it('stops addMint before selection or backup when the wallet switches during the pending key write', async () => {
            const NEXT_WALLET_MINT = 'https://mint.next.example';
            const pendingWriteStarted = deferred<void>();
            const pendingWrite = deferred<boolean>();
            const defaultSetItem = (
                Storage.setItem as jest.Mock
            ).getMockImplementation()!;
            (Storage.setItem as jest.Mock).mockImplementation(
                async (key: string, value: string) => {
                    if (key === PENDING_KEY) {
                        pendingWriteStarted.resolve();
                        const ok = await pendingWrite.promise;
                        if (ok) storage.set(key, value);
                        return ok;
                    }
                    return defaultSetItem(key, value);
                }
            );
            (CashuDevKit.getMintUrls as jest.Mock).mockResolvedValue([
                OTHER_MINT
            ]);

            const store = newStore();
            store.cdkInitialized = true;
            (store as any).nostrMintRestorePending = true;
            const run = store.addMint(OTHER_MINT);
            await pendingWriteStarted.promise;

            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            expect(store.loading).toBe(false);
            store.mintUrls = [NEXT_WALLET_MINT];
            store.selectedMintUrl = NEXT_WALLET_MINT;
            store.loading = true;

            pendingWrite.resolve(true);
            await run;

            expect(storage.get(PENDING_KEY)).toEqual('true');
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT])
            );
            expect(store.selectedMintUrl).toBe(NEXT_WALLET_MINT);
            expect(store.loading).toBe(true);
            expect(nextWalletKeys()).toEqual([]);
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });

        it('stops removeMint after a wallet switch during the pending key write and cleans up only the originating wallet', async () => {
            const pendingWriteStarted = deferred<void>();
            const pendingWrite = deferred<boolean>();
            const defaultSetItem = (
                Storage.setItem as jest.Mock
            ).getMockImplementation()!;
            (Storage.setItem as jest.Mock).mockImplementation(
                async (key: string, value: string) => {
                    if (key === PENDING_KEY) {
                        pendingWriteStarted.resolve();
                        const ok = await pendingWrite.promise;
                        if (ok) storage.set(key, value);
                        return ok;
                    }
                    return defaultSetItem(key, value);
                }
            );

            storage.set(`lnd==${OTHER_MINT}-counter`, '1');
            storage.set(`lnd==${OTHER_MINT}-proofs`, '[]');
            storage.set(`lnd==${OTHER_MINT}-balance`, '50');
            storage.set(`lnd==${OTHER_MINT}-pubkey`, 'pub-a');
            storage.set(
                'lnd-cashu-pendingRestoreMints',
                JSON.stringify([OTHER_MINT])
            );

            storage.set('lnd2-cashu-selectedMintUrl', OTHER_MINT);
            storage.set(
                'lnd2-cashu-selectedMintUrls',
                JSON.stringify([OTHER_MINT])
            );
            storage.set(
                'lnd2-cashu-multiMintSelectedUrls',
                JSON.stringify([OTHER_MINT])
            );
            storage.set(`lnd2==${OTHER_MINT}-counter`, '2');
            storage.set(`lnd2==${OTHER_MINT}-proofs`, '["p"]');
            storage.set(`lnd2==${OTHER_MINT}-balance`, '100');
            storage.set(`lnd2==${OTHER_MINT}-pubkey`, 'pub-b');
            storage.set(
                'lnd2-cashu-pendingRestoreMints',
                JSON.stringify([OTHER_MINT])
            );

            const store = newStore();
            const calculateTotalBalance = jest
                .spyOn(store, 'calculateTotalBalance')
                .mockResolvedValue(0);
            store.mintUrls = [OTHER_MINT];
            store.selectedMintUrl = OTHER_MINT;
            store.selectedMintUrls = [OTHER_MINT];
            store.multiMintSelectedUrls = [OTHER_MINT];
            (store as any).nostrMintRestorePending = true;

            const run = store.removeMint(OTHER_MINT);
            await pendingWriteStarted.promise;

            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            expect(store.loading).toBe(false);
            store.mintUrls = [OTHER_MINT];
            store.selectedMintUrl = OTHER_MINT;
            store.selectedMintUrls = [OTHER_MINT];
            store.multiMintSelectedUrls = [OTHER_MINT];
            store.loading = true;

            pendingWrite.resolve(true);
            await run;

            expect(storage.get(PENDING_KEY)).toEqual('true');
            expect(storage.get(MINT_URLS_KEY)).toEqual(JSON.stringify([]));
            expect(storage.has(`lnd==${OTHER_MINT}-counter`)).toBe(false);
            expect(storage.has(`lnd==${OTHER_MINT}-proofs`)).toBe(false);
            expect(storage.has(`lnd==${OTHER_MINT}-balance`)).toBe(false);
            expect(storage.has(`lnd==${OTHER_MINT}-pubkey`)).toBe(false);
            expect(storage.has('lnd-cashu-pendingRestoreMints')).toBe(false);

            expect(store.selectedMintUrl).toBe(OTHER_MINT);
            expect(store.selectedMintUrls).toEqual([OTHER_MINT]);
            expect(store.multiMintSelectedUrls).toEqual([OTHER_MINT]);
            expect(store.loading).toBe(true);
            expect(storage.get('lnd2-cashu-selectedMintUrl')).toBe(OTHER_MINT);
            expect(storage.get('lnd2-cashu-selectedMintUrls')).toBe(
                JSON.stringify([OTHER_MINT])
            );
            expect(storage.get('lnd2-cashu-multiMintSelectedUrls')).toBe(
                JSON.stringify([OTHER_MINT])
            );
            expect(storage.get(`lnd2==${OTHER_MINT}-counter`)).toBe('2');
            expect(storage.get(`lnd2==${OTHER_MINT}-proofs`)).toBe('["p"]');
            expect(storage.get(`lnd2==${OTHER_MINT}-balance`)).toBe('100');
            expect(storage.get(`lnd2==${OTHER_MINT}-pubkey`)).toBe('pub-b');
            expect(storage.get('lnd2-cashu-pendingRestoreMints')).toBe(
                JSON.stringify([OTHER_MINT])
            );
            expect(calculateTotalBalance).not.toHaveBeenCalled();
            expect(backupMintsToNostr).not.toHaveBeenCalled();
        });

        // Another wallet is opened while the first restored mint is added
        // to CDK (step 'addMint') or restored (step 'restore'). Each wallet
        // has its own CDK database, and CDK calls go to the one open when
        // they are made
        const switchWalletDuringMintRestore = async (
            step: 'addMint' | 'restore'
        ) => {
            const RESTORE_PENDING_KEY = 'lnd-cashu-pendingRestoreMints';
            const NEXT_WALLET_MINT = 'https://mint.next.example';
            const cdk: Record<string, Set<string>> = {
                lnd: new Set(),
                lnd2: new Set()
            };
            let open = 'lnd';
            let held: (() => void) | undefined;
            const hold = () =>
                new Promise<void>((resolve) => {
                    held = resolve;
                });
            (CashuDevKit.getMintUrls as jest.Mock).mockImplementation(
                async () => [...cdk[open]]
            );
            (CashuDevKit.addMint as jest.Mock).mockImplementation(
                async (url: string) => {
                    const wallet = open;
                    if (step === 'addMint' && !held) await hold();
                    cdk[wallet].add(url);
                }
            );
            (CashuDevKit.restore as jest.Mock).mockImplementation(async () => {
                if (step === 'restore' && !held) await hold();
                return 0;
            });
            (restoreMintsFromNostr as jest.Mock).mockResolvedValueOnce({
                mints: [SAVED_MINT, OTHER_MINT],
                timestamp: 1768435200
            });

            const store = newStore();
            const run = store.initializeWallets();
            await untilCalled((CashuDevKit as any)[step]);
            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            // the next wallet's start opened its CDK and set its state
            open = 'lnd2';
            store.mintUrls = [NEXT_WALLET_MINT];
            (store as any).nostrMintRestorePending = true;
            held!();
            await run;

            expect(cdk.lnd).toEqual(new Set([SAVED_MINT]));
            expect(cdk.lnd2).toEqual(new Set());
            expect(store.mintUrls).toEqual([NEXT_WALLET_MINT]);
            expect((store as any).nostrMintRestorePending).toBe(true);
            expect(nextWalletKeys()).toEqual([]);
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([SAVED_MINT, OTHER_MINT])
            );
            expect(storage.get(RESTORE_PENDING_KEY)).toEqual(
                JSON.stringify([SAVED_MINT])
            );

            // the wallet's next start restores both mints
            open = 'lnd';
            (CashuDevKit.restore as jest.Mock).mockClear();
            const next = newStore();
            await next.initializeWallets();
            await (next as any).pendingRestoreRetry;
            expect(
                (CashuDevKit.restore as jest.Mock).mock.calls
                    .map(([url]) => url)
                    .sort()
            ).toEqual([OTHER_MINT, SAVED_MINT].sort());
            expect(next.mintUrls).toEqual([SAVED_MINT, OTHER_MINT]);
            expect(storage.has(RESTORE_PENDING_KEY)).toBe(false);
        };

        it('stops adding the restored mints when the wallet changes while one is restored', async () => {
            await switchWalletDuringMintRestore('restore');
        });

        it('keeps the restore of a mint owed when the wallet changes while CDK adds it', async () => {
            await switchWalletDuringMintRestore('addMint');
        });

        it('stops before writing the mint list when the wallet changes during balance sync', async () => {
            const NEXT_WALLET_MINT = 'https://mint.next.example';
            const sync = deferred<void>();
            failingWrites.set(PENDING_KEY, 1);
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );

            const store = newStore();
            (store as any).syncCDKBalances = jest.fn(() => sync.promise);
            const run = store.initializeWallets();
            await untilCalled((store as any).syncCDKBalances);

            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            store.mintUrls = [NEXT_WALLET_MINT];
            store.selectedMintUrl = NEXT_WALLET_MINT;

            sync.resolve(undefined);
            await run;

            expect(storage.has(MINT_URLS_KEY)).toBe(false);
            expect(storage.has('lnd-cashu-selectedMintUrls')).toBe(false);
            expect(nextWalletKeys()).toEqual([]);
            expect(store.mintUrls).toEqual([NEXT_WALLET_MINT]);
            expect(store.selectedMintUrl).toEqual(NEXT_WALLET_MINT);

            // the unset list makes the wallet's next start ask the relays again
            (restoreMintsFromNostr as jest.Mock).mockResolvedValueOnce({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            const next = newStore();
            await next.initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(next.mintUrls).toEqual([SAVED_MINT]);
        });

        it('does not overwrite the next wallet state when initialization throws after a wallet switch', async () => {
            const NEXT_WALLET_MINT = 'https://mint.next.example';
            const sync = deferred<void>();
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );

            const store = newStore();
            (store as any).syncCDKBalances = jest.fn(() => sync.promise);
            const run = store.initializeWallets();
            await untilCalled((store as any).syncCDKBalances);

            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            store.mintUrls = [NEXT_WALLET_MINT];
            (store as any).nostrMintRestorePending = false;

            sync.reject(new Error('sync failed'));
            await run;

            expect(store.mintUrls).toEqual([NEXT_WALLET_MINT]);
            expect((store as any).nostrMintRestorePending).toBe(false);
            expect(storage.has(MINT_URLS_KEY)).toBe(false);
            expect(storage.has('lnd-cashu-selectedMintUrls')).toBe(false);
            expect(nextWalletKeys()).toEqual([]);
        });

        it('does not clear the next wallet backup guard when the wallet switches during initial storage reads', async () => {
            storage.set(MINT_URLS_KEY, JSON.stringify([OTHER_MINT]));
            storage.set('lnd-cashu-selectedMintUrl', OTHER_MINT);
            const pendingRead = deferred<string | null>();
            const defaultGetItem = (
                Storage.getItem as jest.Mock
            ).getMockImplementation()!;
            (Storage.getItem as jest.Mock).mockImplementation(
                async (key: string) => {
                    if (key === PENDING_KEY) {
                        return pendingRead.promise;
                    }
                    return defaultGetItem(key);
                }
            );
            (restoreMintsFromNostr as jest.Mock).mockRejectedValueOnce(
                new MintBackupRelaysUnreachableError()
            );

            const store = newStore();
            const firstRun = store.initializeWallets();
            await untilCalled(Storage.getItem);

            // Switch to wallet B whose relays are unreachable
            (store as any).settingsStore.lndDir = 'lnd2';
            store.reset();
            await store.initializeWallets();
            await expect(store.nostrBackupMints()).resolves.toBe('heldBack');

            // Wallet A's delayed read resolves with no restore pending
            pendingRead.resolve(null);
            await firstRun;

            await expect(store.nostrBackupMints()).resolves.toBe('heldBack');
            expect(backupMintsToNostr).not.toHaveBeenCalled();
            expect(store.selectedMintUrl).toEqual('');
            expect(store.initializing).toBe(false);
            expect(store.loadingMsg).toBeUndefined();
        });

        it('stops before loading the seed when the pending key cannot be read', async () => {
            await addMintWhileUnreachable();
            storage.set(
                'lnd-cashu-seed-phrase',
                JSON.stringify(Array(12).fill('abandon'))
            );

            (Storage.getItem as jest.Mock).mockImplementation(
                async (key: string) => {
                    if (key === PENDING_KEY) {
                        throw new Error('keychain read failed');
                    }
                    return storage.get(key) ?? null;
                }
            );
            const store = newStore();
            await expect(store.initializeWallets()).rejects.toThrow(
                'keychain read failed'
            );

            expect(store.initializing).toBe(false);
            expect(store.loadingMsg).toBeUndefined();
            // getNostrBackupSeed has nothing to derive from, so no backup
            // can be published
            expect((store as any).seedPhrase).toBeUndefined();
            expect((store as any).seed).toBeUndefined();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(1);
            expect(storage.get(PENDING_KEY)).toEqual('true');
        });

        // getNostrBackupSeed returns null rather than throwing when there
        // is no seed; this covers any other error the restore throws
        it('keeps asking when the restore throws an error other than no relay answering', async () => {
            await addMintWhileUnreachable();

            const store = newStore();
            (store as any).getNostrBackupSeed.mockImplementationOnce(() => {
                throw new Error('seed read failed');
            });
            await store.initializeWallets();
            expect(storage.get(PENDING_KEY)).toEqual('true');
            await expect(store.nostrBackupMints()).resolves.toBe('heldBack');
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            (restoreMintsFromNostr as jest.Mock).mockResolvedValue(null);
            await newStore().initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
        });

        it('keeps backups held back and retries when a fresh restore throws an unexpected error', async () => {
            const first = newStore();
            (first as any).getNostrBackupSeed.mockImplementationOnce(() => {
                throw new Error('seed read failed');
            });
            await first.initializeWallets();

            expect(restoreMintsFromNostr).not.toHaveBeenCalled();
            expect(storage.has(MINT_URLS_KEY)).toBe(false);
            expect(storage.get(PENDING_KEY)).toEqual('true');
            await expect(first.nostrBackupMints()).resolves.toBe('heldBack');
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });
            const next = newStore();
            await next.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(1);
            expect(storage.has(PENDING_KEY)).toBe(false);
            expect(next.mintUrls).toEqual([SAVED_MINT]);
            await expect(next.nostrBackupMints()).resolves.toBe('published');
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
        });

        it('keeps backups held back and retries when storing the restored mint list throws', async () => {
            failingWrites.set(MINT_URLS_KEY, 1);
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });

            const first = newStore();
            await first.initializeWallets();

            expect(storage.has(MINT_URLS_KEY)).toBe(false);
            expect(storage.get(PENDING_KEY)).toEqual('true');
            await expect(first.nostrBackupMints()).resolves.toBe('heldBack');
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            const next = newStore();
            await next.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(2);
            expect(storage.has(PENDING_KEY)).toBe(false);
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([SAVED_MINT])
            );
            await expect(next.nostrBackupMints()).resolves.toBe('published');
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
        });

        it('keeps backups held back and retries when storing the restored mint list returns false', async () => {
            await addMintWhileUnreachable();

            let refuseMintListWrite = true;
            const defaultSetItem = (
                Storage.setItem as jest.Mock
            ).getMockImplementation()!;
            (Storage.setItem as jest.Mock).mockImplementation(
                async (key: string, value: string) => {
                    if (key === MINT_URLS_KEY && refuseMintListWrite) {
                        return false;
                    }
                    return defaultSetItem(key, value);
                }
            );
            (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
                mints: [SAVED_MINT],
                timestamp: 1768435200
            });

            const first = newStore();
            await first.initializeWallets();

            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT])
            );
            expect(storage.get(PENDING_KEY)).toEqual('true');
            await expect(first.nostrBackupMints()).resolves.toBe('heldBack');
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            refuseMintListWrite = false;
            const next = newStore();
            await next.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(3);
            expect(storage.has(PENDING_KEY)).toBe(false);
            expect(storage.get(MINT_URLS_KEY)).toEqual(
                JSON.stringify([OTHER_MINT, SAVED_MINT])
            );
            expect(next.mintUrls).toEqual([OTHER_MINT, SAVED_MINT]);
            await expect(next.nostrBackupMints()).resolves.toBe('published');
            expect(backupMintsToNostr).toHaveBeenCalledTimes(1);
        });

        // Cannot happen in the app: the restore runs only after
        // initializeCDK returned true, which needs a seed phrase (stored,
        // derived from the node seed, recovered or generated). This pins
        // what the restore does with a null result that asked no relay
        it('stops asking when there is no seed at the next start', async () => {
            await addMintWhileUnreachable();

            const store = newStore();
            (store as any).getNostrBackupSeed = jest.fn(() => null);
            await store.initializeWallets();

            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(1);
            expect(storage.has(PENDING_KEY)).toBe(false);
            expect(store.mintUrls).toEqual([OTHER_MINT]);
            await expect(store.nostrBackupMints()).resolves.toBe('noSeed');
            expect(backupMintsToNostr).not.toHaveBeenCalled();

            // the mint list is stored and the key is gone, so a later start
            // with the seed does not ask either
            await newStore().initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(1);
        });

        it('is forgotten when the Cashu data is deleted', async () => {
            await addMintWhileUnreachable();
            expect(storage.get(PENDING_KEY)).toEqual('true');

            const store = newStore();
            // No empty backup publish, so no 10 s race timer
            (store as any).getNostrBackupSeed = jest.fn(() => null);
            await store.deleteCashuData();

            expect(storage.has(PENDING_KEY)).toBe(false);
            await newStore().initializeWallets();
            expect(restoreMintsFromNostr).toHaveBeenCalledTimes(1);
        });
    });
});
