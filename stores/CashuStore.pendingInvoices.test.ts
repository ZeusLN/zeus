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
        recoverIncompleteSagas: jest.fn()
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
import Storage from '../storage';
import * as SchedulingUtils from '../utils/SchedulingUtils';

const A = 'https://a.mint';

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
