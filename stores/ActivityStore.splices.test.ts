jest.mock('../utils/LocaleUtils');
jest.mock('../utils/BackendUtils', () => ({
    supportsOnchainSends: () => true,
    isLNDBased: () => false,
    supportsCashuWallet: () => false,
    supportsSplicing: () => true,
    // read by the effective filters
    supportsLSPS1native: () => false,
    supportsLSPScustomMessage: () => false,
    supportsLSPS1rest: () => false,
    supportsLSPS7native: () => false,
    supportsAMP: () => false,
    supportsLightningAddress: () => false,
    supportsKeysend: () => false,
    supportsCircularRebalancing: () => false,
    supportsIncompletePayments: () => true
}));
jest.mock('../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn(async () => false), setItem: jest.fn() }
}));
// ActivityStore's store imports pull in native modules; only their types
// are used here
jest.mock('./SettingsStore', () => ({}));
jest.mock('./PaymentsStore', () => ({}));
jest.mock('./InvoicesStore', () => ({}));
jest.mock('./TransactionsStore', () => ({}));
jest.mock('./CashuStore', () => ({}));
jest.mock('./SwapStore', () => ({}));
jest.mock('./SpliceStore', () => ({}));
jest.mock('./NodeInfoStore', () => ({}));
jest.mock('./LSPStore', () => ({ LSPS_ORDERS_KEY: 'lsps' }));
jest.mock('./Stores', () => ({ notesStore: { notes: {} } }));

import { observable, runInAction } from 'mobx';

import ActivityStore from './ActivityStore';
import Storage from '../storage';
import Splice from '../models/Splice';
import Transaction from '../models/Transaction';

const spliceRecord = {
    userChannelId: 'user-chan',
    channelId: 'chan',
    txid: 'splice-txid',
    initiator: 'local',
    direction: 'in',
    amountSats: 100000,
    startedAt: 2_000_000,
    status: 'pending'
};

const activityWith = (transactions: Transaction[], splices: any[]) =>
    new ActivityStore(
        { settings: {} } as any,
        { payments: [] } as any,
        { invoices: [] } as any,
        { transactions } as any,
        {} as any,
        { swaps: [] } as any,
        { splices } as any,
        { nodeInfo: { nodeId: '03me' } } as any
    ).getSortedActivity();

describe('ActivityStore splices', () => {
    it('lists each splice as its own row', async () => {
        const activity = await activityWith([], [spliceRecord]);

        expect(activity).toHaveLength(1);
        expect(activity[0]).toBeInstanceOf(Splice);
        expect(activity[0].getAmount).toEqual(100000);
    });

    it("keeps a splice's on-chain transaction, which exports need for its fee", async () => {
        const activity = await activityWith(
            [
                new Transaction({
                    tx_hash: 'splice-txid',
                    amount: -100250,
                    time_stamp: '2000'
                }),
                new Transaction({
                    tx_hash: 'payment-txid',
                    amount: -5000,
                    time_stamp: '1000'
                })
            ],
            [spliceRecord]
        );

        expect(activity).toHaveLength(3);
        expect(activity[0]).toBeInstanceOf(Splice);
        expect(
            activity.slice(1).map((transaction: Transaction) => transaction.tx)
        ).toEqual(['splice-txid', 'payment-txid']);
    });

    it('sorts splices in with everything else by time', async () => {
        const activity = await activityWith(
            [
                new Transaction({
                    tx_hash: 'later',
                    amount: 1,
                    time_stamp: '3000'
                })
            ],
            [spliceRecord]
        );

        expect(activity.map((item: any) => item.model)).toEqual([
            'general.transaction',
            'Splice'
        ]);
    });
});

describe('ActivityStore keeping splices current', () => {
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    const setup = () => {
        const spliceStore = observable({ splices: [] as any[] });
        let finishPayments: () => void = () => {};
        const paymentsStore = {
            payments: [],
            getPayments: jest.fn(
                () => new Promise<void>((resolve) => (finishPayments = resolve))
            )
        };
        const store = new ActivityStore(
            { settings: {} } as any,
            paymentsStore as any,
            { invoices: [], getInvoices: jest.fn() } as any,
            { transactions: [], getTransactions: jest.fn() } as any,
            { checkPendingItems: jest.fn() } as any,
            { swaps: [], fetchAndUpdateSwaps: jest.fn() } as any,
            spliceStore as any,
            { nodeInfo: { nodeId: '03me' } } as any
        );
        const setSplices = (splices: any[]) =>
            runInAction(() => {
                spliceStore.splices = splices;
            });
        return { store, setSplices, finishPayments: () => finishPayments() };
    };

    it('lists a splice that starts while Activity is open', async () => {
        const { store, setSplices } = setup();

        setSplices([spliceRecord]);
        await flush();

        expect(store.filteredActivity).toHaveLength(1);
        expect(store.filteredActivity[0]).toBeInstanceOf(Splice);
    });

    it('shows a splice as completed once it locks', async () => {
        const { store, setSplices } = setup();
        setSplices([spliceRecord]);
        await flush();

        setSplices([
            { ...spliceRecord, status: 'locked', capacityAfter: 1 } as any
        ]);
        await flush();

        expect((store.filteredActivity[0] as Splice).isPending).toBe(false);
    });

    it('lists a splice that changed during a load once the load finishes', async () => {
        const { store, setSplices, finishPayments } = setup();
        const load = store.getActivityAndFilter('en');

        setSplices([spliceRecord]);
        await flush();
        expect(store.filteredActivity).toHaveLength(0);

        finishPayments();
        await load;
        await flush();

        expect(store.filteredActivity).toHaveLength(1);
    });

    it("doesn't build the list again for a splice change while a load is gathering it", async () => {
        const { store, setSplices, finishPayments } = setup();
        const load = store.getActivityAndFilter('en');
        const getSortedActivity = jest.spyOn(store, 'getSortedActivity');

        setSplices([spliceRecord]);
        await flush();
        expect(getSortedActivity).not.toHaveBeenCalled();

        finishPayments();
        await load;
        await flush();
        // the load's own list, and the rerun for the change it may have missed
        expect(getSortedActivity).toHaveBeenCalledTimes(2);
    });

    it('lists a splice that changed while a load was sorting its list, once the load finishes', async () => {
        const { store, setSplices } = setup();
        // a payment whose timestamp is read while the load sorts what it
        // gathered, after it read the splices
        let changed = false;
        const payment = {
            get getTimestamp() {
                if (!changed) {
                    changed = true;
                    setSplices([spliceRecord]);
                }
                return 1;
            },
            getDate: new Date(1000)
        };
        (store as any).paymentsStore.payments = [payment];
        (store as any).paymentsStore.getPayments = jest.fn();

        await store.getActivityAndFilter('en');
        await flush();

        expect(changed).toBe(true);
        expect(store.activity.some((item) => item instanceof Splice)).toBe(
            true
        );
    });

    it("doesn't let a rebuild that finishes after a load replace the load's list", async () => {
        const { store, setSplices } = setup();
        (store as any).paymentsStore.getPayments = jest.fn();
        const newTransaction = new Transaction({
            tx_hash: 'new-txid',
            amount: 1000,
            time_stamp: '3000'
        });
        (store as any).transactionsStore.getTransactions = jest.fn(async () => {
            (store as any).transactionsStore.transactions = [newTransaction];
        });
        // hold the rebuild after it read the lists, until the load is done
        let release: () => void = () => {};
        (Storage.getItem as jest.Mock).mockImplementationOnce(
            () => new Promise((resolve) => (release = () => resolve(false)))
        );

        setSplices([spliceRecord]);
        await store.getActivityAndFilter('en');
        expect(store.activity).toContain(newTransaction);

        release();
        await flush();

        expect(store.activity).toContain(newTransaction);
    });
});
