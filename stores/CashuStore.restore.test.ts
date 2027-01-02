const mockStorage = new Map<string, string>();
const mockCdkMints: string[] = [];

jest.mock('./Stores', () => ({
    activityStore: {},
    connectivityStore: {
        isOffline: false,
        start: jest.fn(),
        stop: jest.fn(),
        onReconnect: jest.fn()
    }
}));
jest.mock('./SettingsStore', () => ({ DEFAULT_NOSTR_RELAYS: [] }));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('@nostr-dev-kit/ndk', () => ({
    __esModule: true,
    default: jest.fn()
}));
jest.mock('../utils/NostrUtils', () => ({}));
jest.mock('../utils/NostrMintBackup', () => ({
    deriveMintBackupKeypair: jest.fn(() => ({
        privateKeyHex: 'priv',
        publicKeyHex: 'pub'
    })),
    backupMintsToNostr: jest.fn().mockResolvedValue(1),
    restoreMintsFromNostr: jest.fn()
}));
jest.mock('../utils/MigrationUtils', () => ({
    migrateLegacyCashuKeysToNodeDir: jest.fn().mockResolvedValue(undefined),
    migrateCashuSeedVersion: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/ThemeUtils', () => ({}));
jest.mock('../utils/LocaleUtils', () => ({ localeString: (s: string) => s }));
jest.mock('../NavigationService', () => ({}));
jest.mock('../cashu-cdk', () => ({
    isAvailable: jest.fn(() => true),
    initializeWallet: jest.fn().mockResolvedValue(undefined),
    addMint: jest.fn(async (mintUrl: string) => {
        if (!mockCdkMints.includes(mintUrl)) mockCdkMints.push(mintUrl);
    }),
    removeMint: jest.fn(async (mintUrl: string) => {
        mockCdkMints.splice(mockCdkMints.indexOf(mintUrl), 1);
    }),
    getMintUrls: jest.fn(async () => [...mockCdkMints]),
    restore: jest.fn(),
    restoreFromSeed: jest.fn(),
    receive: jest.fn().mockResolvedValue(100),
    send: jest.fn(),
    melt: jest.fn(),
    getMintBalance: jest.fn().mockResolvedValue(100),
    recoverIncompleteSagas: jest.fn().mockResolvedValue(null),
    getBalances: jest.fn().mockResolvedValue({}),
    getTotalBalance: jest.fn().mockResolvedValue(0),
    fetchMintInfo: jest.fn().mockResolvedValue(null),
    listTransactions: jest.fn().mockResolvedValue([])
}));
jest.mock('../storage', () => ({
    getItem: jest.fn(async (key: string) => mockStorage.get(key) ?? false),
    setItem: jest.fn(async (key: string, value: any) => {
        mockStorage.set(
            key,
            typeof value === 'string' ? value : JSON.stringify(value)
        );
        return true;
    }),
    removeItem: jest.fn(async (key: string) => {
        mockStorage.delete(key);
        return true;
    }),
    getRawItem: jest.fn().mockResolvedValue(null),
    removeRawItem: jest.fn().mockResolvedValue(undefined),
    KEY_PREFIX: 'zeus:'
}));

import CashuStore from './CashuStore';
import CashuDevKit from '../cashu-cdk';
import {
    backupMintsToNostr,
    restoreMintsFromNostr
} from '../utils/NostrMintBackup';

// BIP-39 zero-entropy test vector, never a real wallet
const words = `${'abandon '.repeat(11)}about`.split(' ');
const mintUrl = 'https://mint.example';
const otherMintUrl = 'https://other.example';
const pendingKey = 'lnd-cashu-pendingRestoreMints';
const unreachable = new Error('Http transport error');

// Cached info keeps fetchMintInfo from leaving its timeout timer behind
const cacheMintInfos = (store: CashuStore) => {
    store.mintInfos = { [mintUrl]: {} as any, [otherMintUrl]: {} as any };
};

// A seed-recovered embedded LND wallet
const createStore = () => {
    const store = new CashuStore(
        { implementation: 'embedded-lnd', seedPhrase: words } as any,
        {} as any,
        { channels: [] } as any,
        { checkAndTriggerRatingModal: jest.fn() } as any
    );
    store.reset();
    cacheMintInfos(store);
    return store;
};

// Starts the app and waits for the background restore retries too
const startApp = async () => {
    const store = createStore();
    await store.initializeWallets();
    await retryOf(store);
    return store;
};

const retryOf = (store: CashuStore): Promise<void> | undefined =>
    (store as any).pendingRestoreRetry;

const restoredMints = () =>
    (CashuDevKit.restore as jest.Mock).mock.calls.map(([url]) => url);

// A mint left in CDK by an interrupted restore on an earlier start
const seedPendingMints = (...urls: string[]) => {
    mockStorage.set('lnd-cashu-mintUrls', JSON.stringify(urls));
    mockStorage.set(pendingKey, JSON.stringify(urls));
    mockCdkMints.push(...urls);
};

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((r) => (resolve = r));
    return { promise, resolve };
};

// Resolves to whether the promise settled within the time limit
const settlesWithin = (promise: Promise<unknown>, ms = 200) =>
    Promise.race([
        promise.then(() => true),
        new Promise<boolean>((r) => setTimeout(() => r(false), ms))
    ]);

const flush = () => new Promise((r) => setTimeout(r, 0));

describe('CashuStore: ecash restore after seed recovery', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockStorage.clear();
        mockCdkMints.length = 0;
        (CashuDevKit.restore as jest.Mock).mockReset().mockResolvedValue(0);
        (CashuDevKit.restoreFromSeed as jest.Mock)
            .mockReset()
            .mockResolvedValue(0);
        (CashuDevKit.getBalances as jest.Mock)
            .mockReset()
            .mockResolvedValue({});
        (CashuDevKit.getTotalBalance as jest.Mock)
            .mockReset()
            .mockResolvedValue(0);
        (restoreMintsFromNostr as jest.Mock).mockReset().mockResolvedValue({
            mints: [mintUrl],
            timestamp: 1
        });
        jest.spyOn(console, 'log').mockImplementation(() => {});
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('restores a recovered mint once when the restore succeeds', async () => {
        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(mockStorage.has(pendingKey)).toBe(false);

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
    });

    it('retries a failed restore on later starts until it succeeds', async () => {
        (CashuDevKit.restore as jest.Mock)
            .mockRejectedValueOnce(unreachable)
            .mockRejectedValueOnce(unreachable);

        // CDK lists the mint after the failed attempt, as the native
        // library does once the mint's keysets were fetched
        const store = await startApp();
        expect(store.mintUrls).toEqual([mintUrl]);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(2);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(3);
        expect(mockStorage.has(pendingKey)).toBe(false);

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(3);
    });

    it('records the restore as pending while it runs', async () => {
        let pendingDuringRestore;
        (CashuDevKit.restore as jest.Mock).mockImplementationOnce(async () => {
            pendingDuringRestore = mockStorage.get(pendingKey);
            return 0;
        });

        await startApp();
        expect(pendingDuringRestore).toBe(JSON.stringify([mintUrl]));
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('retries only the mint whose restore failed', async () => {
        (restoreMintsFromNostr as jest.Mock).mockResolvedValue({
            mints: [mintUrl, otherMintUrl],
            timestamp: 1
        });
        (CashuDevKit.restore as jest.Mock).mockImplementation(
            async (url: string) => {
                if (url === otherMintUrl) throw unreachable;
                return 0;
            }
        );

        await startApp();
        expect(mockStorage.get(pendingKey)).toBe(
            JSON.stringify([otherMintUrl])
        );

        (CashuDevKit.restore as jest.Mock).mockClear();
        await startApp();
        expect(restoredMints()).toEqual([otherMintUrl]);
    });

    it('does not restore mints already in CDK without a pending restore', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        mockCdkMints.push(mintUrl);

        await startApp();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
    });

    it('forgets the pending restore of a removed mint', async () => {
        (CashuDevKit.restore as jest.Mock).mockRejectedValueOnce(unreachable);

        const store = await startApp();
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await store.removeMint(mintUrl);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('keeps a mint pending when its v1 restore fails', async () => {
        // An embedded LND wallet, whose ecash may predate the v2 seed
        mockStorage.set('lnd-cashu-original-seed-version', 'v1');
        (CashuDevKit.restoreFromSeed as jest.Mock).mockRejectedValueOnce(
            unreachable
        );

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restoreFromSeed).toHaveBeenCalledTimes(2);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(2);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('removes the pending restore list with the rest of the cashu data', async () => {
        (CashuDevKit.restore as jest.Mock).mockRejectedValueOnce(unreachable);

        const store = await startApp();
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        jest.spyOn(store, 'getNostrBackupSeed').mockReturnValue(null);
        await store.deleteCashuData();
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('does not wait for a pending restore retry to finish', async () => {
        seedPendingMints(mintUrl);
        (CashuDevKit.restore as jest.Mock).mockImplementation(
            () => new Promise(() => {})
        );

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(store.initializing).toBe(false);
        expect(store.mintUrls).toEqual([mintUrl]);
        expect(store.selectedMintUrl).toBe(mintUrl);
        expect(restoredMints()).toEqual([mintUrl]);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));
    });

    it('updates the balance and clears the pending entry when a background retry succeeds', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(store.totalBalanceSats).toBe(0);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        (CashuDevKit.getBalances as jest.Mock).mockResolvedValue({
            [mintUrl]: 21
        });
        (CashuDevKit.getTotalBalance as jest.Mock).mockResolvedValue(21);
        restore.resolve(21);
        await retryOf(store);

        expect(store.totalBalanceSats).toBe(21);
        expect(store.mintBalances).toEqual({ [mintUrl]: 21 });
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('drops a background retry that finishes after reset', async () => {
        seedPendingMints(mintUrl, otherMintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        const retry = retryOf(store);
        store.reset();

        (CashuDevKit.getBalances as jest.Mock).mockResolvedValue({
            [mintUrl]: 21
        });
        (CashuDevKit.getTotalBalance as jest.Mock).mockResolvedValue(21);
        restore.resolve(21);
        await retry;

        // The second mint is not attempted and nothing is written back
        expect(restoredMints()).toEqual([mintUrl]);
        expect(store.totalBalanceSats).toBe(0);
        expect(store.mintBalances).toEqual({});
        expect(mockStorage.get(pendingKey)).toBe(
            JSON.stringify([mintUrl, otherMintUrl])
        );
    });

    it('does not start a second retry while one is running', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(restoredMints()).toEqual([mintUrl]);

        restore.resolve(0);
        await retryOf(store);
        expect(restoredMints()).toEqual([mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('retries again on a later start in the same session', async () => {
        seedPendingMints(mintUrl);
        (CashuDevKit.restore as jest.Mock).mockRejectedValueOnce(unreachable);

        const store = createStore();
        await store.initializeWallets();
        await retryOf(store);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await store.initializeWallets();
        await retryOf(store);
        expect(restoredMints()).toEqual([mintUrl, mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('waits for a retry from before reset before retrying again', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        store.reset();
        cacheMintInfos(store);
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(restoredMints()).toEqual([mintUrl]);

        restore.resolve(0);
        await retryOf(store);
        expect(restoredMints()).toEqual([mintUrl, mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('keeps the next retry in place when a retry from before reset ends', async () => {
        seedPendingMints(mintUrl);
        const staleRestore = deferred<number>();
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock)
            .mockReturnValueOnce(staleRestore.promise)
            .mockReturnValueOnce(restore.promise);
        (CashuDevKit.send as jest.Mock).mockResolvedValue({ encoded: 'token' });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        store.reset();
        cacheMintInfos(store);
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        staleRestore.resolve(0);
        await flush();
        expect(restoredMints()).toEqual([mintUrl, mintUrl]);

        // The new retry is still restoring the mint, so a send waits for it
        const send = store.sendTokenCDK(mintUrl, 10);
        expect(await settlesWithin(send)).toBe(false);

        restore.resolve(0);
        await send;
        expect(CashuDevKit.send).toHaveBeenCalledTimes(1);
    });

    it('does not mark a mint added for the next wallet when reset stops the retry', async () => {
        seedPendingMints(mintUrl);
        const addMint = deferred<void>();
        (CashuDevKit.addMint as jest.Mock).mockReturnValueOnce(addMint.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);
        const retry = retryOf(store);

        // The addMint reached the previous wallet's CDK database, so the
        // next wallet must still add the mint itself
        store.reset();
        addMint.resolve();
        await retry;
        expect((store as any).addedMintsCache.has(mintUrl)).toBe(false);
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
    });

    it('skips a mint that is removed before the retry reaches it', async () => {
        seedPendingMints(mintUrl, otherMintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(restoredMints()).toEqual([mintUrl]);

        const removal = store.removeMint(otherMintUrl);
        restore.resolve(0);
        await removal;
        await retryOf(store);

        expect(restoredMints()).toEqual([mintUrl]);
        expect(CashuDevKit.addMint).not.toHaveBeenCalledWith(otherMintUrl);
        expect(mockCdkMints).toEqual([mintUrl]);
        expect(store.mintUrls).toEqual([mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('removes a mint only after its running restore retry stops', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        // A CDK call the retry makes after the removal would add the mint
        // back, so the removal waits for the restore to return
        const removal = store.removeMint(mintUrl);
        expect(await settlesWithin(removal)).toBe(false);
        expect(CashuDevKit.removeMint).not.toHaveBeenCalled();

        restore.resolve(21);
        await removal;
        await retryOf(store);

        expect(CashuDevKit.removeMint).toHaveBeenCalledWith(mintUrl);
        expect(mockCdkMints).toEqual([]);
        expect(store.mintUrls).toEqual([]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe('[]');
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('does not restore a mint that is removed while the retry adds it', async () => {
        seedPendingMints(mintUrl);
        const addMint = deferred<void>();
        (CashuDevKit.addMint as jest.Mock).mockReturnValueOnce(addMint.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);

        const removal = store.removeMint(mintUrl);
        addMint.resolve();
        await removal;
        await retryOf(store);

        expect(CashuDevKit.restore).not.toHaveBeenCalled();
        expect(mockCdkMints).toEqual([]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('drops the balance sync of a retry when reset runs during it', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();
        const retry = retryOf(store);

        const balances = deferred<Record<string, number>>();
        (CashuDevKit.getBalances as jest.Mock).mockReturnValueOnce(
            balances.promise
        );
        (CashuDevKit.getTotalBalance as jest.Mock).mockResolvedValue(21);
        restore.resolve(21);
        await flush();
        expect(CashuDevKit.getBalances).toHaveBeenCalled();

        store.reset();
        balances.resolve({ [mintUrl]: 21 });
        await retry;

        expect(store.totalBalanceSats).toBe(0);
        expect(store.mintBalances).toEqual({});
    });

    it('sends from a mint only after its restore retry finishes', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);
        (CashuDevKit.send as jest.Mock).mockResolvedValue({ encoded: 'token' });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        // Proofs the send stores while CDK writes a restored batch could
        // be written back as unspent
        const send = store.sendTokenCDK(mintUrl, 10);
        expect(await settlesWithin(send)).toBe(false);
        expect(CashuDevKit.send).not.toHaveBeenCalled();

        restore.resolve(0);
        await send;
        expect(CashuDevKit.send).toHaveBeenCalledTimes(1);
    });

    it('melts from a mint only after its restore retry finishes', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({ state: 'PAID' });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        const melt = (store as any).trackAndMelt({ mintUrl, quote: 'q1' });
        expect(await settlesWithin(melt)).toBe(false);
        expect(CashuDevKit.melt).not.toHaveBeenCalled();

        restore.resolve(0);
        await melt;
        expect(CashuDevKit.melt).toHaveBeenCalledWith(mintUrl, 'q1');
    });

    it('starts the melt timeout of a payment after the restore retry of its mint', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({
            state: 'PAID',
            preimage: 'preimage',
            fee_paid: 0
        });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        // The timeout would count a long retry as the mint taking long to
        // settle the melt, and report a payment in flight that has not
        // been sent
        const meltInTime = jest.spyOn(store as any, 'meltInTime');
        const payment = store.payLnInvoiceFromEcash({
            plan: {
                paymentRequest: 'lnbc1',
                payReq: { payment_hash: 'hash', getRequestAmount: 10 },
                meltQuote: {
                    quote: 'q1',
                    amount: 10,
                    fee_reserve: 1,
                    expiry: 0
                },
                mintUrl,
                feeEstimate: 1
            } as any
        });
        expect(await settlesWithin(payment)).toBe(false);
        expect(meltInTime).not.toHaveBeenCalled();

        restore.resolve(0);
        await payment;
        expect(meltInTime).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.melt).toHaveBeenCalledWith(mintUrl, 'q1');
        expect(store.paymentSuccess).toBe(true);
    });

    it('does not hold a send from a mint that is not being retried', async () => {
        seedPendingMints(mintUrl);
        mockCdkMints.push(otherMintUrl);
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(
            new Promise(() => {})
        );
        (CashuDevKit.send as jest.Mock).mockResolvedValue({ encoded: 'token' });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        expect(await settlesWithin(store.sendTokenCDK(otherMintUrl, 10))).toBe(
            true
        );
    });

    it('aborts send, remove and melt if the wallet switches during the restore retry', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);
        (CashuDevKit.send as jest.Mock).mockResolvedValue({ encoded: 'token' });
        (CashuDevKit.melt as jest.Mock).mockResolvedValue({ state: 'PAID' });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        const send = store.sendTokenCDK(mintUrl, 10);
        const removal = store.removeMint(mintUrl);
        const melt = (store as any).trackAndMelt({ mintUrl, quote: 'q1' });
        expect(await settlesWithin(send)).toBe(false);

        store.reset();
        (store as any).settingsStore.lndDir = 'lnd-other';
        mockStorage.set('lnd-other-cashu-mintUrls', JSON.stringify([mintUrl]));
        cacheMintInfos(store);
        await store.initializeWallets();

        restore.resolve(0);
        await expect(send).rejects.toThrow('Wallet changed');
        await expect(removal).rejects.toThrow('Wallet changed');
        await expect(melt).rejects.toThrow('Wallet changed');
        await retryOf(store);

        expect(CashuDevKit.send).not.toHaveBeenCalled();
        expect(CashuDevKit.removeMint).not.toHaveBeenCalled();
        expect(CashuDevKit.melt).not.toHaveBeenCalled();
        expect(mockStorage.get('lnd-other-cashu-mintUrls')).toBe(
            JSON.stringify([mintUrl])
        );
    });

    it('aborts a waiting send when reset runs before the restore retry finishes', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);
        (CashuDevKit.send as jest.Mock).mockResolvedValue({ encoded: 'token' });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        const send = store.sendTokenCDK(mintUrl, 10);
        expect(await settlesWithin(send)).toBe(false);

        store.reset();
        restore.resolve(0);
        await expect(send).rejects.toThrow('Wallet changed');
        expect(CashuDevKit.send).not.toHaveBeenCalled();
    });

    it('aborts a waiting send when the selected wallet dir changes before reset', async () => {
        seedPendingMints(mintUrl);
        const restore = deferred<number>();
        (CashuDevKit.restore as jest.Mock).mockReturnValueOnce(restore.promise);
        (CashuDevKit.send as jest.Mock).mockResolvedValue({ encoded: 'token' });

        const store = createStore();
        expect(await settlesWithin(store.initializeWallets())).toBe(true);
        await flush();

        const send = store.sendTokenCDK(mintUrl, 10);
        expect(await settlesWithin(send)).toBe(false);

        (store as any).settingsStore.lndDir = 'lnd-other';
        restore.resolve(0);
        await expect(send).rejects.toThrow('Wallet changed');
        expect(CashuDevKit.send).not.toHaveBeenCalled();
    });

    it('keeps every entry when pending list updates overlap', async () => {
        const store = createStore();
        const setRestorePending = (url: string, pending: boolean) =>
            (store as any).setRestorePending(url, pending, 'lnd');

        await Promise.all([
            setRestorePending(mintUrl, true),
            setRestorePending(otherMintUrl, true)
        ]);
        expect(mockStorage.get(pendingKey)).toBe(
            JSON.stringify([mintUrl, otherMintUrl])
        );

        await Promise.all([
            setRestorePending(mintUrl, false),
            setRestorePending(otherMintUrl, false)
        ]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('keeps the existing pending list when a read fails during an update', async () => {
        mockStorage.set(pendingKey, JSON.stringify([mintUrl]));
        const store = createStore();
        const setRestorePending = (url: string, pending: boolean) =>
            (store as any).setRestorePending(url, pending, 'lnd');
        const Storage = jest.requireMock('../storage');
        Storage.getItem.mockRejectedValueOnce(new Error('keychain locked'));

        await expect(setRestorePending(otherMintUrl, true)).rejects.toThrow(
            'keychain locked'
        );
        expect(Storage.setItem).not.toHaveBeenCalled();
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        // A later update still runs and preserves the original entry
        await setRestorePending(otherMintUrl, true);
        expect(mockStorage.get(pendingKey)).toBe(
            JSON.stringify([mintUrl, otherMintUrl])
        );
    });

    it('overwrites a corrupt pending list on update', async () => {
        mockStorage.set(pendingKey, 'not json');
        const store = createStore();
        await (store as any).setRestorePending(mintUrl, true, 'lnd');
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));
    });

    it('applies later pending list updates after a failed write', async () => {
        const store = createStore();
        const setRestorePending = (url: string, pending: boolean) =>
            (store as any).setRestorePending(url, pending, 'lnd');
        const Storage = jest.requireMock('../storage');
        Storage.setItem.mockRejectedValueOnce(new Error('keychain'));

        const first = setRestorePending(mintUrl, true);
        const second = setRestorePending(otherMintUrl, true);
        await expect(first).rejects.toThrow('keychain');
        await second;
        expect(mockStorage.get(pendingKey)).toBe(
            JSON.stringify([otherMintUrl])
        );
    });

    it('treats an unreadable pending list as empty at startup', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        mockStorage.set(pendingKey, 'not json');
        mockCdkMints.push(mintUrl);

        await startApp();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();

        const Storage = jest.requireMock('../storage');
        const originalGetItem = Storage.getItem.getMockImplementation();
        let pendingReads = 0;
        Storage.getItem.mockImplementation(async (key: string) => {
            if (key === pendingKey) {
                pendingReads += 1;
                throw new Error('keychain locked');
            }
            return mockStorage.get(key) ?? false;
        });
        try {
            await startApp();
        } finally {
            Storage.getItem.mockImplementation(originalGetItem);
        }
        expect(pendingReads).toBe(1);
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
    });

    it('stops initial restore when reset runs during the pending-list read', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const pendingRead = deferred<any>();
        const Storage = jest.requireMock('../storage');
        const originalGetItem = Storage.getItem.getMockImplementation();
        Storage.getItem.mockImplementation(async (key: string) => {
            if (key === pendingKey) {
                return pendingRead.promise;
            }
            return mockStorage.get(key) ?? false;
        });

        const store = createStore();
        try {
            const init = store.initializeWallets();
            expect(await settlesWithin(init)).toBe(false);

            store.reset();
            pendingRead.resolve(false);
            await init;
        } finally {
            Storage.getItem.mockImplementation(originalGetItem);
        }

        expect(CashuDevKit.addMint).not.toHaveBeenCalled();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
        expect(store.initializing).toBe(false);
        expect(store.loadingMsg).toBeUndefined();
    });

    it('stops initial restore when reset runs during the pending-marker write', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const pendingWrite = deferred<void>();
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    await pendingWrite.promise;
                }
                return originalSetItem!(key, value);
            }
        );

        const store = createStore();
        try {
            const init = store.initializeWallets();
            expect(await settlesWithin(init)).toBe(false);

            store.reset();
            pendingWrite.resolve(undefined);
            await init;
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(CashuDevKit.addMint).not.toHaveBeenCalled();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
        expect(store.initializing).toBe(false);
        expect(store.loadingMsg).toBeUndefined();
    });

    it('clears initializing on early return when wallet dir changes without reset', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const pendingRead = deferred<any>();
        const Storage = jest.requireMock('../storage');
        const originalGetItem = Storage.getItem.getMockImplementation();
        Storage.getItem.mockImplementation(async (key: string) => {
            if (key === pendingKey) {
                return pendingRead.promise;
            }
            return mockStorage.get(key) ?? false;
        });

        const store = createStore();
        try {
            const init = store.initializeWallets();
            expect(await settlesWithin(init)).toBe(false);

            (store as any).settingsStore.lndDir = 'lnd-other';
            pendingRead.resolve(false);
            await init;
        } finally {
            Storage.getItem.mockImplementation(originalGetItem);
        }

        expect(CashuDevKit.addMint).not.toHaveBeenCalled();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
        expect(store.initializing).toBe(false);
        expect(store.loadingMsg).toBeUndefined();
    });

    it('does not let a stale initialization clear a newer wallet loading state', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        mockStorage.set('lnd-other-cashu-mintUrls', JSON.stringify([mintUrl]));
        const firstRead = deferred<any>();
        const secondRead = deferred<any>();
        const Storage = jest.requireMock('../storage');
        const originalGetItem = Storage.getItem.getMockImplementation();
        Storage.getItem.mockImplementation(async (key: string) => {
            if (key === pendingKey) {
                return firstRead.promise;
            }
            if (key === 'lnd-other-cashu-pendingRestoreMints') {
                return secondRead.promise;
            }
            return mockStorage.get(key) ?? false;
        });

        const store = createStore();
        try {
            const firstInit = store.initializeWallets();
            expect(await settlesWithin(firstInit)).toBe(false);
            expect(store.initializing).toBe(true);

            store.reset();
            expect(store.initializing).toBe(false);
            expect(store.loadingMsg).toBeUndefined();

            (store as any).settingsStore.lndDir = 'lnd-other';
            cacheMintInfos(store);
            const secondInit = store.initializeWallets();
            expect(await settlesWithin(secondInit)).toBe(false);
            expect(store.initializing).toBe(true);
            expect(store.loadingMsg).toBeDefined();

            firstRead.resolve(false);
            await firstInit;
            expect(store.initializing).toBe(true);
            expect(store.loadingMsg).toBeDefined();

            secondRead.resolve(false);
            await secondInit;
            expect(store.initializing).toBe(false);
            expect(store.loadingMsg).toBeUndefined();
        } finally {
            Storage.getItem.mockImplementation(originalGetItem);
        }
    });

    it('does not start a background retry if the wallet switches before scheduling it', async () => {
        seedPendingMints(mintUrl);
        const multiMintWrite = deferred<void>();
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === 'lnd-cashu-multiMintSelectedUrls') {
                    await multiMintWrite.promise;
                }
                return originalSetItem!(key, value);
            }
        );

        const store = createStore();
        try {
            const init = store.initializeWallets();
            expect(await settlesWithin(init)).toBe(false);

            (store as any).settingsStore.lndDir = 'lnd-other';
            multiMintWrite.resolve(undefined);
            await init;
            await flush();
            await retryOf(store);
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(retryOf(store)).toBeUndefined();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
        expect(mockStorage.has('lnd-other-cashu-pendingRestoreMints')).toBe(
            false
        );
    });

    it('retries a transient pending-marker write failure before restoring', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        let failedPendingWrite = false;
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey && !failedPendingWrite) {
                    failedPendingWrite = true;
                    throw new Error('keychain busy');
                }
                return originalSetItem!(key, value);
            }
        );
        (CashuDevKit.restore as jest.Mock).mockRejectedValueOnce(unreachable);

        try {
            await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(2);
        expect(mockStorage.has(pendingKey)).toBe(false);

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(2);
    });

    it('defers restore and keeps mint eligibility when pending-marker writes keep failing', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    throw new Error('keychain locked');
                }
                return originalSetItem!(key, value);
            }
        );

        try {
            await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(CashuDevKit.addMint).not.toHaveBeenCalled();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
        expect(mockCdkMints).toEqual([]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(
            JSON.stringify([mintUrl])
        );

        const store = await startApp();
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(store.mintUrls).toEqual([mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('retries a one-time refused pending-marker write before restoring', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        let refusedPendingWrite = false;
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey && !refusedPendingWrite) {
                    refusedPendingWrite = true;
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );
        (CashuDevKit.restore as jest.Mock).mockRejectedValueOnce(unreachable);

        try {
            await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(2);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('defers restore and keeps mint eligibility when pending-marker writes resolve false', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        try {
            await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(CashuDevKit.addMint).not.toHaveBeenCalled();
        expect(CashuDevKit.restore).not.toHaveBeenCalled();
        expect(mockCdkMints).toEqual([]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(
            JSON.stringify([mintUrl])
        );

        const store = await startApp();
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(store.mintUrls).toEqual([mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('preserves a deferred mint in storage and Nostr backup when adding another mint before restart', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(store.mintUrls).toEqual([]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(
            JSON.stringify([mintUrl])
        );

        await store.addMint(otherMintUrl);
        await flush();

        expect(store.mintUrls).toEqual([otherMintUrl]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(
            JSON.stringify([otherMintUrl, mintUrl])
        );
        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv',
            'pub',
            [otherMintUrl, mintUrl],
            []
        );

        const restarted = await startApp();
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.restore).toHaveBeenCalledWith(mintUrl);
        expect(restarted.mintUrls).toEqual([otherMintUrl, mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('preserves a deferred mint in storage and Nostr backup when removing another mint before restart', async () => {
        mockStorage.set(
            'lnd-cashu-mintUrls',
            JSON.stringify([mintUrl, otherMintUrl])
        );
        mockCdkMints.push(otherMintUrl);
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(store.mintUrls).toEqual([otherMintUrl]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(
            JSON.stringify([otherMintUrl, mintUrl])
        );

        await store.removeMint(otherMintUrl);
        await flush();

        expect(store.mintUrls).toEqual([]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(
            JSON.stringify([mintUrl])
        );
        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv',
            'pub',
            [mintUrl],
            []
        );

        const restarted = await startApp();
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.restore).toHaveBeenCalledWith(mintUrl);
        expect(restarted.mintUrls).toEqual([mintUrl]);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('clears deferred mints on reset so they do not leak into another wallet', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        store.reset();
        cacheMintInfos(store);
        (store as any).settingsStore.lndDir = 'lnd-other';
        mockStorage.set('lnd-other-cashu-mintUrls', JSON.stringify([]));
        await store.initializeWallets();
        await store.addMint(otherMintUrl);
        await flush();

        expect(store.mintUrls).toEqual([otherMintUrl]);
        expect(mockStorage.get('lnd-other-cashu-mintUrls')).toBe(
            JSON.stringify([otherMintUrl])
        );
        expect(backupMintsToNostr).toHaveBeenCalledWith(
            'priv',
            'pub',
            [otherMintUrl],
            []
        );
    });

    it('drops a deferred mint from deferred state once manually added and later removed', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        await store.addMint(mintUrl);
        await store.removeMint(mintUrl);
        await flush();

        expect(store.mintUrls).toEqual([]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(JSON.stringify([]));
        expect(mockStorage.has(pendingKey)).toBe(false);
        expect(backupMintsToNostr).toHaveBeenLastCalledWith(
            'priv',
            'pub',
            [],
            []
        );
    });

    it('recovers a deferred mint on restart when manually added without balance check', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        await store.addMint(mintUrl, false);
        await flush();

        expect(store.mintUrls).toEqual([mintUrl]);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));
        expect(CashuDevKit.restore).not.toHaveBeenCalled();

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.restore).toHaveBeenCalledWith(mintUrl);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('recovers a deferred mint on restart when manual balance check fails', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        (CashuDevKit.restore as jest.Mock).mockRejectedValueOnce(unreachable);
        await store.addMint(mintUrl, true);
        await flush();

        expect(store.mintUrls).toEqual([mintUrl]);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(2);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('clears the pending marker when manual balance check succeeds for a deferred v2 mint', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        await store.addMint(mintUrl, true);
        await flush();

        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(mockStorage.has(pendingKey)).toBe(false);

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
    });

    it('keeps a deferred v1 mint pending after manual balance check so v1 proofs are recovered on restart', async () => {
        mockStorage.set('lnd-cashu-original-seed-version', 'v1');
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        await store.addMint(mintUrl, true);
        await flush();

        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.restoreFromSeed).not.toHaveBeenCalled();
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restoreFromSeed).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(2);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('fails manual add without adding to CDK when pending-marker writes still fail for a deferred mint', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
            await store.addMint(mintUrl, false);
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        expect(store.errorAddingMint).toBe(true);
        expect(CashuDevKit.addMint).not.toHaveBeenCalled();
        expect(mockCdkMints).toEqual([]);
        expect(mockStorage.get('lnd-cashu-mintUrls')).toBe(
            JSON.stringify([mintUrl])
        );

        await startApp();
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });

    it('records the pending marker before adding a deferred mint on demand via ensureMintAdded', async () => {
        mockStorage.set('lnd-cashu-mintUrls', JSON.stringify([mintUrl]));
        const Storage = jest.requireMock('../storage');
        const originalSetItem = Storage.setItem.getMockImplementation();
        Storage.setItem.mockImplementation(
            async (key: string, value: string) => {
                if (key === pendingKey) {
                    return false;
                }
                return originalSetItem!(key, value);
            }
        );

        let store: CashuStore;
        try {
            store = await startApp();
            await expect(
                store.receiveTokenCDK('cashuAtoken', { mintUrl })
            ).rejects.toThrow('Failed to record pending restore');
            expect(CashuDevKit.addMint).not.toHaveBeenCalled();
        } finally {
            Storage.setItem.mockImplementation(originalSetItem);
        }

        await store.receiveTokenCDK('cashuAtoken', { mintUrl });
        expect(CashuDevKit.addMint).toHaveBeenCalledWith(mintUrl);
        expect(mockStorage.get(pendingKey)).toBe(JSON.stringify([mintUrl]));

        await startApp();
        expect(CashuDevKit.restore).toHaveBeenCalledTimes(1);
        expect(CashuDevKit.restore).toHaveBeenCalledWith(mintUrl);
        expect(mockStorage.has(pendingKey)).toBe(false);
    });
});
