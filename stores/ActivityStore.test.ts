jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn().mockResolvedValue(null),
        setItem: jest.fn().mockResolvedValue(undefined)
    }
}));
jest.mock('../stores/Stores', () => ({ notesStore: {} }));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (value: string) => value
}));
jest.mock('./LSPStore', () => ({ LSPS_ORDERS_KEY: 'lsps-orders' }));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        isLNDBased: jest.fn(() => true),
        supportsOnchainReceiving: jest.fn(() => false),
        supportsOnchainSends: jest.fn(() => false),
        supportsCashuWallet: jest.fn(() => false),
        supportsLSPS1native: jest.fn(() => false),
        supportsLSPScustomMessage: jest.fn(() => false),
        supportsLSPS1rest: jest.fn(() => false),
        supportsLSPS7native: jest.fn(() => false),
        supportsAMP: jest.fn(() => false),
        supportsLightningAddress: jest.fn(() => false),
        supportsKeysend: jest.fn(() => false),
        supportsCircularRebalancing: jest.fn(() => false),
        supportsSplicing: jest.fn(() => false),
        supportsActivityPaging: jest.fn(() => false),
        supportsActivityDateFilter: jest.fn(() => false)
    }
}));
jest.mock('../utils/ActivityFilterUtils', () => ({
    __esModule: true,
    default: {
        filterActivities: jest.fn((activity) => activity)
    }
}));

import Storage from '../storage';
import Swap from '../models/Swap';
import ActivityStore, { DEFAULT_FILTERS } from './ActivityStore';
import BackendUtils from '../utils/BackendUtils';
import ActivityFilterUtils from '../utils/ActivityFilterUtils';
import { getSupportedActivityFilters } from '../utils/ActivityFilterSupportUtils';

const activityItem = (timestamp: number) => ({
    getTimestamp: timestamp,
    getDate: new Date(timestamp * 1000)
});

const deferred = (value?: any) => {
    let settle = () => {};
    const fn = jest.fn(
        () =>
            new Promise<any>((resolve) => {
                settle = () => resolve(value);
            })
    );
    return { fn, resolve: () => settle() };
};

const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('ActivityStore scoped LND fetches', () => {
    beforeEach(() => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
    });

    it('keeps date-scoped results out of the shared invoice and payment stores', async () => {
        const canonicalPayment = activityItem(1);
        const canonicalInvoice = activityItem(2);
        const scopedPayment = activityItem(3);
        const scopedInvoice = activityItem(4);
        const paymentsStore = {
            payments: [canonicalPayment],
            getPayments: jest.fn(),
            fetchPayments: jest.fn().mockResolvedValue([scopedPayment])
        };
        const invoicesStore = {
            invoices: [canonicalInvoice],
            getInvoices: jest.fn(),
            fetchInvoices: jest.fn().mockResolvedValue({
                invoices: [scopedInvoice],
                count: 1
            })
        };
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );
        const startDate = new Date(2024, 4, 10);
        const endDate = new Date(2024, 4, 12);

        await store.getActivityAndFilter(undefined, {
            ...DEFAULT_FILTERS,
            startDate,
            endDate
        });

        expect(paymentsStore.fetchPayments).toHaveBeenCalledWith(
            expect.objectContaining({
                creationDateStart: expect.any(Number),
                creationDateEnd: expect.any(Number)
            })
        );
        expect(invoicesStore.fetchInvoices).toHaveBeenCalledWith({
            creationDateEnd: expect.any(Number)
        });
        expect(paymentsStore.getPayments).toHaveBeenCalledTimes(1);
        expect(invoicesStore.getInvoices).toHaveBeenCalledTimes(1);
        expect(paymentsStore.payments).toEqual([canonicalPayment]);
        expect(invoicesStore.invoices).toEqual([canonicalInvoice]);
        expect(store.activity).toEqual([scopedInvoice, scopedPayment]);
    });

    it('does not refresh global node information for a date request', async () => {
        const nodeInfoStore = {
            nodeInfo: {},
            getNodeInfo: jest.fn().mockImplementation(async () => {
                nodeInfoStore.nodeInfo = { version: '0.20.0-beta' };
            })
        };
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                getPayments: jest.fn(),
                fetchPayments: jest.fn().mockResolvedValue([])
            } as any,
            {
                invoices: [],
                getInvoices: jest.fn(),
                fetchInvoices: jest
                    .fn()
                    .mockResolvedValue({ invoices: [], count: 0 })
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            nodeInfoStore as any
        );

        await store.getActivityAndFilter(undefined, {
            ...DEFAULT_FILTERS,
            endDate: new Date(2024, 4, 12)
        });

        expect(nodeInfoStore.getNodeInfo).not.toHaveBeenCalled();
    });

    it('clears node-scoped activity before starting a new wallet fetch', async () => {
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                getPayments: jest.fn(),
                fetchPayments: jest
                    .fn()
                    .mockRejectedValue(new Error('wallet unavailable'))
            } as any,
            {
                invoices: [],
                getInvoices: jest.fn(),
                fetchInvoices: jest.fn()
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );
        (store as any).activityPayments = [activityItem(1)];
        (store as any).activityInvoices = [activityItem(2)];

        await expect(
            store.getActivityAndFilter(undefined, {
                ...DEFAULT_FILTERS,
                startDate: new Date(2024, 4, 10)
            })
        ).rejects.toThrow('wallet unavailable');

        expect((store as any).activityPayments).toBeUndefined();
        expect((store as any).activityInvoices).toBeUndefined();
    });

    it('refreshes canonical invoices as well as scoped LNC activity', async () => {
        const canonicalInvoice = activityItem(2);
        const scopedInvoice = activityItem(4);
        const invoicesStore = {
            invoices: [] as any[],
            getInvoices: jest.fn().mockImplementation(async () => {
                invoicesStore.invoices = [canonicalInvoice];
                return invoicesStore.invoices;
            }),
            fetchInvoices: jest.fn().mockResolvedValue({
                invoices: [scopedInvoice],
                count: 1
            })
        };
        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            { payments: [] } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [] } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );
        store.filters = {
            ...DEFAULT_FILTERS,
            endDate: new Date(2024, 4, 12)
        };

        await store.updateInvoices(undefined);

        expect(invoicesStore.getInvoices).toHaveBeenCalledTimes(1);
        expect(invoicesStore.fetchInvoices).toHaveBeenCalledWith({
            creationDateEnd: expect.any(Number)
        });
        expect(invoicesStore.invoices).toEqual([canonicalInvoice]);
        expect(store.activity).toEqual([scopedInvoice]);
    });

    it('keeps non-LND activity unscoped and bound to canonical stores', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(false);
        const initialPayment = activityItem(1);
        const initialInvoice = activityItem(2);
        const refreshedPayment = activityItem(3);
        const refreshedInvoice = activityItem(4);
        const paymentsStore = {
            payments: [initialPayment],
            getPayments: jest.fn(),
            fetchPayments: jest.fn()
        };
        const invoicesStore = {
            invoices: [initialInvoice],
            getInvoices: jest.fn(),
            fetchInvoices: jest.fn()
        };
        const store = new ActivityStore(
            { implementation: 'cln-rest', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter(undefined, {
            ...DEFAULT_FILTERS,
            startDate: new Date(2024, 4, 10),
            endDate: new Date(2024, 4, 12)
        });

        expect(paymentsStore.fetchPayments).not.toHaveBeenCalled();
        expect(invoicesStore.fetchInvoices).not.toHaveBeenCalled();
        expect(paymentsStore.getPayments).toHaveBeenCalledTimes(1);
        expect(invoicesStore.getInvoices).toHaveBeenCalledTimes(1);

        paymentsStore.payments = [refreshedPayment];
        invoicesStore.invoices = [refreshedInvoice];

        expect(await store.getSortedActivity()).toEqual([
            refreshedInvoice,
            refreshedPayment
        ]);
    });

    it('loads Cashu and swaps alongside the node calls, one node call at a time', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(false);
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);
        (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(true);

        try {
            const getPayments = deferred();
            const getTransactions = deferred();
            const getInvoices = deferred();
            const loadTransactions = deferred();
            const fetchAndUpdateSwaps = deferred();
            const cashuStore = {
                checkPendingItems: jest.fn(),
                loadTransactions: loadTransactions.fn,
                cdkInvoices: [],
                payments: [],
                cdkPayments: [],
                invoices: []
            };
            const store = new ActivityStore(
                {
                    implementation: 'ldk-node',
                    settings: { ecash: { enableCashu: true } }
                } as any,
                { payments: [], getPayments: getPayments.fn } as any,
                { invoices: [], getInvoices: getInvoices.fn } as any,
                {
                    transactions: [],
                    getTransactions: getTransactions.fn
                } as any,
                cashuStore as any,
                {
                    swaps: [],
                    fetchAndUpdateSwaps: fetchAndUpdateSwaps.fn
                } as any,
                { splices: [] } as any,
                { nodeInfo: {} } as any
            );

            const pending = store.getActivityAndFilter(
                undefined,
                DEFAULT_FILTERS
            );

            expect(getPayments.fn).toHaveBeenCalledTimes(1);
            expect(loadTransactions.fn).toHaveBeenCalledTimes(1);
            expect(fetchAndUpdateSwaps.fn).toHaveBeenCalledTimes(1);
            expect(getTransactions.fn).not.toHaveBeenCalled();
            expect(getInvoices.fn).not.toHaveBeenCalled();

            getPayments.resolve();
            await flushPromises();
            expect(getTransactions.fn).toHaveBeenCalledTimes(1);
            expect(getInvoices.fn).not.toHaveBeenCalled();

            getTransactions.resolve();
            await flushPromises();
            expect(getInvoices.fn).toHaveBeenCalledTimes(1);

            getInvoices.resolve();
            loadTransactions.resolve();
            fetchAndUpdateSwaps.resolve();
            await pending;
        } finally {
            (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
            (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(
                false
            );
            (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(
                false
            );
        }
    });

    it('runs each scoped LND fetch with its canonical refresh, one pair at a time', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        try {
            const scopedPayment = activityItem(3);
            const scopedInvoice = activityItem(4);
            const fetchPayments = deferred([scopedPayment]);
            const getPayments = deferred();
            const getTransactions = deferred();
            const fetchInvoices = deferred({
                invoices: [scopedInvoice],
                count: 1
            });
            const getInvoices = deferred();
            const fetchAndUpdateSwaps = deferred();
            const store = new ActivityStore(
                { implementation: 'lnd', settings: {} } as any,
                {
                    payments: [],
                    getPayments: getPayments.fn,
                    fetchPayments: fetchPayments.fn
                } as any,
                {
                    invoices: [],
                    getInvoices: getInvoices.fn,
                    fetchInvoices: fetchInvoices.fn
                } as any,
                {
                    transactions: [],
                    getTransactions: getTransactions.fn
                } as any,
                { checkPendingItems: jest.fn() } as any,
                {
                    swaps: [],
                    fetchAndUpdateSwaps: fetchAndUpdateSwaps.fn
                } as any,
                { splices: [] } as any,
                { nodeInfo: { version: '0.20.0-beta' } } as any
            );

            const pending = store.getActivityAndFilter(undefined, {
                ...DEFAULT_FILTERS,
                startDate: new Date(2024, 4, 10),
                endDate: new Date(2024, 4, 12)
            });

            expect(fetchPayments.fn).toHaveBeenCalledTimes(1);
            expect(getPayments.fn).toHaveBeenCalledTimes(1);
            expect(fetchAndUpdateSwaps.fn).toHaveBeenCalledTimes(1);
            expect(getTransactions.fn).not.toHaveBeenCalled();

            fetchPayments.resolve();
            await flushPromises();
            // the canonical payments refresh is still out
            expect(getTransactions.fn).not.toHaveBeenCalled();

            getPayments.resolve();
            await flushPromises();
            expect(getTransactions.fn).toHaveBeenCalledTimes(1);
            expect(fetchInvoices.fn).not.toHaveBeenCalled();

            getTransactions.resolve();
            await flushPromises();
            expect(fetchInvoices.fn).toHaveBeenCalledTimes(1);
            expect(getInvoices.fn).toHaveBeenCalledTimes(1);

            fetchInvoices.resolve();
            getInvoices.resolve();
            fetchAndUpdateSwaps.resolve();
            await pending;

            expect(store.activity).toEqual([scopedInvoice, scopedPayment]);
        } finally {
            (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(
                false
            );
        }
    });

    it('scopes payments but not invoices when only a start date is set', async () => {
        const canonicalPayment = activityItem(1);
        const canonicalInvoice = activityItem(2);
        const scopedPayment = activityItem(3);
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [canonicalPayment],
                getPayments: jest.fn(),
                fetchPayments: jest.fn().mockResolvedValue([scopedPayment])
            } as any,
            {
                invoices: [canonicalInvoice],
                getInvoices: jest.fn(),
                fetchInvoices: jest.fn()
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );

        await store.getActivityAndFilter(undefined, {
            ...DEFAULT_FILTERS,
            startDate: new Date(2024, 4, 10)
        });

        expect(store.activity).toEqual([scopedPayment, canonicalInvoice]);
    });

    it('shows no invoices when the scoped invoice fetch fails', async () => {
        const scopedPayment = activityItem(3);
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                getPayments: jest.fn(),
                fetchPayments: jest.fn().mockResolvedValue([scopedPayment])
            } as any,
            {
                // the canonical invoices fall outside the selected range
                invoices: [activityItem(2)],
                getInvoices: jest.fn(),
                fetchInvoices: jest
                    .fn()
                    .mockRejectedValue(new Error('Request timeout'))
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );

        await store.getActivityAndFilter(undefined, {
            ...DEFAULT_FILTERS,
            endDate: new Date(2024, 4, 12)
        });

        expect(store.activity).toEqual([scopedPayment]);
    });

    it('waits for the canonical invoice refresh on a scoped load', async () => {
        let resolveCanonical = () => {};
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                getPayments: jest.fn(),
                fetchPayments: jest.fn().mockResolvedValue([])
            } as any,
            {
                invoices: [],
                getInvoices: jest.fn(
                    () =>
                        new Promise<void>((resolve) => {
                            resolveCanonical = resolve;
                        })
                ),
                fetchInvoices: jest
                    .fn()
                    .mockResolvedValue({ invoices: [], count: 0 })
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );

        let settled = false;
        const pending = store
            .getActivityAndFilter(undefined, {
                ...DEFAULT_FILTERS,
                endDate: new Date(2024, 4, 12)
            })
            .then(() => {
                settled = true;
            });

        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(settled).toBe(false);

        resolveCanonical();
        await pending;
        expect(settled).toBe(true);
    });

    it('keeps a newer updateInvoices snapshot when swaps finish later', async () => {
        const canonicalPayment = activityItem(1);
        const scopedPayment = activityItem(3);
        const initialInvoice = activityItem(4);
        const newerInvoice = activityItem(5);
        const fetchAndUpdateSwaps = deferred();
        const fetchInvoices = jest
            .fn()
            .mockResolvedValueOnce({ invoices: [initialInvoice], count: 1 })
            .mockResolvedValueOnce({ invoices: [newerInvoice], count: 1 });
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [canonicalPayment],
                getPayments: jest.fn(),
                fetchPayments: jest.fn().mockResolvedValue([scopedPayment])
            } as any,
            {
                invoices: [],
                getInvoices: jest.fn(),
                fetchInvoices
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            {
                swaps: [],
                fetchAndUpdateSwaps: fetchAndUpdateSwaps.fn
            } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );
        const scopedFilters = {
            ...DEFAULT_FILTERS,
            startDate: new Date(2024, 4, 10),
            endDate: new Date(2024, 4, 12)
        };
        store.filters = scopedFilters;

        const pending = store.getActivityAndFilter(undefined, scopedFilters);
        await flushPromises();
        expect(fetchInvoices).toHaveBeenCalledTimes(1);

        await store.updateInvoices(undefined);
        expect(store.activity).toEqual([newerInvoice, scopedPayment]);

        fetchAndUpdateSwaps.resolve();
        await pending;

        expect(store.activity).toEqual([newerInvoice, scopedPayment]);
    });

    it('does not let an in-flight scoped invoice fetch overwrite a newer updateInvoices snapshot', async () => {
        const initialInvoice = activityItem(4);
        const newerInvoice = activityItem(5);
        const initialInvoiceFetch = deferred({
            invoices: [initialInvoice],
            count: 1
        });
        const fetchInvoices = jest
            .fn()
            .mockImplementationOnce(() => initialInvoiceFetch.fn())
            .mockResolvedValueOnce({ invoices: [newerInvoice], count: 1 });
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                getPayments: jest.fn(),
                fetchPayments: jest.fn().mockResolvedValue([])
            } as any,
            {
                invoices: [],
                getInvoices: jest.fn(),
                fetchInvoices
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );
        const scopedFilters = {
            ...DEFAULT_FILTERS,
            endDate: new Date(2024, 4, 12)
        };
        store.filters = scopedFilters;

        const pending = store.getActivityAndFilter(undefined, scopedFilters);
        await flushPromises();
        expect(fetchInvoices).toHaveBeenCalledTimes(1);

        await store.updateInvoices(undefined);
        expect(store.activity).toEqual([newerInvoice]);

        initialInvoiceFetch.resolve();
        await pending;

        expect(store.activity).toEqual([newerInvoice]);
    });

    it('keeps a later load invoice fetch when updateInvoices ran during payments', async () => {
        const earlierInvoice = activityItem(4);
        const laterInvoice = activityItem(5);
        const getPayments = deferred();
        const fetchInvoices = jest
            .fn()
            .mockResolvedValueOnce({ invoices: [earlierInvoice], count: 1 })
            .mockResolvedValueOnce({ invoices: [laterInvoice], count: 1 });
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                getPayments: getPayments.fn,
                fetchPayments: jest.fn().mockResolvedValue([])
            } as any,
            {
                invoices: [],
                getInvoices: jest.fn(),
                fetchInvoices
            } as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.20.0-beta' } } as any
        );
        const scopedFilters = {
            ...DEFAULT_FILTERS,
            endDate: new Date(2024, 4, 12)
        };
        store.filters = scopedFilters;

        const pending = store.getActivityAndFilter(undefined, scopedFilters);
        await flushPromises();
        expect(fetchInvoices).not.toHaveBeenCalled();

        await store.updateInvoices(undefined);
        expect(store.activity).toEqual([earlierInvoice]);

        getPayments.resolve();
        await pending;

        expect(store.activity).toEqual([laterInvoice]);
    });

    it('keeps a newer updateInvoices snapshot when LSP order storage settles later', async () => {
        const initialInvoice = activityItem(4);
        const newerInvoice = activityItem(5);
        const lspOrdersRead = deferred(null);
        const fetchInvoices = jest
            .fn()
            .mockResolvedValueOnce({ invoices: [initialInvoice], count: 1 })
            .mockResolvedValueOnce({ invoices: [newerInvoice], count: 1 });
        (Storage.getItem as jest.Mock).mockImplementationOnce(() =>
            lspOrdersRead.fn()
        );
        try {
            const store = new ActivityStore(
                { implementation: 'lnd', settings: {} } as any,
                {
                    payments: [],
                    getPayments: jest.fn(),
                    fetchPayments: jest.fn().mockResolvedValue([])
                } as any,
                {
                    invoices: [],
                    getInvoices: jest.fn(),
                    fetchInvoices
                } as any,
                { transactions: [] } as any,
                { checkPendingItems: jest.fn() } as any,
                { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
                { splices: [] } as any,
                { nodeInfo: { version: '0.20.0-beta' } } as any
            );
            const scopedFilters = {
                ...DEFAULT_FILTERS,
                endDate: new Date(2024, 4, 12)
            };
            store.filters = scopedFilters;

            const pending = store.getActivityAndFilter(
                undefined,
                scopedFilters
            );
            await flushPromises();
            expect(lspOrdersRead.fn).toHaveBeenCalledTimes(1);

            await store.updateInvoices(undefined);
            expect(store.activity).toEqual([newerInvoice]);

            lspOrdersRead.resolve();
            await pending;

            expect(store.activity).toEqual([newerInvoice]);
        } finally {
            (Storage.getItem as jest.Mock).mockReset();
            (Storage.getItem as jest.Mock).mockResolvedValue(null);
        }
    });
});

describe('ActivityStore refreshActivity', () => {
    it('puts the rebuilt list on screen, not only returns it', async () => {
        const sentToken = { getTimestamp: 5, spent: false };
        const cashuStore = {
            checkPendingItems: jest.fn(),
            sentTokens: [sentToken],
            offlinePendingTokens: [],
            cdkInvoices: [],
            cdkPayments: [],
            payments: [],
            invoices: []
        };
        (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(false);
        const store = new ActivityStore(
            {
                implementation: 'cln-rest',
                settings: { ecash: { enableCashu: true } }
            } as any,
            { payments: [], getPayments: jest.fn() } as any,
            { invoices: [], getInvoices: jest.fn() } as any,
            { transactions: [] } as any,
            cashuStore as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );
        expect(store.activity).toEqual([]);

        // markTokenSpent swaps in a new object for the sent token
        const spentToken = { getTimestamp: 5, spent: true };
        cashuStore.sentTokens = [spentToken];
        await store.refreshActivity();

        expect(store.activity).toEqual([spentToken]);
        expect(store.filteredActivity).toEqual([spentToken]);
        (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(false);
    });
});

describe('ActivityStore effective filters', () => {
    const filterActivities = ActivityFilterUtils.filterActivities as jest.Mock;

    const storeFor = ({
        testnet = false,
        lightningAddressEnabled = false,
        cashuEnabled = false
    }: {
        testnet?: boolean;
        lightningAddressEnabled?: boolean;
        cashuEnabled?: boolean;
    } = {}) =>
        new ActivityStore(
            {
                implementation: 'ldk-node',
                settings: {
                    lightningAddress: { enabled: lightningAddressEnabled },
                    ecash: { enableCashu: cashuEnabled }
                }
            } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            { splices: [] } as any,
            { nodeInfo: {}, testnet } as any
        );

    const setBackend = (flags: Record<string, boolean>) => {
        Object.keys(BackendUtils).forEach((key) =>
            ((BackendUtils as any)[key] as jest.Mock).mockReturnValue(
                !!flags[key]
            )
        );
    };

    const appliedFilters = () => filterActivities.mock.calls.slice(-1)[0][1];

    beforeEach(() => filterActivities.mockClear());

    // setBackend overrides every capability. Put back the defaults of the
    // mock at the top of the file (an LND node), so a test added after this
    // block does not run as another kind of node.
    afterEach(() => setBackend({ isLNDBased: true }));

    it('turns every filter in the support map on by default', () => {
        // resetting a hidden filter to its default must never hide activity
        setBackend({});
        const supported = getSupportedActivityFilters({
            testnet: false,
            lightningAddressEnabled: false,
            cashuEnabled: false
        });

        Object.keys(supported).forEach((key) =>
            expect((DEFAULT_FILTERS as any)[key]).toBe(true)
        );
    });

    it('turns every other value that is reset on in the defaults', () => {
        // neutralizeUnsupportedFilters also writes these
        const all = (record: Record<string, boolean>) =>
            Object.values(record).every((value) => value === true);

        expect(DEFAULT_FILTERS.submarine).toBe(true);
        expect(DEFAULT_FILTERS.reverse).toBe(true);
        expect(all(DEFAULT_FILTERS.swapFilter.submarine)).toBe(true);
        expect(all(DEFAULT_FILTERS.swapFilter.reverse)).toBe(true);
        expect(all(DEFAULT_FILTERS.lsps1State)).toBe(true);
        expect(all(DEFAULT_FILTERS.lsps7State)).toBe(true);
    });

    it('does not filter by a hidden toggle saved under another node', async () => {
        setBackend({ supportsKeysend: true });
        const store = storeFor();

        await store.setFilters({
            ...DEFAULT_FILTERS,
            circularRebalance: false
        });

        expect(appliedFilters().circularRebalance).toBe(true);
    });

    it('keeps the saved filters and stores them as they are', async () => {
        setBackend({});
        const store = storeFor();

        await store.setFilters({
            ...DEFAULT_FILTERS,
            circularRebalance: false
        });

        expect(store.filters.circularRebalance).toBe(false);
        expect(Storage.setItem).toHaveBeenLastCalledWith(
            'zeus-activity-filters-v2',
            expect.objectContaining({ circularRebalance: false })
        );
    });

    it('still filters by a toggle the node supports', async () => {
        setBackend({ supportsKeysend: true });
        const store = storeFor();

        await store.setFilters({ ...DEFAULT_FILTERS, keysend: false });

        expect(appliedFilters().keysend).toBe(false);
    });

    it('does not filter by the swap filters on testnet', async () => {
        setBackend({});
        const store = storeFor({ testnet: true });

        await store.setFilters({
            ...DEFAULT_FILTERS,
            swaps: false,
            submarine: false,
            reverse: false
        });

        expect(appliedFilters().swaps).toBe(true);
        expect(appliedFilters().submarine).toBe(true);
        expect(appliedFilters().reverse).toBe(true);
    });

    it('still filters by the swap filters on mainnet', async () => {
        setBackend({});
        const store = storeFor({ testnet: false });

        await store.setFilters({
            ...DEFAULT_FILTERS,
            swaps: false,
            submarine: false,
            reverse: false
        });

        expect(appliedFilters().swaps).toBe(false);
        expect(appliedFilters().submarine).toBe(false);
        expect(appliedFilters().reverse).toBe(false);
    });

    it('does not filter by LSPS orders on a node without LSPS', async () => {
        setBackend({});
        const store = storeFor();

        const lsps1Off = Object.fromEntries(
            Object.keys(DEFAULT_FILTERS.lsps1State).map((state) => [
                state,
                false
            ])
        ) as typeof DEFAULT_FILTERS.lsps1State;

        await store.setFilters({
            ...DEFAULT_FILTERS,
            lsps1: false,
            lsps1State: lsps1Off
        });

        expect(appliedFilters().lsps1).toBe(true);
        expect(appliedFilters().lsps1State).toEqual(DEFAULT_FILTERS.lsps1State);
    });

    it('does not filter by ZEUS Pay when the toggle is hidden', async () => {
        setBackend({ supportsLightningAddress: true });
        const hidden = storeFor({ lightningAddressEnabled: false });
        await hidden.setFilters({ ...DEFAULT_FILTERS, zeusPay: false });
        expect(appliedFilters().zeusPay).toBe(true);

        const shown = storeFor({ lightningAddressEnabled: true });
        await shown.setFilters({ ...DEFAULT_FILTERS, zeusPay: false });
        expect(appliedFilters().zeusPay).toBe(false);
    });

    it('does not filter by Cashu when ecash is off in the settings', async () => {
        setBackend({ supportsCashuWallet: true });
        const off = storeFor({ cashuEnabled: false });
        await off.setFilters({ ...DEFAULT_FILTERS, cashu: false });
        expect(appliedFilters().cashu).toBe(true);

        const on = storeFor({ cashuEnabled: true });
        await on.setFilters({ ...DEFAULT_FILTERS, cashu: false });
        expect(appliedFilters().cashu).toBe(false);
    });

    it('does not filter by on-chain activity on a node that cannot send on-chain', async () => {
        setBackend({ supportsOnchainReceiving: true });
        const store = storeFor();

        await store.setFilters({
            ...DEFAULT_FILTERS,
            onChain: false,
            unconfirmed: false
        });

        expect(appliedFilters().onChain).toBe(true);
        expect(appliedFilters().unconfirmed).toBe(true);
    });

    it('keeps the In transit and Failed filters on a node that is not LND', async () => {
        setBackend({});
        const store = storeFor();

        await store.setFilters({
            ...DEFAULT_FILTERS,
            inTransit: true,
            isFailed: true
        });

        expect(appliedFilters().inTransit).toBe(true);
        expect(appliedFilters().isFailed).toBe(true);
    });

    it('reports the defaults for the filter indicators when only hidden toggles differ', async () => {
        setBackend({});
        const store = storeFor();

        await store.setFilters({
            ...DEFAULT_FILTERS,
            circularRebalance: false
        });

        expect(store.getEffectiveFilters()).toEqual(DEFAULT_FILTERS);
    });
});

describe('ActivityStore pagination', () => {
    const makeItems = (
        prefix: string,
        count: number,
        startTs: number,
        step = 1
    ) =>
        Array.from({ length: count }, (_, i) => ({
            id: `${prefix}${i}`,
            model: prefix,
            getTimestamp: startTs - i * step,
            getDate: new Date((startTs - i * step) * 1000)
        }));

    beforeEach(() => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
        (BackendUtils.supportsActivityPaging as jest.Mock).mockReturnValue(
            true
        );
        (BackendUtils.supportsActivityDateFilter as jest.Mock).mockReturnValue(
            true
        );
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        (BackendUtils.supportsActivityPaging as jest.Mock).mockReturnValue(
            false
        );
        (BackendUtils.supportsActivityDateFilter as jest.Mock).mockReturnValue(
            false
        );
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
    });

    it('pages LND payments, invoices and on-chain transactions via cursors without touching canonical stores', async () => {
        const canonicalPayment = { id: 'canonical-pay', getTimestamp: 1 };
        const canonicalInvoice = { id: 'canonical-inv', getTimestamp: 1 };
        const canonicalTx = { id: 'canonical-tx', getTimestamp: 1 };

        const payPage1 = makeItems('payA-', 50, 1000, 2);
        const payPage2 = makeItems('payB-', 10, 800, 2);
        const invPage1 = makeItems('invA-', 50, 999, 2);
        const invPage2 = makeItems('invB-', 5, 799, 2);
        const txPage1 = makeItems('txA-', 50, 990, 4);
        const txPage2 = makeItems('txB-', 3, 700, 4);
        const unconfTx = {
            id: 'tx-unconf',
            tx_hash: 'tx-unconf',
            getTimestamp: 1050,
            getDate: new Date(1050 * 1000)
        };

        const paymentsStore = {
            payments: [canonicalPayment],
            getPayments: jest.fn(),
            fetchPayments: jest.fn(),
            fetchPaymentsPage: jest
                .fn()
                .mockResolvedValueOnce({
                    payments: payPage1,
                    firstIndexOffset: '51',
                    lastIndexOffset: '100',
                    rawCount: 50
                })
                .mockResolvedValueOnce({
                    payments: payPage2,
                    firstIndexOffset: '1',
                    lastIndexOffset: '10',
                    rawCount: 10
                })
        };
        const invoicesStore = {
            invoices: [canonicalInvoice],
            getInvoices: jest.fn(),
            fetchInvoices: jest
                .fn()
                .mockResolvedValueOnce({
                    invoices: invPage1,
                    count: '100',
                    firstIndexOffset: '51',
                    lastIndexOffset: '100',
                    rawCount: 50
                })
                .mockResolvedValueOnce({
                    invoices: invPage2,
                    count: '5',
                    firstIndexOffset: '1',
                    lastIndexOffset: '5',
                    rawCount: 5
                })
        };
        const transactionsStore = {
            transactions: [canonicalTx],
            getTransactions: jest.fn(),
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1 && params?.start_height === -1) {
                    return { transactions: [unconfTx], rawCount: 1 };
                }
                if (params?.index_offset === 0) {
                    return {
                        transactions: txPage1,
                        firstIndex: '0',
                        lastIndex: '49',
                        rawCount: 50
                    };
                }
                return {
                    transactions: txPage2,
                    firstIndex: '50',
                    lastIndex: '52',
                    rawCount: 3
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: { version: '0.22.0-beta' } } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);

        expect(store.activity).toHaveLength(50);
        expect(store.activity[0]).toEqual(unconfTx);
        expect(store.hasMore).toBe(true);
        expect(store.hasLoadedForFilters(DEFAULT_FILTERS)).toBe(true);
        expect(
            store.hasLoadedForFilters({ ...DEFAULT_FILTERS, onChain: false })
        ).toBe(false);
        expect(paymentsStore.payments).toEqual([canonicalPayment]);
        expect(invoicesStore.invoices).toEqual([canonicalInvoice]);
        expect(transactionsStore.transactions).toEqual([canonicalTx]);
        expect(paymentsStore.getPayments).not.toHaveBeenCalled();

        // Drain the rest via loadMoreActivity
        while (store.hasMore) {
            await store.loadMoreActivity('en');
        }

        expect(store.activity).toHaveLength(169);
        expect(paymentsStore.fetchPaymentsPage).toHaveBeenNthCalledWith(2, {
            maxPayments: 50,
            reversed: true,
            indexOffset: 51
        });
        expect(invoicesStore.fetchInvoices).toHaveBeenNthCalledWith(2, {
            limit: 50,
            reversed: true,
            indexOffset: 51
        });
        expect(transactionsStore.fetchTransactionsPage).toHaveBeenCalledWith({
            start_height: -1,
            end_height: 1,
            index_offset: 50,
            max_transactions: 50
        });
    });

    it('skips fetching disabled sources when their filter toggles are off', async () => {
        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest
                .fn()
                .mockResolvedValue({ payments: [], rawCount: 0 })
        };
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest
                .fn()
                .mockResolvedValue({ invoices: [], count: 0, rawCount: 0 })
        };
        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest
                .fn()
                .mockResolvedValue({ transactions: [], rawCount: 0 })
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', {
            ...DEFAULT_FILTERS,
            onChain: false,
            sent: false
        });

        expect(paymentsStore.fetchPaymentsPage).not.toHaveBeenCalled();
        expect(transactionsStore.fetchTransactionsPage).not.toHaveBeenCalled();
        expect(invoicesStore.fetchInvoices).toHaveBeenCalledTimes(1);
    });

    it('uses offset pagination and date bounds on non-LND paged backends (CLN/NWC)', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(false);
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const page1 = makeItems('clnA-', 50, 1000, 1);
        const page2 = makeItems('clnB-', 10, 900, 1);
        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest
                .fn()
                .mockResolvedValueOnce({ payments: page1, rawCount: 50 })
                .mockResolvedValueOnce({ payments: page2, rawCount: 10 })
        };
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest
                .fn()
                .mockResolvedValue({ invoices: [], count: 0, rawCount: 0 })
        };

        const store = new ActivityStore(
            { implementation: 'cln-rest', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );
        const startDate = new Date(2024, 4, 10);
        const endDate = new Date(2024, 4, 12);

        await store.getActivityAndFilter('en', {
            ...DEFAULT_FILTERS,
            startDate,
            endDate
        });
        await store.loadMoreActivity('en');

        expect(paymentsStore.fetchPaymentsPage).toHaveBeenNthCalledWith(1, {
            creationDateStart: expect.any(Number),
            creationDateEnd: expect.any(Number),
            maxPayments: 50
        });
        expect(paymentsStore.fetchPaymentsPage).toHaveBeenNthCalledWith(2, {
            creationDateStart: expect.any(Number),
            creationDateEnd: expect.any(Number),
            maxPayments: 50,
            offset: 50
        });
        expect(store.activity).toHaveLength(60);
        expect(store.hasMore).toBe(false);
    });

    it('merges live invoice updates into paged activity without dropping older pages', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        const initialInvoices = makeItems('inv-', 50, 500, 1);
        const liveInvoice = {
            id: 'inv-live',
            r_hash: 'live-hash',
            getTimestamp: 600,
            getDate: new Date(600 * 1000)
        };
        const invoicesStore = {
            invoices: [],
            getInvoices: jest.fn().mockResolvedValue([]),
            fetchInvoices: jest
                .fn()
                .mockResolvedValueOnce({
                    invoices: initialInvoices,
                    count: '100',
                    firstIndexOffset: '51',
                    lastIndexOffset: '100',
                    rawCount: 50
                })
                .mockResolvedValueOnce({
                    invoices: [liveInvoice],
                    count: '101',
                    firstIndexOffset: '101',
                    lastIndexOffset: '101',
                    rawCount: 1
                })
        };
        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(store.activity).toHaveLength(50);

        await store.updateInvoices('en');
        expect(store.activity).toHaveLength(51);
        expect(store.activity[0]).toEqual(liveInvoice);
        expect(store.hasMore).toBe(true);
    });

    it('drains all pages for CSV export without mutating visible Activity state', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        const page1 = makeItems('p1-', 50, 1000, 1);
        const page2 = makeItems('p2-', 20, 900, 1);
        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest.fn(async (params: any) =>
                params?.indexOffset
                    ? {
                          payments: page2,
                          firstIndexOffset: '1',
                          lastIndexOffset: '20',
                          rawCount: 20
                      }
                    : {
                          payments: page1,
                          firstIndexOffset: '21',
                          lastIndexOffset: '70',
                          rawCount: 50
                      }
            )
        };
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest
                .fn()
                .mockResolvedValue({ invoices: [], count: 0, rawCount: 0 })
        };
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(store.activity).toHaveLength(50);

        const exported = await store.fetchAllFilteredActivityForExport();
        expect(exported.items).toHaveLength(70);
        expect(exported.truncated).toBe(false);
        expect(exported.cancelled).toBe(false);
        // Visible Activity list was not mutated by the export drain
        expect(store.activity).toHaveLength(50);
    });

    it('filters excluded local items before draining so large excluded local history does not hit the export limit', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        const page1 = makeItems('p1-', 50, 20000, 1);
        const page2 = makeItems('p2-', 20, 19900, 1);
        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest.fn(async (params: any) =>
                params?.indexOffset
                    ? {
                          payments: page2,
                          firstIndexOffset: '1',
                          lastIndexOffset: '20',
                          rawCount: 20
                      }
                    : {
                          payments: page1,
                          firstIndexOffset: '21',
                          lastIndexOffset: '70',
                          rawCount: 50
                      }
            )
        };
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest
                .fn()
                .mockResolvedValue({ invoices: [], count: 0, rawCount: 0 })
        };
        const swaps = Array.from({ length: 10050 }, (_, i) => {
            const swap = Object.create(Swap.prototype);
            swap.id = `swap-${i}`;
            swap.type = 'submarine';
            swap.status = 'transaction.claimed';
            Object.defineProperty(swap, 'getTimestamp', {
                value: 15000 - i
            });
            Object.defineProperty(swap, 'getDate', {
                value: new Date((15000 - i) * 1000)
            });
            return swap;
        });
        const fetchAndUpdateSwaps = jest.fn();
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps, fetchAndUpdateSwaps } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        const realFilterUtils = jest.requireActual(
            '../utils/ActivityFilterUtils'
        ).default;
        (ActivityFilterUtils.filterActivities as jest.Mock).mockImplementation(
            (items, filter) => realFilterUtils.filterActivities(items, filter)
        );
        try {
            const exported = await store.fetchAllFilteredActivityForExport({
                lightning: true,
                onChain: false,
                cashu: false,
                sent: true,
                received: false,
                unpaid: false,
                swaps: false,
                splices: false,
                lsps1: false,
                lsps7: false
            });

            expect(exported.items).toHaveLength(70);
            expect(exported.truncated).toBe(false);
            expect(exported.cancelled).toBe(false);
            expect(fetchAndUpdateSwaps).not.toHaveBeenCalled();
        } finally {
            (
                ActivityFilterUtils.filterActivities as jest.Mock
            ).mockImplementation((activity) => activity);
        }
    });

    it('supports continue and partial checkpoints in fetchAllFilteredActivityForExport', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        const page1 = makeItems('p1-', 50, 1000, 1);
        const page2 = makeItems('p2-', 50, 900, 1);
        const page3 = makeItems('p3-', 10, 800, 1);
        const makeStore = () =>
            new ActivityStore(
                { implementation: 'lnd', settings: {} } as any,
                {
                    payments: [],
                    fetchPaymentsPage: jest
                        .fn()
                        .mockResolvedValueOnce({
                            payments: page1,
                            firstIndexOffset: '61',
                            lastIndexOffset: '110',
                            rawCount: 50
                        })
                        .mockResolvedValueOnce({
                            payments: page2,
                            firstIndexOffset: '11',
                            lastIndexOffset: '60',
                            rawCount: 50
                        })
                        .mockResolvedValueOnce({
                            payments: page3,
                            firstIndexOffset: '1',
                            lastIndexOffset: '10',
                            rawCount: 10
                        })
                } as any,
                {
                    invoices: [],
                    fetchInvoices: jest.fn().mockResolvedValue({
                        invoices: [],
                        count: 0,
                        rawCount: 0
                    })
                } as any,
                { transactions: [] } as any,
                { checkPendingItems: jest.fn() } as any,
                { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
                { splices: [] } as any,
                { nodeInfo: {} } as any
            );

        const onContinue = jest.fn().mockResolvedValue('continue');
        const continued = await makeStore().fetchAllFilteredActivityForExport(
            undefined,
            { maxPagesPerChunk: 2, onLimitReached: onContinue }
        );
        expect(onContinue).toHaveBeenCalledWith(100);
        expect(continued.items).toHaveLength(110);
        expect(continued.truncated).toBe(false);
        expect(continued.cancelled).toBe(false);

        const onPartial = jest.fn().mockResolvedValue('partial');
        const partial = await makeStore().fetchAllFilteredActivityForExport(
            undefined,
            { maxPagesPerChunk: 2, onLimitReached: onPartial }
        );
        expect(onPartial).toHaveBeenCalledWith(100);
        expect(partial.items).toHaveLength(100);
        expect(partial.truncated).toBe(true);
        expect(partial.cancelled).toBe(false);
    });

    it('merges fresh head items on refreshActivityHead without discarding loaded pages', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        const page1Invoices = makeItems('inv-', 50, 500, 1);
        const page2Invoices = makeItems('inv-old-', 10, 400, 1);
        const paidInvoice = {
            id: 'inv-0',
            r_hash: 'inv-0',
            settled: true,
            getTimestamp: 600,
            getDate: new Date(600 * 1000)
        };
        page1Invoices[0] = {
            id: 'inv-0',
            r_hash: 'inv-0',
            settled: false,
            getTimestamp: 500,
            getDate: new Date(500 * 1000)
        } as any;
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest
                .fn()
                .mockResolvedValueOnce({
                    invoices: page1Invoices,
                    count: '60',
                    firstIndexOffset: '11',
                    lastIndexOffset: '60',
                    rawCount: 50
                })
                .mockResolvedValueOnce({
                    invoices: page2Invoices,
                    count: '10',
                    firstIndexOffset: '1',
                    lastIndexOffset: '10',
                    rawCount: 10
                })
                .mockResolvedValueOnce({
                    invoices: [paidInvoice, ...page1Invoices.slice(1)],
                    count: '60',
                    firstIndexOffset: '11',
                    lastIndexOffset: '60',
                    rawCount: 50
                })
        };
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        await store.loadMoreActivity('en');
        expect(store.activity).toHaveLength(60);

        await store.refreshActivityHead('en');

        expect(store.activity).toHaveLength(60);
        expect((store.activity[0] as any).settled).toBe(true);
        expect((store.activity[0] as any).r_hash).toBe('inv-0');
    });

    it('refreshes unpaged backends on refreshActivityHead without clearing existing activity first', async () => {
        (BackendUtils.supportsActivityPaging as jest.Mock).mockReturnValue(
            false
        );
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(false);
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const invBefore = {
            id: 'inv-1',
            settled: false,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const invAfter = {
            id: 'inv-1',
            settled: true,
            getTimestamp: 200,
            getDate: new Date(200 * 1000)
        };
        const invoicesStore: any = {
            invoices: [invBefore],
            getInvoices: jest.fn(async () => {
                invoicesStore.invoices = [invAfter];
            })
        };
        const store = new ActivityStore(
            { implementation: 'ldk-node', settings: {} } as any,
            { payments: [], getPayments: jest.fn() } as any,
            invoicesStore,
            { transactions: [], getTransactions: jest.fn() } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(store.activity).toHaveLength(1);

        invoicesStore.invoices = [invBefore];
        await store.refreshActivityHead('en');

        expect(store.activity).toHaveLength(1);
        expect((store.activity[0] as any).settled).toBe(true);
    });

    it('rejects fetchAllFilteredActivityForExport when any paged source fails', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);
        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest.fn().mockResolvedValue({
                payments: makeItems('p1-', 2, 1000, 1),
                firstIndexOffset: '1',
                lastIndexOffset: '2',
                rawCount: 2
            })
        };
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest
                .fn()
                .mockRejectedValue(new Error('invoices unavailable'))
        };
        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await expect(store.fetchAllFilteredActivityForExport()).rejects.toThrow(
            'invoices unavailable'
        );
    });

    it('detects a focus-refresh gap after >1 page of new invoices and exports all records', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const makeIndexedInvoice = (index: number) => ({
            id: `inv-${index}`,
            r_hash: `inv-${index}`,
            add_index: String(index),
            getTimestamp: index * 10,
            getDate: new Date(index * 10 * 1000)
        });

        // Start with 10 invoices (indices 1..10), then add 51 newer ones (11..61)
        let allInvoices = Array.from({ length: 10 }, (_, i) =>
            makeIndexedInvoice(10 - i)
        );

        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async (params: any) => {
                const limit = params?.limit ?? 50;
                const offset = params?.indexOffset;
                const eligible =
                    offset !== undefined
                        ? allInvoices.filter(
                              (inv) => Number(inv.add_index) < Number(offset)
                          )
                        : allInvoices;
                const slice = eligible.slice(0, limit);
                const oldest = slice[slice.length - 1];
                const newest = slice[0];
                return {
                    invoices: slice,
                    count: String(allInvoices.length),
                    firstIndexOffset: oldest ? oldest.add_index : '0',
                    lastIndexOffset: newest ? newest.add_index : '0',
                    rawCount: slice.length
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(store.activity).toHaveLength(10);
        expect(store.hasMore).toBe(false);

        // 51 new invoices arrive while away (total 61)
        const newerInvoices = Array.from({ length: 51 }, (_, i) =>
            makeIndexedInvoice(61 - i)
        );
        allInvoices = newerInvoices.concat(allInvoices);

        await store.refreshActivityHead('en');

        // Visible list resets cleanly to page 1 with hasMore=true instead of
        // leaving a silent gap at inv-11 with hasMore=false
        expect(store.activity).toHaveLength(50);
        expect((store.activity[0] as any).id).toBe('inv-61');
        expect((store.activity[49] as any).id).toBe('inv-12');
        expect(store.hasMore).toBe(true);

        // Export without filter overrides returns all 61 records with no gap
        const exported = await store.fetchAllFilteredActivityForExport();
        expect(exported.items).toHaveLength(61);
        expect(exported.truncated).toBe(false);
        expect(exported.cancelled).toBe(false);
        expect(exported.items.map((x: any) => x.id)).toContain('inv-11');

        // Scrolling loads the remaining 11 items including inv-11
        await store.loadMoreActivity('en');
        expect(store.activity).toHaveLength(61);
        expect(store.hasMore).toBe(false);
        expect(store.activity.map((x: any) => x.id)).toContain('inv-11');
    });

    it('detects a per-source focus-refresh gap even when another source overlaps completely', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const stablePayments = makeItems('pay-', 50, 2000, 1);
        const initialInvoices = makeItems('inv-old-', 10, 500, 1);
        const newerInvoices = makeItems('inv-new-', 51, 3000, 1);
        let currentInvoices = initialInvoices;

        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest.fn(async () => ({
                payments: stablePayments,
                firstIndexOffset: '1',
                lastIndexOffset: '50',
                rawCount: 50
            }))
        };
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async (params: any) => {
                if (params?.indexOffset) {
                    const tail = currentInvoices.slice(50);
                    return {
                        invoices: tail,
                        count: String(tail.length),
                        firstIndexOffset: '1',
                        lastIndexOffset: String(tail.length),
                        rawCount: tail.length
                    };
                }
                const head = currentInvoices.slice(0, 50);
                const hasMore = currentInvoices.length > 50;
                return {
                    invoices: head,
                    count: String(currentInvoices.length),
                    firstIndexOffset: hasMore ? '12' : '1',
                    lastIndexOffset: String(currentInvoices.length),
                    rawCount: head.length
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        await store.loadMoreActivity('en');
        expect(store.activity).toHaveLength(60);
        expect(store.hasMore).toBe(false);

        // Payments stay identical, while 51 new invoices arrive
        currentInvoices = newerInvoices.concat(initialInvoices);
        await store.refreshActivityHead('en');

        expect(store.hasMore).toBe(true);
        while (store.hasMore) {
            await store.loadMoreActivity('en');
        }
        expect(store.activity).toHaveLength(111);
    });

    it('does not false-trigger a gap reload when a source page is buffered behind newer items', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const newerPayments = makeItems('pay-', 50, 2000, 1);
        const olderInvoices = makeItems('inv-', 50, 500, 1);

        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest.fn(async () => ({
                payments: newerPayments,
                firstIndexOffset: '11',
                lastIndexOffset: '60',
                rawCount: 50
            }))
        };
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async () => ({
                invoices: olderInvoices,
                count: '60',
                firstIndexOffset: '11',
                lastIndexOffset: '60',
                rawCount: 50
            }))
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        // All 50 invoices are buffered behind the 50 newer payments
        expect(store.activity).toHaveLength(50);
        expect(paymentsStore.fetchPaymentsPage).toHaveBeenCalledTimes(1);
        expect(invoicesStore.fetchInvoices).toHaveBeenCalledTimes(1);

        await store.refreshActivityHead('en');

        // Exactly one refresh call per source (no redundant gap-reload fetch)
        expect(paymentsStore.fetchPaymentsPage).toHaveBeenCalledTimes(2);
        expect(invoicesStore.fetchInvoices).toHaveBeenCalledTimes(2);
    });

    it('drains via a dedicated export pager even when visible hasMore is false', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        let allInvoices = makeItems('inv-', 10, 500, 1);
        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async () => ({
                invoices: allInvoices,
                count: String(allInvoices.length),
                firstIndexOffset: '1',
                lastIndexOffset: String(allInvoices.length),
                rawCount: allInvoices.length
            }))
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(store.activity).toHaveLength(10);
        expect(store.hasMore).toBe(false);

        // New invoice settles on backend before export without focus refresh
        allInvoices = [
            {
                id: 'inv-fresh',
                r_hash: 'inv-fresh',
                getTimestamp: 600,
                getDate: new Date(600 * 1000)
            } as any,
            ...allInvoices
        ];

        const exported = await store.fetchAllFilteredActivityForExport();
        expect(exported.items).toHaveLength(11);
        expect(exported.truncated).toBe(false);
        expect(exported.cancelled).toBe(false);
        // Visible list was not mutated
        expect(store.activity).toHaveLength(10);
    });

    it('does not let a slower overlapping focus gap reload overwrite a newer refresh', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const makeIndexedInvoice = (index: number) => ({
            id: `inv-${index}`,
            r_hash: `inv-${index}`,
            add_index: String(index),
            getTimestamp: index * 10,
            getDate: new Date(index * 10 * 1000)
        });

        let allInvoices = Array.from({ length: 10 }, (_, i) =>
            makeIndexedInvoice(10 - i)
        );

        const buildPage = (source: any[], params: any) => {
            const limit = params?.limit ?? 50;
            const offset = params?.indexOffset;
            const eligible =
                offset !== undefined
                    ? source.filter(
                          (inv) => Number(inv.add_index) < Number(offset)
                      )
                    : source;
            const slice = eligible.slice(0, limit);
            const oldest = slice[slice.length - 1];
            const newest = slice[0];
            return {
                invoices: slice,
                count: String(source.length),
                firstIndexOffset: oldest ? oldest.add_index : '0',
                lastIndexOffset: newest ? newest.add_index : '0',
                rawCount: slice.length
            };
        };

        let invoiceCallCount = 0;
        let resolveDelayedReload!: (value: any) => void;
        let notifyDelayedReloadStarted!: () => void;
        const delayedReloadStarted = new Promise<void>((resolve) => {
            notifyDelayedReloadStarted = resolve;
        });

        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async (params: any) => {
                invoiceCallCount++;
                // Call 1: initial load (10 items)
                // Call 2: refresh #1 head check (61 items -> detects gap)
                // Call 3: refresh #1 gap reload (delay until refresh #2 commits)
                if (invoiceCallCount === 3) {
                    const snapshot = allInvoices.slice();
                    notifyDelayedReloadStarted();
                    return new Promise((resolve) => {
                        resolveDelayedReload = () =>
                            resolve(buildPage(snapshot, params));
                    });
                }
                return buildPage(allInvoices, params);
            })
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(store.activity).toHaveLength(10);

        // Add 51 newer invoices (11..61) and start refresh #1
        allInvoices = Array.from({ length: 51 }, (_, i) =>
            makeIndexedInvoice(61 - i)
        ).concat(allInvoices);
        const firstRefresh = store.refreshActivityHead('en');
        await delayedReloadStarted;

        // Add inv-62 and let refresh #2 complete before refresh #1's reload resolves
        allInvoices = [makeIndexedInvoice(62), ...allInvoices];
        await store.refreshActivityHead('en');

        expect(store.activity).toHaveLength(50);
        expect((store.activity[0] as any).id).toBe('inv-62');

        // Now complete refresh #1's delayed reload (newest = inv-61)
        resolveDelayedReload(undefined);
        await firstRefresh;

        expect(store.activity).toHaveLength(50);
        expect((store.activity[0] as any).id).toBe('inv-62');
        expect((store.filteredActivity[0] as any).id).toBe('inv-62');
    });

    it('keeps previously loaded activity when a gap reload hits a transient source failure', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const makeIndexedInvoice = (index: number) => ({
            id: `inv-${index}`,
            r_hash: `inv-${index}`,
            add_index: String(index),
            getTimestamp: index * 10,
            getDate: new Date(index * 10 * 1000)
        });

        let allInvoices = Array.from({ length: 10 }, (_, i) =>
            makeIndexedInvoice(10 - i)
        );
        let failNextReload = false;
        let callIndex = 0;

        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async (params: any) => {
                callIndex++;
                if (failNextReload && callIndex === 3) {
                    throw new Error('transient backend error');
                }
                const limit = params?.limit ?? 50;
                const offset = params?.indexOffset;
                const eligible =
                    offset !== undefined
                        ? allInvoices.filter(
                              (inv) => Number(inv.add_index) < Number(offset)
                          )
                        : allInvoices;
                const slice = eligible.slice(0, limit);
                const oldest = slice[slice.length - 1];
                const newest = slice[0];
                return {
                    invoices: slice,
                    count: String(allInvoices.length),
                    firstIndexOffset: oldest ? oldest.add_index : '0',
                    lastIndexOffset: newest ? newest.add_index : '0',
                    rawCount: slice.length
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(store.activity).toHaveLength(10);
        expect(store.hasMore).toBe(false);

        // 51 newer invoices arrive; head check detects the gap, then reload rejects
        allInvoices = Array.from({ length: 51 }, (_, i) =>
            makeIndexedInvoice(61 - i)
        ).concat(allInvoices);
        failNextReload = true;

        await store.refreshActivityHead('en');

        // Existing 10 invoices remain visible instead of dropping to 0
        expect(store.activity).toHaveLength(10);
        expect(store.filteredActivity).toHaveLength(10);
        expect((store.activity[0] as any).id).toBe('inv-10');
        expect(store.hasMore).toBe(false);
        expect(store.loadMoreError).toBe(false);

        // Subsequent focus refresh retries cleanly once the backend recovers
        failNextReload = false;
        await store.refreshActivityHead('en');

        expect(store.activity).toHaveLength(50);
        expect((store.activity[0] as any).id).toBe('inv-61');
        expect(store.hasMore).toBe(true);
    });

    it('ignores a slower overlapping non-gap focus refresh after a newer refresh completes', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const staleInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: false,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const settledInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: true,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };

        let callCount = 0;
        let resolveFirstRefresh!: () => void;
        let notifyFirstRefreshStarted!: () => void;
        const firstRefreshStarted = new Promise<void>((resolve) => {
            notifyFirstRefreshStarted = resolve;
        });

        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async () => {
                callCount++;
                if (callCount === 1) {
                    return {
                        invoices: [staleInvoice],
                        count: '1',
                        firstIndexOffset: '1',
                        lastIndexOffset: '1',
                        rawCount: 1
                    };
                }
                if (callCount === 2) {
                    notifyFirstRefreshStarted();
                    return new Promise((resolve) => {
                        resolveFirstRefresh = () =>
                            resolve({
                                invoices: [staleInvoice],
                                count: '1',
                                firstIndexOffset: '1',
                                lastIndexOffset: '1',
                                rawCount: 1
                            });
                    });
                }
                return {
                    invoices: [settledInvoice],
                    count: '1',
                    firstIndexOffset: '1',
                    lastIndexOffset: '1',
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lnd', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect((store.activity[0] as any).settled).toBe(false);

        const firstRefresh = store.refreshActivityHead('en');
        await firstRefreshStarted;

        await store.refreshActivityHead('en');
        expect((store.activity[0] as any).settled).toBe(true);

        resolveFirstRefresh();
        await firstRefresh;

        // Stale first refresh did not revert the settled state
        expect((store.activity[0] as any).settled).toBe(true);
    });

    it('ignores a slower updateInvoices response after a newer updateInvoices completes', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const unpaidInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: false,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const settledInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: true,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };

        let callCount = 0;
        let resolveFirstUpdate!: () => void;
        let notifyFirstUpdateStarted!: () => void;
        const firstUpdateStarted = new Promise<void>((resolve) => {
            notifyFirstUpdateStarted = resolve;
        });

        const invoicesStore = {
            invoices: [],
            getInvoices: jest.fn().mockResolvedValue([]),
            fetchInvoices: jest.fn(async () => {
                callCount++;
                if (callCount === 1) {
                    return {
                        invoices: [unpaidInvoice],
                        count: '1',
                        firstIndexOffset: '1',
                        lastIndexOffset: '1',
                        rawCount: 1
                    };
                }
                if (callCount === 2) {
                    notifyFirstUpdateStarted();
                    return new Promise((resolve) => {
                        resolveFirstUpdate = () =>
                            resolve({
                                invoices: [unpaidInvoice],
                                count: '1',
                                firstIndexOffset: '1',
                                lastIndexOffset: '1',
                                rawCount: 1
                            });
                    });
                }
                return {
                    invoices: [settledInvoice],
                    count: '1',
                    firstIndexOffset: '1',
                    lastIndexOffset: '1',
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect((store.activity[0] as any).settled).toBe(false);

        const firstUpdate = store.updateInvoices('en');
        await firstUpdateStarted;

        await store.updateInvoices('en');
        expect((store.activity[0] as any).settled).toBe(true);

        resolveFirstUpdate();
        await firstUpdate;

        expect((store.activity[0] as any).settled).toBe(true);
        expect((store.filteredActivity[0] as any).settled).toBe(true);
    });

    it('ignores a slower updateTransactions response after a newer updateTransactions completes', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        const oneConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 1,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const twoConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 2,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };

        let confirmedCallCount = 0;
        let resolveFirstUpdate!: () => void;
        let notifyFirstUpdateStarted!: () => void;
        const firstUpdateStarted = new Promise<void>((resolve) => {
            notifyFirstUpdateStarted = resolve;
        });

        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1) {
                    return { transactions: [], rawCount: 0 };
                }
                confirmedCallCount++;
                if (confirmedCallCount === 1) {
                    return {
                        transactions: [oneConfTx],
                        lastIndex: 0,
                        rawCount: 1
                    };
                }
                if (confirmedCallCount === 2) {
                    notifyFirstUpdateStarted();
                    return new Promise((resolve) => {
                        resolveFirstUpdate = () =>
                            resolve({
                                transactions: [oneConfTx],
                                lastIndex: 0,
                                rawCount: 1
                            });
                    });
                }
                return {
                    transactions: [twoConfTx],
                    lastIndex: 0,
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            {
                invoices: [],
                fetchInvoices: jest
                    .fn()
                    .mockResolvedValue({ invoices: [], count: 0, rawCount: 0 })
            } as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect((store.activity[0] as any).num_confirmations).toBe(1);

        const firstUpdate = store.updateTransactions('en');
        await firstUpdateStarted;

        await store.updateTransactions('en');
        expect((store.activity[0] as any).num_confirmations).toBe(2);

        resolveFirstUpdate();
        await firstUpdate;

        expect((store.activity[0] as any).num_confirmations).toBe(2);
        expect((store.filteredActivity[0] as any).num_confirmations).toBe(2);
    });

    it('discards stale invoices from refreshActivityHead when updateInvoices finishes first while keeping fresh payments', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const unpaidInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: false,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const settledInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: true,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const newPayment = {
            payment_hash: 'pay-new',
            getTimestamp: 200,
            getDate: new Date(200 * 1000)
        };

        let invoiceCallCount = 0;
        let resolveHeadInvoices!: () => void;
        let notifyHeadInvoicesStarted!: () => void;
        const headInvoicesStarted = new Promise<void>((resolve) => {
            notifyHeadInvoicesStarted = resolve;
        });

        const paymentsStore = {
            payments: [],
            fetchPaymentsPage: jest
                .fn()
                .mockResolvedValueOnce({ payments: [], rawCount: 0 })
                .mockResolvedValueOnce({
                    payments: [newPayment],
                    firstIndexOffset: '1',
                    lastIndexOffset: '1',
                    rawCount: 1
                })
        };
        const invoicesStore = {
            invoices: [],
            getInvoices: jest.fn().mockResolvedValue([]),
            fetchInvoices: jest.fn(async () => {
                invoiceCallCount++;
                if (invoiceCallCount === 1) {
                    return {
                        invoices: [unpaidInvoice],
                        count: '1',
                        firstIndexOffset: '1',
                        lastIndexOffset: '1',
                        rawCount: 1
                    };
                }
                if (invoiceCallCount === 2) {
                    notifyHeadInvoicesStarted();
                    return new Promise((resolve) => {
                        resolveHeadInvoices = () =>
                            resolve({
                                invoices: [unpaidInvoice],
                                count: '1',
                                firstIndexOffset: '1',
                                lastIndexOffset: '1',
                                rawCount: 1
                            });
                    });
                }
                return {
                    invoices: [settledInvoice],
                    count: '1',
                    firstIndexOffset: '1',
                    lastIndexOffset: '1',
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            paymentsStore as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect((store.activity[0] as any).settled).toBe(false);

        const headRefresh = store.refreshActivityHead('en');
        await headInvoicesStarted;

        await store.updateInvoices('en');
        expect((store.activity[0] as any).settled).toBe(true);

        resolveHeadInvoices();
        await headRefresh;

        const invoice = store.activity.find(
            (item: any) => item.r_hash === 'inv-1'
        ) as any;
        const payment = store.activity.find(
            (item: any) => item.payment_hash === 'pay-new'
        ) as any;
        expect(invoice.settled).toBe(true);
        expect(payment).toBeDefined();
    });

    it('ignores a slower updateInvoices response after refreshActivityHead completes', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(false);

        const unpaidInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: false,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const settledInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: true,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };

        let invoiceCallCount = 0;
        let resolveLiveUpdate!: () => void;
        let notifyLiveUpdateStarted!: () => void;
        const liveUpdateStarted = new Promise<void>((resolve) => {
            notifyLiveUpdateStarted = resolve;
        });

        const invoicesStore = {
            invoices: [],
            getInvoices: jest.fn().mockResolvedValue([]),
            fetchInvoices: jest.fn(async () => {
                invoiceCallCount++;
                if (invoiceCallCount === 1) {
                    return {
                        invoices: [unpaidInvoice],
                        count: '1',
                        firstIndexOffset: '1',
                        lastIndexOffset: '1',
                        rawCount: 1
                    };
                }
                if (invoiceCallCount === 2) {
                    notifyLiveUpdateStarted();
                    return new Promise((resolve) => {
                        resolveLiveUpdate = () =>
                            resolve({
                                invoices: [unpaidInvoice],
                                count: '1',
                                firstIndexOffset: '1',
                                lastIndexOffset: '1',
                                rawCount: 1
                            });
                    });
                }
                return {
                    invoices: [settledInvoice],
                    count: '1',
                    firstIndexOffset: '1',
                    lastIndexOffset: '1',
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            { transactions: [] } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect((store.activity[0] as any).settled).toBe(false);

        const liveUpdate = store.updateInvoices('en');
        await liveUpdateStarted;

        await store.refreshActivityHead('en');
        expect((store.activity[0] as any).settled).toBe(true);

        resolveLiveUpdate();
        await liveUpdate;

        expect((store.activity[0] as any).settled).toBe(true);
        expect((store.filteredActivity[0] as any).settled).toBe(true);
    });

    it('discards stale transactions from refreshActivityHead when updateTransactions finishes first while keeping fresh invoices', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        const oneConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 1,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const twoConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 2,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const settledInvoice = {
            id: 'inv-new',
            r_hash: 'inv-new',
            settled: true,
            getTimestamp: 200,
            getDate: new Date(200 * 1000)
        };

        let confirmedCallCount = 0;
        let resolveHeadTx!: () => void;
        let notifyHeadTxStarted!: () => void;
        const headTxStarted = new Promise<void>((resolve) => {
            notifyHeadTxStarted = resolve;
        });

        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest
                .fn()
                .mockResolvedValueOnce({ invoices: [], count: 0, rawCount: 0 })
                .mockResolvedValueOnce({
                    invoices: [settledInvoice],
                    count: '1',
                    firstIndexOffset: '1',
                    lastIndexOffset: '1',
                    rawCount: 1
                })
        };
        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1) {
                    return { transactions: [], rawCount: 0 };
                }
                confirmedCallCount++;
                if (confirmedCallCount === 1) {
                    return {
                        transactions: [oneConfTx],
                        lastIndex: 0,
                        rawCount: 1
                    };
                }
                if (confirmedCallCount === 2) {
                    notifyHeadTxStarted();
                    return new Promise((resolve) => {
                        resolveHeadTx = () =>
                            resolve({
                                transactions: [oneConfTx],
                                lastIndex: 0,
                                rawCount: 1
                            });
                    });
                }
                return {
                    transactions: [twoConfTx],
                    lastIndex: 0,
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect((store.activity[0] as any).num_confirmations).toBe(1);

        const headRefresh = store.refreshActivityHead('en');
        await headTxStarted;

        await store.updateTransactions('en');
        expect((store.activity[0] as any).num_confirmations).toBe(2);

        resolveHeadTx();
        await headRefresh;

        const tx = store.activity.find(
            (item: any) => item.tx_hash === 'tx-1'
        ) as any;
        const invoice = store.activity.find(
            (item: any) => item.r_hash === 'inv-new'
        ) as any;
        expect(tx.num_confirmations).toBe(2);
        expect(invoice.settled).toBe(true);
    });

    it('ignores a slower updateTransactions response after refreshActivityHead completes', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        const oneConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 1,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const twoConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 2,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };

        let confirmedCallCount = 0;
        let resolveLiveUpdate!: () => void;
        let notifyLiveUpdateStarted!: () => void;
        const liveUpdateStarted = new Promise<void>((resolve) => {
            notifyLiveUpdateStarted = resolve;
        });

        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1) {
                    return { transactions: [], rawCount: 0 };
                }
                confirmedCallCount++;
                if (confirmedCallCount === 1) {
                    return {
                        transactions: [oneConfTx],
                        lastIndex: 0,
                        rawCount: 1
                    };
                }
                if (confirmedCallCount === 2) {
                    notifyLiveUpdateStarted();
                    return new Promise((resolve) => {
                        resolveLiveUpdate = () =>
                            resolve({
                                transactions: [oneConfTx],
                                lastIndex: 0,
                                rawCount: 1
                            });
                    });
                }
                return {
                    transactions: [twoConfTx],
                    lastIndex: 0,
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            {
                invoices: [],
                fetchInvoices: jest
                    .fn()
                    .mockResolvedValue({ invoices: [], count: 0, rawCount: 0 })
            } as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect((store.activity[0] as any).num_confirmations).toBe(1);

        const liveUpdate = store.updateTransactions('en');
        await liveUpdateStarted;

        await store.refreshActivityHead('en');
        expect((store.activity[0] as any).num_confirmations).toBe(2);

        resolveLiveUpdate();
        await liveUpdate;

        expect((store.activity[0] as any).num_confirmations).toBe(2);
        expect((store.filteredActivity[0] as any).num_confirmations).toBe(2);
    });

    it('allows concurrent updateInvoices and updateTransactions to commit independently', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        const unpaidInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: false,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const settledInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: true,
            getTimestamp: 100,
            getDate: new Date(100 * 1000)
        };
        const oneConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 1,
            getTimestamp: 90,
            getDate: new Date(90 * 1000)
        };
        const twoConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 2,
            getTimestamp: 90,
            getDate: new Date(90 * 1000)
        };

        let invoiceCallCount = 0;
        let resolveInvoiceUpdate!: () => void;
        let notifyInvoiceUpdateStarted!: () => void;
        const invoiceUpdateStarted = new Promise<void>((resolve) => {
            notifyInvoiceUpdateStarted = resolve;
        });

        const invoicesStore = {
            invoices: [],
            getInvoices: jest.fn().mockResolvedValue([]),
            fetchInvoices: jest.fn(async () => {
                invoiceCallCount++;
                if (invoiceCallCount === 1) {
                    return {
                        invoices: [unpaidInvoice],
                        count: '1',
                        firstIndexOffset: '1',
                        lastIndexOffset: '1',
                        rawCount: 1
                    };
                }
                notifyInvoiceUpdateStarted();
                return new Promise((resolve) => {
                    resolveInvoiceUpdate = () =>
                        resolve({
                            invoices: [settledInvoice],
                            count: '1',
                            firstIndexOffset: '1',
                            lastIndexOffset: '1',
                            rawCount: 1
                        });
                });
            })
        };

        let confirmedCallCount = 0;
        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1) {
                    return { transactions: [], rawCount: 0 };
                }
                confirmedCallCount++;
                return {
                    transactions: [
                        confirmedCallCount === 1 ? oneConfTx : twoConfTx
                    ],
                    lastIndex: 0,
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);

        const invoiceUpdate = store.updateInvoices('en');
        await invoiceUpdateStarted;

        await store.updateTransactions('en');
        resolveInvoiceUpdate();
        await invoiceUpdate;

        const invoice = store.activity.find(
            (item: any) => item.r_hash === 'inv-1'
        ) as any;
        const tx = store.activity.find(
            (item: any) => item.tx_hash === 'tx-1'
        ) as any;
        expect(invoice.settled).toBe(true);
        expect(tx.num_confirmations).toBe(2);
    });

    it('retries a focus gap reload instead of reverting a concurrent live update on another source', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        const makeIndexedInvoice = (index: number) => ({
            id: `inv-${index}`,
            r_hash: `inv-${index}`,
            add_index: String(index),
            getTimestamp: index * 10,
            getDate: new Date(index * 10 * 1000)
        });

        let allInvoices = Array.from({ length: 10 }, (_, i) =>
            makeIndexedInvoice(10 - i)
        );
        const oneConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 1,
            getTimestamp: 550,
            getDate: new Date(550 * 1000)
        };
        const twoConfTx = {
            tx_hash: 'tx-1',
            num_confirmations: 2,
            getTimestamp: 550,
            getDate: new Date(550 * 1000)
        };
        let currentTx = oneConfTx;

        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async (params: any) => {
                const limit = params?.limit ?? 50;
                const offset = params?.indexOffset;
                const eligible =
                    offset !== undefined
                        ? allInvoices.filter(
                              (inv) => Number(inv.add_index) < Number(offset)
                          )
                        : allInvoices;
                const slice = eligible.slice(0, limit);
                const oldest = slice[slice.length - 1];
                const newest = slice[0];
                return {
                    invoices: slice,
                    count: String(allInvoices.length),
                    firstIndexOffset: oldest ? oldest.add_index : '0',
                    lastIndexOffset: newest ? newest.add_index : '0',
                    rawCount: slice.length
                };
            })
        };

        let confirmedCallCount = 0;
        let resolveDelayedReloadTx!: () => void;
        let notifyDelayedReloadTxStarted!: () => void;
        const delayedReloadTxStarted = new Promise<void>((resolve) => {
            notifyDelayedReloadTxStarted = resolve;
        });

        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1) {
                    return { transactions: [], rawCount: 0 };
                }
                confirmedCallCount++;
                // Call 1: initial load
                // Call 2: refreshActivityHead head check
                // Call 3: gap reload attempt 1 (delay with stale 1-conf tx)
                if (confirmedCallCount === 3) {
                    const staleTx = currentTx;
                    notifyDelayedReloadTxStarted();
                    return new Promise((resolve) => {
                        resolveDelayedReloadTx = () =>
                            resolve({
                                transactions: [staleTx],
                                lastIndex: 0,
                                rawCount: 1
                            });
                    });
                }
                return {
                    transactions: [currentTx],
                    lastIndex: 0,
                    rawCount: 1
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(
            (store.activity.find((i: any) => i.tx_hash === 'tx-1') as any)
                .num_confirmations
        ).toBe(1);

        // Add 51 newer invoices to trigger a gap reload on focus refresh
        allInvoices = Array.from({ length: 51 }, (_, i) =>
            makeIndexedInvoice(61 - i)
        ).concat(allInvoices);

        const headRefresh = store.refreshActivityHead('en');
        await delayedReloadTxStarted;

        // While the gap reload's tx fetch is delayed, live update bumps tx-1 to 2 confs
        currentTx = twoConfTx;
        await store.updateTransactions('en');
        expect(
            (store.activity.find((i: any) => i.tx_hash === 'tx-1') as any)
                .num_confirmations
        ).toBe(2);

        // Resolve the stale 1-conf tx response from attempt 1; reload should retry
        resolveDelayedReloadTx();
        await headRefresh;

        const tx = store.activity.find(
            (item: any) => item.tx_hash === 'tx-1'
        ) as any;
        const filteredTx = store.filteredActivity.find(
            (item: any) => item.tx_hash === 'tx-1'
        ) as any;
        expect(tx.num_confirmations).toBe(2);
        expect(filteredTx.num_confirmations).toBe(2);
        expect((store.activity[0] as any).id).toBe('inv-61');
        expect((store.filteredActivity[0] as any).id).toBe('inv-61');
        expect(store.hasMore).toBe(true);
    });

    it('retries a live transaction gap reload instead of reverting a concurrent live invoice update', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        const makeTx = (index: number) => ({
            tx_hash: `tx-${index}`,
            num_confirmations: 1,
            getTimestamp: index * 10,
            getDate: new Date(index * 10 * 1000)
        });

        let allTxs = Array.from({ length: 10 }, (_, i) => makeTx(10 - i));
        const unpaidInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: false,
            getTimestamp: 550,
            getDate: new Date(550 * 1000)
        };
        const settledInvoice = {
            id: 'inv-1',
            r_hash: 'inv-1',
            settled: true,
            getTimestamp: 550,
            getDate: new Date(550 * 1000)
        };
        let currentInvoice = unpaidInvoice;

        let invoiceCallCount = 0;
        let resolveDelayedReloadInvoices!: () => void;
        let notifyDelayedReloadInvoicesStarted!: () => void;
        const delayedReloadInvoicesStarted = new Promise<void>((resolve) => {
            notifyDelayedReloadInvoicesStarted = resolve;
        });

        const invoicesStore = {
            invoices: [],
            getInvoices: jest.fn().mockResolvedValue([]),
            fetchInvoices: jest.fn(async () => {
                invoiceCallCount++;
                // Call 1: initial load
                // Call 2: tx gap reload attempt 1 (delay with stale unpaid invoice)
                if (invoiceCallCount === 2) {
                    const staleInvoice = currentInvoice;
                    notifyDelayedReloadInvoicesStarted();
                    return new Promise((resolve) => {
                        resolveDelayedReloadInvoices = () =>
                            resolve({
                                invoices: [staleInvoice],
                                count: '1',
                                firstIndexOffset: '1',
                                lastIndexOffset: '1',
                                rawCount: 1
                            });
                    });
                }
                return {
                    invoices: [currentInvoice],
                    count: '1',
                    firstIndexOffset: '1',
                    lastIndexOffset: '1',
                    rawCount: 1
                };
            })
        };

        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1) {
                    return { transactions: [], rawCount: 0 };
                }
                const offset = params?.index_offset ?? 0;
                const limit = params?.max_transactions ?? 50;
                const slice = allTxs.slice(offset, offset + limit);
                return {
                    transactions: slice,
                    lastIndex:
                        slice.length > 0 ? offset + slice.length - 1 : offset,
                    rawCount: slice.length
                };
            })
        };

        const store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);
        expect(
            (store.activity.find((i: any) => i.r_hash === 'inv-1') as any)
                .settled
        ).toBe(false);

        // Add 51 newer confirmed transactions so updateTransactions detects a gap
        allTxs = Array.from({ length: 51 }, (_, i) => makeTx(61 - i)).concat(
            allTxs
        );

        const txUpdate = store.updateTransactions('en');
        await delayedReloadInvoicesStarted;

        // While the tx gap reload is delayed, live updateInvoices settles inv-1
        currentInvoice = settledInvoice;
        await store.updateInvoices('en');
        expect(
            (store.activity.find((i: any) => i.r_hash === 'inv-1') as any)
                .settled
        ).toBe(true);

        resolveDelayedReloadInvoices();
        await txUpdate;

        const inv = store.activity.find(
            (item: any) => item.r_hash === 'inv-1'
        ) as any;
        expect(inv.settled).toBe(true);
        expect((store.activity[0] as any).tx_hash).toBe('tx-61');
        expect(store.hasMore).toBe(true);
    });

    it('stops retrying a gap reload after the retry bound without reverting newer live updates', async () => {
        (BackendUtils.supportsOnchainSends as jest.Mock).mockReturnValue(true);

        const makeIndexedInvoice = (index: number) => ({
            id: `inv-${index}`,
            r_hash: `inv-${index}`,
            add_index: String(index),
            getTimestamp: index * 10,
            getDate: new Date(index * 10 * 1000)
        });

        let allInvoices = Array.from({ length: 10 }, (_, i) =>
            makeIndexedInvoice(10 - i)
        );
        let currentConfirmations = 1;
        const makeTx = (confirmations: number) => ({
            tx_hash: 'tx-1',
            num_confirmations: confirmations,
            getTimestamp: 550,
            getDate: new Date(550 * 1000)
        });

        const invoicesStore = {
            invoices: [],
            fetchInvoices: jest.fn(async (params: any) => {
                const limit = params?.limit ?? 50;
                const offset = params?.indexOffset;
                const eligible =
                    offset !== undefined
                        ? allInvoices.filter(
                              (inv) => Number(inv.add_index) < Number(offset)
                          )
                        : allInvoices;
                const slice = eligible.slice(0, limit);
                const oldest = slice[slice.length - 1];
                const newest = slice[0];
                return {
                    invoices: slice,
                    count: String(allInvoices.length),
                    firstIndexOffset: oldest ? oldest.add_index : '0',
                    lastIndexOffset: newest ? newest.add_index : '0',
                    rawCount: slice.length
                };
            })
        };

        let store!: ActivityStore;
        let reloadTxAttempts = 0;
        let isLiveTxUpdate = false;
        let inReloadPhase = false;

        const transactionsStore = {
            transactions: [],
            fetchTransactionsPage: jest.fn(async (params: any) => {
                if (params?.end_height === -1) {
                    return { transactions: [], rawCount: 0 };
                }
                if (inReloadPhase && !isLiveTxUpdate) {
                    reloadTxAttempts++;
                    const staleConfirmations = currentConfirmations;
                    currentConfirmations++;
                    isLiveTxUpdate = true;
                    await store.updateTransactions('en');
                    isLiveTxUpdate = false;
                    return {
                        transactions: [makeTx(staleConfirmations)],
                        lastIndex: 0,
                        rawCount: 1
                    };
                }
                return {
                    transactions: [makeTx(currentConfirmations)],
                    lastIndex: 0,
                    rawCount: 1
                };
            })
        };

        store = new ActivityStore(
            { implementation: 'lightning-node-connect', settings: {} } as any,
            {
                payments: [],
                fetchPaymentsPage: jest
                    .fn()
                    .mockResolvedValue({ payments: [], rawCount: 0 })
            } as any,
            invoicesStore as any,
            transactionsStore as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            { splices: [] } as any,
            { nodeInfo: {} } as any
        );

        await store.getActivityAndFilter('en', DEFAULT_FILTERS);

        allInvoices = Array.from({ length: 51 }, (_, i) =>
            makeIndexedInvoice(61 - i)
        ).concat(allInvoices);

        // Allow refreshActivityHead's head check to run, then intercept reload attempts
        let headCheckTxDone = false;
        const origFetchTx = transactionsStore.fetchTransactionsPage;
        transactionsStore.fetchTransactionsPage = jest.fn(
            async (params: any) => {
                if (params?.end_height !== -1 && !headCheckTxDone) {
                    headCheckTxDone = true;
                    const res = await origFetchTx(params);
                    inReloadPhase = true;
                    return res;
                }
                return origFetchTx(params);
            }
        );

        await store.refreshActivityHead('en');

        expect(reloadTxAttempts).toBe(3);
        const tx = store.activity.find(
            (item: any) => item.tx_hash === 'tx-1'
        ) as any;
        expect(tx.num_confirmations).toBe(4);
    });
});
