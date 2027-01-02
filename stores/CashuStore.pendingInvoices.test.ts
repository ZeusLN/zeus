const mockActivityStore = { getSortedActivity: jest.fn() };
jest.mock('./Stores', () => ({
    get activityStore() {
        return mockActivityStore;
    },
    get connectivityStore() {
        return { isOffline: false, stop: jest.fn() };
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
jest.mock('../utils/NostrMintBackup', () => ({}));
jest.mock('../utils/MigrationUtils', () => ({}));
jest.mock('../utils/ThemeUtils', () => ({}));
jest.mock('../utils/LocaleUtils');
jest.mock('../NavigationService', () => ({}));
jest.mock('../cashu-cdk', () => ({
    __esModule: true,
    default: {
        isAvailable: jest.fn(() => true),
        recoverIncompleteSagas: jest.fn(),
        checkMintQuote: jest.fn(),
        checkExternalMintQuote: jest.fn(),
        addExternalMintQuote: jest.fn(),
        mintExternal: jest.fn(),
        restore: jest.fn()
    }
}));
jest.mock('../storage', () => ({
    __esModule: true,
    default: { setItem: jest.fn(), getItem: jest.fn(), removeItem: jest.fn() },
    getRawItem: jest.fn(),
    removeRawItem: jest.fn(),
    KEY_PREFIX: 'zeus:'
}));

import CashuStore from './CashuStore';
import CashuInvoice from '../models/CashuInvoice';
import CashuDevKit from '../cashu-cdk';
import Storage from '../storage';
import * as SchedulingUtils from '../utils/SchedulingUtils';

const A = 'https://a.mint';
const cdk = CashuDevKit as unknown as Record<string, jest.Mock>;

// decodes with timestamp 1700074718 and expiry 3600, so it is long expired
const paymentRequest =
    'lnbcrt1230n1pj429x7pp57t97q4awqj3f529snr0pa6senk83sq5pp760qf5a4jzvd7xgwcksdqqcqzzsxqrrsssp57eqtv7vxr46arupna3w4ct0lkf2mqmz9wt044cwkks0rwlnhfr5s9qyyssqragwpwav7nfwv2xyuuamxxj4pnnpzv2hlw7j473repd3sq7st698ta9kmzmygt0w7tmncl56a6mnma0w7e5dlpqd0wy6x3v35rssldspjhh8p0';

const invoice = (quote: string, expires_at?: number) =>
    new CashuInvoice({
        quote,
        request: paymentRequest,
        state: 'UNPAID',
        mintUrl: A,
        ...(expires_at ? { expires_at } : {})
    });

const newStore = (invoices: CashuInvoice[]) => {
    const store = new CashuStore(
        { implementation: 'lnd', lndDir: 'node1', settings: {} } as any,
        {} as any,
        {} as any,
        {} as any
    );
    store.cdkInitialized = true;
    store.mintUrls = [A];
    store.invoices = invoices;
    jest.spyOn(store, 'recoverIncompleteSagas').mockResolvedValue();
    jest.spyOn(store, 'reconcilePendingMelts').mockResolvedValue();
    const check = jest.spyOn(store, 'checkInvoicePaid');
    return { store, check };
};

// a store whose checks run for real against a quote CDK has no record of
const newExternalStore = (invoices: CashuInvoice[], state: string) => {
    const { store, check } = newStore(invoices);
    check.mockRestore();
    jest.spyOn(store, 'isProperlyConfigured').mockReturnValue(true);
    jest.spyOn(store as any, 'ensureMintAdded').mockResolvedValue(undefined);
    jest.spyOn(store, 'syncCDKBalances').mockResolvedValue(undefined as any);
    jest.spyOn(store, 'checkAndSweepMints').mockResolvedValue(undefined);
    cdk.checkMintQuote.mockRejectedValue(new Error('Unknown quote'));
    cdk.checkExternalMintQuote.mockResolvedValue({
        state,
        amount: 123,
        request: paymentRequest
    });
    return store;
};

const runSweep = async (store: CashuStore) => {
    let task: (() => unknown) | undefined;
    jest.spyOn(SchedulingUtils, 'runWhenIdle').mockImplementation((t) => {
        task = t;
        return () => {};
    });
    await store.checkPendingItems();
    await task!();
};

describe('CashuStore.checkPendingItems invoices', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('checks a quote that expired before the sweep ran', async () => {
        const expired = invoice('paid-late');
        expect(expired.isExpired).toBe(true);
        const { store, check } = newStore([expired]);
        check.mockResolvedValue({
            isPaid: true,
            minted: true,
            amtSat: 123,
            paymentRequest: ''
        } as any);

        await runSweep(store);

        expect(check).toHaveBeenCalledWith('paid-late', A);
    });

    it('closes an expired quote once the mint reports it unpaid', async () => {
        const expired = invoice('never-paid');
        const { store, check } = newStore([expired]);
        check.mockResolvedValue({ isPaid: false, quoteState: 'Unpaid' } as any);

        await runSweep(store);

        expect(expired.state).toBe('EXPIRED');
        expect(expired.isPaid).toBe(false);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-invoices',
            store.invoices
        );

        // the closed quote is not asked about again
        check.mockClear();
        await runSweep(store);
        expect(check).not.toHaveBeenCalled();
    });

    it('keeps checking an expired quote the mint has not settled', async () => {
        const expired = invoice('pending');
        const { store, check } = newStore([expired]);
        check.mockResolvedValue({
            isPaid: false,
            quoteState: 'Pending'
        } as any);

        await runSweep(store);
        await runSweep(store);

        expect(check).toHaveBeenCalledTimes(2);
        expect(expired.state).toBe('UNPAID');
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('keeps a quote the mint reports unpaid within a day of expiry open', async () => {
        const recent = invoice('recent', Math.floor(Date.now() / 1000) - 3600);
        expect(recent.isExpired).toBe(true);
        const { store, check } = newStore([recent]);
        check.mockResolvedValue({ isPaid: false, quoteState: 'Unpaid' } as any);

        await runSweep(store);
        await runSweep(store);

        expect(check).toHaveBeenCalledTimes(2);
        expect(recent.state).toBe('UNPAID');
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('closes an expired quote after repeated failed checks', async () => {
        const expired = invoice('pruned');
        const { store, check } = newStore([expired]);
        check.mockRejectedValue(new Error('quote not found'));

        for (let i = 0; i < 9; i++) await runSweep(store);
        expect(expired.state).toBe('UNPAID');
        expect(expired.checkFailures).toBe(9);

        await runSweep(store);
        expect(expired.state).toBe('EXPIRED');
        expect(Storage.setItem).toHaveBeenLastCalledWith(
            'node1-cashu-invoices',
            store.invoices
        );

        check.mockClear();
        await runSweep(store);
        expect(check).not.toHaveBeenCalled();
    });

    it('starts the failure count over after the mint answers', async () => {
        const expired = invoice('flaky');
        const { store, check } = newStore([expired]);
        check.mockRejectedValue(new Error('mint unreachable'));
        for (let i = 0; i < 9; i++) await runSweep(store);
        expect(expired.checkFailures).toBe(9);

        check.mockResolvedValueOnce({
            isPaid: false,
            quoteState: 'Pending'
        } as any);
        await runSweep(store);
        expect(expired.checkFailures).toBe(0);

        await runSweep(store);
        expect(expired.checkFailures).toBe(1);
        expect(expired.state).toBe('UNPAID');
    });

    it('does not count failed checks while offline', async () => {
        const expired = invoice('offline');
        const { store, check } = newStore([expired]);
        jest.spyOn(store, 'isOffline', 'get').mockReturnValue(true);
        check.mockRejectedValue(new Error('network request failed'));

        for (let i = 0; i < 12; i++) await runSweep(store);

        expect(check).toHaveBeenCalledTimes(12);
        expect(expired.state).toBe('UNPAID');
        expect(expired.checkFailures).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('does not count failed checks while CDK is not initialized', async () => {
        const expired = invoice('no-cdk');
        const { store, check } = newStore([expired]);
        store.cdkInitialized = false;
        check.mockRejectedValue(new Error('CDK not initialized'));

        for (let i = 0; i < 12; i++) await runSweep(store);

        expect(expired.state).toBe('UNPAID');
        expect(expired.checkFailures).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('stops without writing storage when the wallet switches mid-check', async () => {
        const first = invoice('wallet-a-1');
        const second = invoice('wallet-a-2');
        const { store, check } = newStore([first, second]);
        check.mockImplementationOnce(async () => {
            // the user switches wallets while the mint round trip is out
            store.reset();
            throw new Error('not properly configured');
        });

        await runSweep(store);

        expect(check).toHaveBeenCalledTimes(1);
        expect(first.checkFailures).toBeUndefined();
        expect(first.state).toBe('UNPAID');
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('stops without writing storage when the wallet switches after an unpaid answer', async () => {
        const expired = invoice('wallet-a');
        const { store, check } = newStore([expired]);
        check.mockImplementationOnce(async () => {
            store.reset();
            return { isPaid: false, quoteState: 'Unpaid' } as any;
        });

        await runSweep(store);

        expect(expired.state).toBe('UNPAID');
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('closes an expired external quote the mint reports unpaid', async () => {
        const expired = invoice('external-unpaid');
        const { store, check } = newStore([expired]);
        check.mockRestore();
        jest.spyOn(store, 'isProperlyConfigured').mockReturnValue(true);
        // not in CDK's local DB, so checkAndMintCDK asks the mint directly
        jest.spyOn(store, 'checkAndMintCDK').mockResolvedValue({
            isPaid: false,
            externalQuote: { state: 'UNPAID' }
        } as any);

        await runSweep(store);

        expect(expired.state).toBe('EXPIRED');
        expect(Storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-invoices',
            store.invoices
        );
    });

    it('closes an expired legacy quote the mint cannot answer for after repeated checks', async () => {
        const expired = invoice('legacy-pruned');
        const { store, check } = newStore([expired]);
        check.mockRestore();
        jest.spyOn(store, 'isProperlyConfigured').mockReturnValue(true);
        // the external check failed, so there is no state to go on
        jest.spyOn(store, 'checkAndMintCDK').mockResolvedValue({
            isPaid: false,
            isLegacy: true
        } as any);

        for (let i = 0; i < 9; i++) await runSweep(store);
        expect(expired.state).toBe('UNPAID');
        expect(expired.checkFailures).toBe(9);

        await runSweep(store);
        expect(expired.state).toBe('EXPIRED');
        expect(Storage.setItem).toHaveBeenLastCalledWith(
            'node1-cashu-invoices',
            store.invoices
        );
    });

    it('does not count a legacy answer while offline', async () => {
        const expired = invoice('legacy-offline');
        const { store, check } = newStore([expired]);
        jest.spyOn(store, 'isOffline', 'get').mockReturnValue(true);
        check.mockResolvedValue({ isPaid: false, isLegacy: true } as any);

        for (let i = 0; i < 12; i++) await runSweep(store);

        expect(expired.state).toBe('UNPAID');
        expect(expired.checkFailures).toBeUndefined();
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it.each([0, 123])(
        'records an expired external issued quote as paid when restore returns %i',
        async (restored) => {
            const expired = invoice('external-issued', 1700078318);
            const store = newExternalStore([expired], 'ISSUED');
            cdk.restore.mockResolvedValue(restored);

            await runSweep(store);

            expect(store.invoices).toHaveLength(1);
            expect(store.invoices![0]).toMatchObject({
                quote: 'external-issued',
                request: paymentRequest,
                mintUrl: A,
                expires_at: 1700078318,
                state: 'PAID'
            });
            expect(store.invoices![0].isPaid).toBe(true);
            expect(Storage.setItem).toHaveBeenCalledWith(
                'node1-cashu-invoices',
                store.invoices
            );
            expect(mockActivityStore.getSortedActivity).toHaveBeenCalled();

            // later sweeps neither check the quote nor restore the mint
            await runSweep(store);
            expect(cdk.checkExternalMintQuote).toHaveBeenCalledTimes(1);
            expect(cdk.restore).toHaveBeenCalledTimes(1);
        }
    );

    it('records an expired external paid quote as paid once it is minted', async () => {
        const store = newExternalStore([invoice('external-paid')], 'PAID');

        await runSweep(store);
        await runSweep(store);

        expect(cdk.mintExternal).toHaveBeenCalledTimes(1);
        expect(cdk.checkExternalMintQuote).toHaveBeenCalledTimes(1);
        expect(store.invoices![0].isPaid).toBe(true);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-invoices',
            store.invoices
        );
    });

    it('retries a failed restore of an issued quote, up to the failure limit', async () => {
        const store = newExternalStore([invoice('external-issued')], 'ISSUED');
        cdk.restore.mockRejectedValue(new Error('mint unreachable'));

        for (let i = 0; i < 9; i++) await runSweep(store);
        expect(store.invoices![0].isPaid).toBe(false);
        expect(store.invoices![0].state).toBe('UNPAID');
        expect(store.invoices![0].checkFailures).toBe(9);

        await runSweep(store);
        await runSweep(store);
        expect(store.invoices![0].state).toBe('EXPIRED');
        expect(cdk.restore).toHaveBeenCalledTimes(10);
    });

    it('does not record an issued quote as paid after a wallet switch', async () => {
        const expired = invoice('external-issued');
        const store = newExternalStore([expired], 'ISSUED');
        cdk.restore.mockImplementation(async () => {
            store.reset();
            // the next wallet holds a record of the same quote
            store.invoices = [expired];
            return 123;
        });

        await runSweep(store);

        expect(store.invoices![0].isPaid).toBe(false);
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('clears the failure count once an issued quote is restored', async () => {
        const store = newExternalStore([invoice('external-issued')], 'ISSUED');
        cdk.restore.mockRejectedValueOnce(new Error('mint unreachable'));
        cdk.restore.mockResolvedValue(123);

        await runSweep(store);
        expect(store.invoices![0].checkFailures).toBe(1);

        await runSweep(store);
        expect(store.invoices![0].isPaid).toBe(true);
        expect(store.invoices![0].checkFailures).toBeUndefined();
    });

    it('records a quote CDK knows as paid under its own wallet', async () => {
        const store = newExternalStore([invoice('known-paid')], 'PAID');
        cdk.checkMintQuote.mockResolvedValue({
            id: 'known-paid',
            request: paymentRequest,
            state: 'Issued',
            amount: 123
        });

        await runSweep(store);

        expect(store.invoices).toHaveLength(1);
        expect(store.invoices![0].isPaid).toBe(true);
        expect(Storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-invoices',
            store.invoices
        );
    });

    it('does not record a quote CDK knows as paid after a wallet switch', async () => {
        const store = newExternalStore([invoice('known-paid')], 'PAID');
        const nextWallet = [invoice('next-wallet')];
        cdk.checkMintQuote.mockImplementation(async () => {
            store.reset();
            store.invoices = nextWallet;
            return {
                id: 'known-paid',
                request: paymentRequest,
                state: 'Issued',
                amount: 123
            };
        });

        await runSweep(store);

        expect(store.invoices!.map(({ quote }) => quote)).toEqual([
            'next-wallet'
        ]);
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('closes an expired quote the mint reports expired', async () => {
        const store = newExternalStore(
            [invoice('external-expired')],
            'EXPIRED'
        );

        await runSweep(store);

        expect(store.invoices![0].state).toBe('EXPIRED');
        expect(Storage.setItem).toHaveBeenCalledTimes(1);
    });

    it('keeps an unexpired unpaid quote open', async () => {
        const open = invoice('open', 9999999999);
        expect(open.isExpired).toBe(false);
        const { store, check } = newStore([open]);
        check.mockResolvedValue({ isPaid: false, quoteState: 'Unpaid' } as any);

        await runSweep(store);

        expect(check).toHaveBeenCalledWith('open', A);
        expect(open.state).toBe('UNPAID');
    });
});
