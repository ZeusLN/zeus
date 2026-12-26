jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        getUTXOs: jest.fn(),
        getBlockchainBalance: jest.fn(),
        spliceIn: jest.fn(),
        spliceOut: jest.fn(),
        watchSpliceEvents: jest.fn(),
        getMyNodeInfo: jest.fn(),
        getSpliceTransactionStatus: jest.fn(),
        getSpliceHistory: jest.fn()
    }
}));

jest.mock('../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn(), setItem: jest.fn() }
}));

import { extendObservable } from 'mobx';

import SpliceStore, { SPLICE_HISTORY_LIMIT } from './SpliceStore';
import Storage from '../storage';
import BackendUtils from '../utils/BackendUtils';

// Observable, so the store's reconcile reacts to channel refreshes
const channelsStore: any = { getChannels: jest.fn() };
extendObservable(channelsStore, { channels: [], hasChannelData: false });
const balanceStore = { getCombinedBalance: jest.fn() };
const nodeInfoStore: any = { nodeInfo: { nodeId: '03me' } };
const transactionsStore: any = { transactions: [] };

const newStore = () =>
    new SpliceStore(
        channelsStore as any,
        balanceStore as any,
        nodeInfoStore as any,
        transactionsStore as any
    );

const mockUtxos = (
    utxos: Array<{ amount_sat: number; confirmations: string }>
) => (BackendUtils.getUTXOs as jest.Mock).mockResolvedValue({ utxos });

const mockReserve = (reserve?: string, spendable?: string) =>
    (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValue({
        confirmed_balance: '0',
        reserved_balance_anchor_chan: reserve,
        spendable_balance: spendable
    });

describe('SpliceStore.loadSpliceInAvailable', () => {
    beforeEach(() => jest.clearAllMocks());

    it('sums confirmed UTXOs and keeps the anchor reserve out', async () => {
        mockUtxos([
            { amount_sat: 60000, confirmations: '3' },
            { amount_sat: 40000, confirmations: '1' }
        ]);
        mockReserve('25000');

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(75000);
        expect(store.spliceInCoins.slice()).toEqual([60000, 40000]);
        expect(store.spliceInReserveSats).toEqual(25000);
        expect(store.loadingSpliceInAvailable).toBe(false);
        expect(store.spliceInAvailableError).toBeNull();
    });

    // LDK lists them until its next sync, right after an open or a splice-in
    it('leaves out coins held for another transaction', async () => {
        mockUtxos([
            { amount_sat: 60000, confirmations: '3' },
            { amount_sat: 40000, confirmations: '1' }
        ]);
        mockReserve('25000', '15000');

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(15000);
    });

    // a spendable balance of 0 is not a missing one
    it('has nothing to splice in while every coin is held', async () => {
        mockUtxos([{ amount_sat: 60000, confirmations: '3' }]);
        mockReserve('0', '0');

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(0);
    });

    it('leaves unconfirmed UTXOs out', async () => {
        mockUtxos([
            { amount_sat: 60000, confirmations: '2' },
            { amount_sat: 40000, confirmations: '0' }
        ]);
        mockReserve('0');

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(60000);
        expect(store.spliceInCoins.slice()).toEqual([60000]);
    });

    it("reads Core Lightning's outputs in msat", async () => {
        (BackendUtils.getUTXOs as jest.Mock).mockResolvedValue({
            outputs: [
                { amount_msat: 60_000_000, confirmations: 3 },
                { amount_msat: 40_000_000, confirmations: 0 }
            ]
        });
        mockReserve(undefined);

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(60000);
    });

    it("goes by Core Lightning's status when its tip height is unknown", async () => {
        (BackendUtils.getUTXOs as jest.Mock).mockResolvedValue({
            outputs: [
                { amount_msat: 60_000_000, status: 'confirmed' },
                { amount_msat: 40_000_000, status: 'unconfirmed' }
            ]
        });
        mockReserve(undefined);

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(60000);
    });

    it('treats a missing reserve as none', async () => {
        mockUtxos([{ amount_sat: 50000, confirmations: '6' }]);
        mockReserve(undefined);

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(50000);
        expect(store.spliceInReserveSats).toEqual(0);
    });

    it('never goes below zero when the reserve exceeds the confirmed funds', async () => {
        mockUtxos([{ amount_sat: 10000, confirmations: '6' }]);
        mockReserve('25000');

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toEqual(0);
    });

    it('records the error when the node call fails', async () => {
        (BackendUtils.getUTXOs as jest.Mock).mockRejectedValue(
            new Error('Node not initialized')
        );
        mockReserve('0');

        const store = newStore();
        await store.loadSpliceInAvailable();

        expect(store.spliceInAvailableSats).toBeNull();
        expect(store.spliceInAvailableError).toEqual('Node not initialized');
        expect(store.loadingSpliceInAvailable).toBe(false);
    });

    it('clears a previous result on reset', async () => {
        mockUtxos([{ amount_sat: 50000, confirmations: '6' }]);
        mockReserve('0');

        const store = newStore();
        await store.loadSpliceInAvailable();
        store.reset();

        expect(store.spliceInAvailableSats).toBeNull();
        expect(store.spliceInAvailableError).toBeNull();
    });
});

describe('SpliceStore.splice', () => {
    const FUNDING_TXID = 'aa'.repeat(32);
    const NEW_FUNDING_TXID = 'bb'.repeat(32);

    beforeEach(() => jest.clearAllMocks());

    it('splices in and reports the new funding transaction', async () => {
        (BackendUtils.spliceIn as jest.Mock).mockResolvedValue({
            success: true,
            funding_txid_str: NEW_FUNDING_TXID,
            output_index: 1
        });

        const store = newStore();
        await store.splice({
            direction: 'in',
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        });

        expect(BackendUtils.spliceIn).toHaveBeenCalledWith({
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        });
        expect(store.spliceSuccess).toBe(true);
        expect(store.spliceTxid).toEqual(NEW_FUNDING_TXID);
        expect(store.spliceError).toBeNull();
        expect(store.splicing).toBe(false);
        expect(channelsStore.getChannels).toHaveBeenCalled();
        expect(balanceStore.getCombinedBalance).toHaveBeenCalled();
    });

    it('reports success without a txid when the backend stopped waiting', async () => {
        (BackendUtils.spliceIn as jest.Mock).mockResolvedValue({
            success: true
        });

        const store = newStore();
        await store.splice({
            direction: 'in',
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        });

        expect(store.spliceSuccess).toBe(true);
        expect(store.spliceTxid).toBeNull();
    });

    it('leaves the own-wallet address to the backend when none is given', async () => {
        (BackendUtils.spliceOut as jest.Mock).mockResolvedValue({
            success: true,
            funding_txid_str: NEW_FUNDING_TXID
        });

        const store = newStore();
        await store.splice({
            direction: 'out',
            fundingTxid: FUNDING_TXID,
            amountSats: 30000
        });

        expect(BackendUtils.spliceOut).toHaveBeenCalledWith({
            fundingTxid: FUNDING_TXID,
            amountSats: 30000,
            address: undefined
        });
        expect(store.spliceSuccess).toBe(true);
    });

    it('splices out to the given address', async () => {
        (BackendUtils.spliceOut as jest.Mock).mockResolvedValue({
            success: true
        });

        const store = newStore();
        await store.splice({
            direction: 'out',
            fundingTxid: FUNDING_TXID,
            amountSats: 30000,
            address: 'tb1qexternal'
        });

        expect(BackendUtils.spliceOut).toHaveBeenCalledWith({
            fundingTxid: FUNDING_TXID,
            amountSats: 30000,
            address: 'tb1qexternal'
        });
    });

    it('explains a node error and keeps the raw message as detail', async () => {
        (BackendUtils.spliceIn as jest.Mock).mockRejectedValue(
            new Error('Failed to splice channel.')
        );

        const store = newStore();
        await store.splice({
            direction: 'in',
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        });

        expect(store.spliceSuccess).toBe(false);
        expect(store.spliceError).toEqual('views.Splice.error.spliceRefused');
        expect(store.spliceErrorDetail).toEqual('Failed to splice channel.');
        expect(store.splicing).toBe(false);
        expect(channelsStore.getChannels).not.toHaveBeenCalled();
    });

    it.each([['in' as const], ['out' as const]])(
        'passes on the chosen fee rate of a splice-%s',
        async (direction) => {
            await newStore().splice({
                direction,
                fundingTxid: FUNDING_TXID,
                amountSats: 50000,
                feeRatePerKw: 2500
            });

            expect(
                direction === 'in'
                    ? BackendUtils.spliceIn
                    : BackendUtils.spliceOut
            ).toHaveBeenCalledWith(
                expect.objectContaining({ feeRatePerKw: 2500 })
            );
        }
    );

    it('explains a splice-out by the channel, not the on-chain wallet', async () => {
        (BackendUtils.spliceOut as jest.Mock).mockRejectedValue(
            new Error(
                'The available funds are insufficient to complete the given operation.'
            )
        );

        const store = newStore();
        await store.splice({
            direction: 'out',
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        });

        expect(store.spliceError).toEqual(
            'views.Splice.error.insufficientChannelBalanceWithFee'
        );
    });

    it('shows an unknown error as-is, without a duplicate detail', async () => {
        (BackendUtils.spliceIn as jest.Mock).mockRejectedValue(
            new Error('Splice failed')
        );

        const store = newStore();
        await store.splice({
            direction: 'in',
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        });

        expect(store.spliceError).toEqual('Splice failed');
        expect(store.spliceErrorDetail).toBeNull();
    });

    it('is splicing while the request is in flight', async () => {
        let resolve: (value: any) => void = () => {};
        (BackendUtils.spliceIn as jest.Mock).mockReturnValue(
            new Promise((r) => (resolve = r))
        );

        const store = newStore();
        const pending = store.splice({
            direction: 'in',
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        });

        expect(store.splicing).toBe(true);
        resolve({ success: true });
        await pending;
        expect(store.splicing).toBe(false);
    });

    it('clears the previous result when a new splice starts', async () => {
        (BackendUtils.spliceIn as jest.Mock).mockRejectedValueOnce(
            new Error('Failed to splice channel.')
        );
        (BackendUtils.spliceIn as jest.Mock).mockResolvedValueOnce({
            success: true,
            funding_txid_str: NEW_FUNDING_TXID
        });

        const store = newStore();
        const request = {
            direction: 'in' as const,
            fundingTxid: FUNDING_TXID,
            amountSats: 50000
        };
        await store.splice(request);
        expect(store.spliceError).not.toBeNull();

        await store.splice(request);
        expect(store.spliceError).toBeNull();
        expect(store.spliceErrorDetail).toBeNull();
        expect(store.spliceSuccess).toBe(true);
    });
});

describe('SpliceStore splice tracking', () => {
    let emit: (event: any) => void;
    const unsubscribe = jest.fn();

    const channel = {
        channel_point: 'funding-txid:0',
        user_channel_id: 'user-chan'
    };
    const pendingEvent = {
        type: 'splicePending',
        userChannelId: 'user-chan',
        channelId: 'chan',
        txid: 'splice-txid',
        vout: 1
    };

    const tracked: SpliceStore[] = [];
    const trackingStore = async () => {
        const store = newStore();
        tracked.push(store);
        await store.trackSplices();
        return store;
    };

    // stops the chain checks a pending splice starts
    afterEach(() => tracked.splice(0).forEach((store) => store.stopTracking()));

    const mockStored = (splices: any[] | false) =>
        (Storage.getItem as jest.Mock).mockResolvedValue(
            splices && JSON.stringify(splices)
        );
    const lastSaved = () => {
        const calls = (Storage.setItem as jest.Mock).mock.calls;
        return calls[calls.length - 1][1];
    };
    const flushSaves = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
        jest.clearAllMocks();
        channelsStore.channels = [channel];
        channelsStore.hasChannelData = false;
        nodeInfoStore.nodeInfo = { nodeId: '03me' };
        mockStored(false);
        (BackendUtils.watchSpliceEvents as jest.Mock).mockImplementation(
            (callback: any) => {
                emit = callback;
                return unsubscribe;
            }
        );
    });

    it('starts once however often it is asked to track', async () => {
        const store = newStore();
        await Promise.all([store.trackSplices(), store.trackSplices()]);
        await store.trackSplices();

        expect(BackendUtils.watchSpliceEvents).toHaveBeenCalledTimes(1);
    });

    it('starts again after stopping on a backend without splice events', async () => {
        (BackendUtils.watchSpliceEvents as jest.Mock).mockReturnValue(false);
        const store = await trackingStore();
        store.stopTracking();
        await store.trackSplices();

        expect(BackendUtils.watchSpliceEvents).toHaveBeenCalledTimes(2);
    });

    it('records a splice the peer started and refreshes channels', async () => {
        const store = await trackingStore();

        emit(pendingEvent);

        expect(store.pendingSplices).toEqual([
            expect.objectContaining({
                userChannelId: 'user-chan',
                channelId: 'chan',
                txid: 'splice-txid',
                vout: 1,
                initiator: 'remote'
            })
        ]);
        expect(store.pendingSplices[0].direction).toBeUndefined();
        expect(channelsStore.getChannels).toHaveBeenCalledTimes(1);
        expect(balanceStore.getCombinedBalance).toHaveBeenCalledTimes(1);
    });

    it('records our own splice with what we asked for, even after the call timed out', async () => {
        (BackendUtils.spliceOut as jest.Mock).mockResolvedValue({
            success: true
        });
        const store = await trackingStore();

        await store.splice({
            direction: 'out',
            fundingTxid: 'funding-txid',
            amountSats: 30000,
            address: 'bc1qdest'
        });
        emit(pendingEvent);

        expect(store.pendingSplices[0]).toEqual(
            expect.objectContaining({
                initiator: 'local',
                direction: 'out',
                amountSats: 30000,
                address: 'bc1qdest'
            })
        );
    });

    it('forgets what we asked for when the node refuses the splice', async () => {
        (BackendUtils.spliceIn as jest.Mock).mockRejectedValue(
            new Error('Failed to splice channel.')
        );
        const store = await trackingStore();

        await store.splice({
            direction: 'in',
            fundingTxid: 'funding-txid',
            amountSats: 50000
        });
        emit(pendingEvent);

        expect(store.pendingSplices[0].initiator).toEqual('remote');
    });

    it.each(['channelReady', 'spliceFailed', 'channelClosed'])(
        'clears the splice on %s and refreshes channels',
        async (type) => {
            const store = await trackingStore();
            emit(pendingEvent);
            jest.clearAllMocks();

            emit({ type, userChannelId: 'user-chan', channelId: 'chan' });

            expect(store.pendingSplices).toEqual([]);
            expect(channelsStore.getChannels).toHaveBeenCalledTimes(1);
            expect(balanceStore.getCombinedBalance).toHaveBeenCalledTimes(1);
        }
    );

    it('ignores channelReady for a channel with no splice, such as a new channel', async () => {
        const store = await trackingStore();

        emit({
            type: 'channelReady',
            userChannelId: 'other',
            channelId: 'other'
        });

        expect(store.pendingSplices).toEqual([]);
        expect(channelsStore.getChannels).not.toHaveBeenCalled();
    });

    it('keeps one splice per channel', async () => {
        const store = await trackingStore();

        emit(pendingEvent);
        emit({ ...pendingEvent, txid: 'later-txid' });

        expect(store.pendingSplices).toHaveLength(1);
        expect(store.pendingSplices[0].txid).toEqual('later-txid');
    });

    it('stops listening and forgets splices when tracking stops', async () => {
        const store = await trackingStore();
        emit(pendingEvent);

        store.stopTracking();

        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect(store.pendingSplices).toEqual([]);
    });

    it('keeps tracked splices when the splice form resets', async () => {
        const store = await trackingStore();
        emit(pendingEvent);

        store.reset();

        expect(store.pendingSplices).toHaveLength(1);
    });

    it('finds the pending splice of a channel', async () => {
        const store = await trackingStore();
        emit(pendingEvent);

        expect(store.getPendingSplice(channel as any)?.txid).toEqual(
            'splice-txid'
        );
        expect(
            store.getPendingSplice({ user_channel_id: 'other' } as any)
        ).toBeNull();
        // other backends' channels have no user_channel_id
        expect(store.getPendingSplice({} as any)).toBeNull();
    });

    it('takes the splice a backend reports on the channel', () => {
        const store = newStore();

        const splice = store.getPendingSplice({
            channelId: 'cln-chan',
            capacity: '300000',
            pending_splice: {
                txid: 'splice-txid',
                vout: 1,
                initiator: 'remote',
                direction: 'in',
                capacitySats: 340002
            }
        } as any);

        expect(splice).toEqual(
            expect.objectContaining({
                channelId: 'cln-chan',
                txid: 'splice-txid',
                vout: 1,
                initiator: 'remote',
                direction: 'in',
                status: 'pending',
                capacityBefore: 300000,
                capacityAfter: 340002
            })
        );
        expect(store.getSpliceConfirmations(splice!)).toBeNull();
    });

    it("counts a splice's confirmations to the channel's lock depth", async () => {
        const store = await trackingStore();
        emit(pendingEvent);
        const splice = store.pendingSplices[0];

        expect(store.getSpliceConfirmations(splice)).toBeNull();

        channelsStore.channels = [{ ...channel, confirmations_required: 6 }];
        transactionsStore.transactions = [
            { tx: 'other-txid', getNumConfirmations: 9 },
            { tx: 'splice-txid', getNumConfirmations: 3 }
        ];

        expect(store.getSpliceConfirmations(splice)).toEqual({
            current: 3,
            total: 6
        });
        transactionsStore.transactions = [];
    });

    describe('on a backend that reports its splices', () => {
        const reported = {
            txid: 'pending-txid',
            vout: 0,
            initiator: 'local' as const,
            direction: 'in' as const,
            amountSats: 100000,
            capacitySats: 1_100_000
        };
        const clnChannel = (pending_splice?: any) => ({
            channel_point: 'funding-txid',
            channelId: 'cln-chan',
            chan_id: 'cln-chan',
            capacity: '1000000',
            pending_splice
        });
        const finished = {
            userChannelId: '',
            channelId: 'cln-chan',
            txid: 'earlier-txid',
            initiator: 'remote',
            direction: 'in',
            startedAt: 1000,
            status: 'locked',
            capacityBefore: 900_000,
            capacityAfter: 1_000_000
        };
        const mockHistory = (splices: any[] | Promise<any>) =>
            (BackendUtils.getSpliceHistory as jest.Mock).mockImplementation(
                () =>
                    splices instanceof Promise
                        ? splices
                        : Promise.resolve({ splices })
            );
        const refreshChannels = async (channels: any[]) => {
            channelsStore.channels = channels;
            await flushSaves();
        };

        beforeEach(() => {
            (BackendUtils.watchSpliceEvents as jest.Mock).mockReturnValue(
                false
            );
            channelsStore.channels = [clnChannel(reported)];
            channelsStore.hasChannelData = true;
            mockHistory([finished]);
        });

        afterEach(() => {
            channelsStore.hasChannelData = false;
        });

        it('lists the splice in progress and the finished ones', async () => {
            const store = await trackingStore();
            await flushSaves();

            expect(store.splices).toEqual([
                expect.objectContaining({
                    txid: 'pending-txid',
                    status: 'pending',
                    channelId: 'cln-chan',
                    capacityAfter: 1_100_000
                }),
                finished
            ]);
            expect(store.splices[0].startedAt).toBeGreaterThan(0);
            expect(Storage.setItem).not.toHaveBeenCalled();
        });

        it('reads the history again only when the splices in progress change', async () => {
            const store = await trackingStore();
            await flushSaves();
            const startedAt = store.splices[0].startedAt;

            await refreshChannels([clnChannel(reported)]);
            expect(BackendUtils.getSpliceHistory).toHaveBeenCalledTimes(1);
            expect(store.splices[0].startedAt).toEqual(startedAt);

            mockHistory([
                { ...finished, txid: 'pending-txid', status: 'locked' },
                finished
            ]);
            await refreshChannels([clnChannel()]);

            expect(BackendUtils.getSpliceHistory).toHaveBeenCalledTimes(2);
            expect(store.pendingSplices).toEqual([]);
            expect(store.splices.map((splice) => splice.txid)).toEqual([
                'pending-txid',
                'earlier-txid'
            ]);
        });

        it('shows a confirmed splice as in progress until it locks', async () => {
            mockHistory([{ ...finished, txid: 'pending-txid' }]);

            const store = await trackingStore();
            await flushSaves();

            expect(store.splices).toHaveLength(1);
            expect(store.splices[0].status).toEqual('pending');
        });

        it('refreshes channels while a splice is in progress, to see it lock', async () => {
            const store = await trackingStore();
            await flushSaves();
            expect((store as any).chainCheckTimer).not.toBeNull();

            await refreshChannels([clnChannel()]);

            expect((store as any).chainCheckTimer).toBeNull();
            expect(balanceStore.getCombinedBalance).toHaveBeenCalled();
        });

        it('shows what we asked for, not what left the channel with the fee', async () => {
            (BackendUtils.spliceOut as jest.Mock).mockResolvedValue({
                success: true,
                funding_txid_str: 'pending-txid'
            });
            const store = await trackingStore();

            await store.splice({
                direction: 'out',
                fundingTxid: 'funding-txid',
                amountSats: 50000
            });

            expect(
                store.getPendingSplice(
                    clnChannel({
                        ...reported,
                        direction: 'out',
                        amountSats: 50199,
                        capacitySats: 1_049_801
                    }) as any
                )
            ).toEqual(
                expect.objectContaining({
                    direction: 'out',
                    amountSats: 50000,
                    capacityAfter: 1_049_801
                })
            );
        });

        it('keeps the finished splices it had when the history fails', async () => {
            const store = await trackingStore();
            await flushSaves();
            (BackendUtils.getSpliceHistory as jest.Mock).mockRejectedValue(
                new Error('offline')
            );

            await refreshChannels([clnChannel()]);

            expect(store.splices).toEqual([finished]);
        });

        it('leaves the history and the splice in progress alone while the channel list is reset', async () => {
            const store = await trackingStore();
            await flushSaves();
            const before = store.splices;

            channelsStore.hasChannelData = false;
            await refreshChannels([]);

            expect(BackendUtils.getSpliceHistory).toHaveBeenCalledTimes(1);
            expect(store.splices).toEqual(before);
        });

        it('reads the history again after a failed read, with the same splices in progress', async () => {
            (BackendUtils.getSpliceHistory as jest.Mock).mockRejectedValueOnce(
                new Error('offline')
            );
            const store = await trackingStore();
            await flushSaves();
            expect(store.splices.map((splice) => splice.txid)).toEqual([
                'pending-txid'
            ]);

            await refreshChannels([clnChannel(reported)]);

            expect(BackendUtils.getSpliceHistory).toHaveBeenCalledTimes(2);
            expect(store.splices.map((splice) => splice.txid)).toEqual([
                'pending-txid',
                'earlier-txid'
            ]);
        });

        it('drops a history that lands after switching wallets', async () => {
            let answer: (value: any) => void = () => {};
            mockHistory(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            const store = await trackingStore();

            store.stopTracking();
            answer({ splices: [finished] });
            await flushSaves();

            expect(store.splices).toEqual([]);
        });
    });

    describe('reading pending splices from the chain', () => {
        const mockChain = (
            height: number,
            status:
                | Promise<any>
                | { confirmationHeight?: number; fundingSats?: number }
        ) => {
            (BackendUtils.getMyNodeInfo as jest.Mock).mockResolvedValue({
                block_height: height
            });
            (
                BackendUtils.getSpliceTransactionStatus as jest.Mock
            ).mockReturnValue(Promise.resolve(status));
        };
        const checkChain = (store: SpliceStore) => (store as any).checkChain();

        beforeEach(() => {
            channelsStore.channels = [
                { ...channel, capacity: '100000', confirmations_required: 6 }
            ];
        });

        it("doesn't start a check while the last one is still waiting for the server", async () => {
            mockChain(105, {});
            const store = await trackingStore();
            emit(pendingEvent);
            await flushSaves();
            const status = BackendUtils.getSpliceTransactionStatus as jest.Mock;
            let answer: (value: any) => void = () => {};
            status.mockClear();
            status.mockReturnValue(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );

            const first = checkChain(store);
            checkChain(store);
            checkChain(store);
            expect(status).toHaveBeenCalledTimes(1);

            answer({});
            await first;
            await checkChain(store);
            expect(status).toHaveBeenCalledTimes(2);
        });

        it('counts confirmations from the block it confirmed in, for any splice', async () => {
            mockChain(105, { confirmationHeight: 103, fundingSats: 150000 });
            const store = await trackingStore();

            emit(pendingEvent);
            await flushSaves();

            expect(
                BackendUtils.getSpliceTransactionStatus
            ).toHaveBeenCalledWith('splice-txid', 1);
            expect(
                store.getSpliceConfirmations(store.pendingSplices[0])
            ).toEqual({ current: 3, total: 6 });
        });

        it("reads a peer's splice amount from its new funding output", async () => {
            mockChain(105, { fundingSats: 150000 });
            const store = await trackingStore();

            emit(pendingEvent);
            await flushSaves();

            expect(store.pendingSplices[0]).toEqual(
                expect.objectContaining({
                    capacityBefore: 100000,
                    capacityAfter: 150000
                })
            );
            expect(store.pendingSplices[0].confirmationHeight).toBeUndefined();
        });

        it('stops asking the chain once the splice has confirmed', async () => {
            mockChain(105, { confirmationHeight: 103, fundingSats: 150000 });
            const store = await trackingStore();
            emit(pendingEvent);
            await flushSaves();
            mockChain(107, { confirmationHeight: 103, fundingSats: 150000 });

            await checkChain(store);

            expect(
                BackendUtils.getSpliceTransactionStatus
            ).toHaveBeenCalledTimes(1);
            expect(
                store.getSpliceConfirmations(store.pendingSplices[0])?.current
            ).toEqual(5);
        });

        it('shows no negative count when the node is blocks behind', async () => {
            mockChain(101, { confirmationHeight: 103 });
            const store = await trackingStore();

            emit(pendingEvent);
            await flushSaves();

            expect(
                store.getSpliceConfirmations(store.pendingSplices[0])?.current
            ).toEqual(0);
        });

        it("falls back to the wallet's count when the chain can't be reached", async () => {
            mockChain(105, Promise.reject(new Error('offline')));
            transactionsStore.transactions = [
                { tx: 'splice-txid', getNumConfirmations: 2 }
            ];
            const store = await trackingStore();

            emit(pendingEvent);
            await flushSaves();

            expect(store.pendingSplices[0].confirmationHeight).toBeUndefined();
            expect(
                store.getSpliceConfirmations(store.pendingSplices[0])
            ).toEqual({ current: 2, total: 6 });
            transactionsStore.transactions = [];
        });

        it('stops checking once no splice is pending', async () => {
            mockChain(105, {});
            const store = await trackingStore();
            emit(pendingEvent);
            await flushSaves();
            expect((store as any).chainCheckTimer).not.toBeNull();

            emit({
                type: 'channelReady',
                userChannelId: 'user-chan',
                channelId: 'chan'
            });

            expect((store as any).chainCheckTimer).toBeNull();
        });

        it('drops a check that lands after switching to another wallet', async () => {
            let answer: (status: any) => void = () => {};
            mockChain(
                105,
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            const store = await trackingStore();
            emit(pendingEvent);

            store.stopTracking();
            answer({ confirmationHeight: 103 });
            await flushSaves();

            expect(store.splices).toEqual([]);
            expect(store.bestBlockHeight).toBeNull();
            expect((store as any).chainCheckTimer).toBeNull();
        });
    });

    it('remembers a splice that failed after the splice screens were left', async () => {
        const store = await trackingStore();
        emit(pendingEvent);

        emit({
            type: 'spliceFailed',
            userChannelId: 'user-chan',
            channelId: 'chan'
        });

        expect(store.hasFailedSplice(channel as any)).toBe(true);
        expect(store.hasFailedSplice({ user_channel_id: 'other' } as any)).toBe(
            false
        );
    });

    it('forgets the failure once a new splice is negotiated', async () => {
        const store = await trackingStore();
        emit(pendingEvent);
        emit({
            type: 'spliceFailed',
            userChannelId: 'user-chan',
            channelId: 'chan'
        });

        emit(pendingEvent);

        expect(store.hasFailedSplice(channel as any)).toBe(false);
    });

    it("ignores a failed splice on a channel we're not splicing, such as a peer's attempt", async () => {
        const store = await trackingStore();

        emit({
            type: 'spliceFailed',
            userChannelId: 'user-chan',
            channelId: 'chan'
        });

        expect(store.hasFailedSplice(channel as any)).toBe(false);
    });

    it('marks our own splice as failed when it fails before it is pending', async () => {
        (BackendUtils.spliceIn as jest.Mock).mockResolvedValue({
            success: true
        });
        const store = await trackingStore();
        await store.splice({
            direction: 'in',
            fundingTxid: 'funding-txid',
            amountSats: 50000
        });

        emit({
            type: 'spliceFailed',
            userChannelId: 'user-chan',
            channelId: 'chan'
        });

        expect(store.hasFailedSplice(channel as any)).toBe(true);
    });

    it('does not report a closed channel as a failed splice', async () => {
        const store = await trackingStore();
        emit(pendingEvent);

        emit({
            type: 'channelClosed',
            userChannelId: 'user-chan',
            channelId: 'chan'
        });

        expect(store.hasFailedSplice(channel as any)).toBe(false);
    });

    it('forgets failures when tracking stops', async () => {
        const store = await trackingStore();
        emit(pendingEvent);
        emit({
            type: 'spliceFailed',
            userChannelId: 'user-chan',
            channelId: 'chan'
        });

        store.stopTracking();

        expect(store.hasFailedSplice(channel as any)).toBe(false);
    });

    describe('the Splicing screen after the node stopped waiting', () => {
        const requestSplice = async (result: any = { success: true }) => {
            (BackendUtils.spliceIn as jest.Mock).mockResolvedValue(result);
            const store = await trackingStore();
            await store.splice({
                direction: 'in',
                fundingTxid: 'funding-txid',
                amountSats: 50000
            });
            return store;
        };

        it('shows the transaction once the peer agrees', async () => {
            const store = await requestSplice();
            expect(store.spliceTxid).toBeNull();

            emit(pendingEvent);

            expect(store.spliceSuccess).toBe(true);
            expect(store.spliceTxid).toEqual('splice-txid');
        });

        it('shows the failure if the splice falls through', async () => {
            const store = await requestSplice();

            emit({
                type: 'spliceFailed',
                userChannelId: 'user-chan',
                channelId: 'chan'
            });

            expect(store.spliceSuccess).toBe(false);
            expect(store.spliceError).toEqual('views.Splice.failedLate');
        });

        it('leaves a splice that was already broadcast alone', async () => {
            const store = await requestSplice({
                success: true,
                funding_txid_str: 'splice-txid'
            });

            emit({
                type: 'spliceFailed',
                userChannelId: 'user-chan',
                channelId: 'chan'
            });

            expect(store.spliceSuccess).toBe(true);
            expect(store.spliceError).toBeNull();
        });

        it("ignores another channel's splice", async () => {
            const store = await requestSplice();

            emit({ ...pendingEvent, userChannelId: 'other' });
            emit({
                type: 'spliceFailed',
                userChannelId: 'other',
                channelId: 'other'
            });

            expect(store.spliceTxid).toBeNull();
            expect(store.spliceError).toBeNull();
        });

        it('stops following once the screen resets', async () => {
            const store = await requestSplice();

            store.reset();
            emit(pendingEvent);

            expect(store.spliceTxid).toBeNull();
        });
    });

    describe('history', () => {
        const lock = () =>
            emit({
                type: 'channelReady',
                userChannelId: 'user-chan',
                channelId: 'chan'
            });

        it("notes the channel's capacity when the splice starts", async () => {
            channelsStore.channels = [{ ...channel, capacity: '300000' }];
            const store = await trackingStore();

            emit(pendingEvent);

            expect(store.splices[0].capacityBefore).toEqual(300000);
        });

        it('notes the capacity after once the refreshed channel shows the splice', async () => {
            channelsStore.channels = [{ ...channel, capacity: '300000' }];
            channelsStore.hasChannelData = true;
            const store = await trackingStore();
            emit(pendingEvent);
            lock();
            expect(store.splices[0].capacityAfter).toBeUndefined();

            channelsStore.channels = [
                {
                    ...channel,
                    channel_point: 'splice-txid:1',
                    capacity: '400000'
                }
            ];

            expect(store.splices[0]).toEqual(
                expect.objectContaining({
                    status: 'locked',
                    capacityBefore: 300000,
                    capacityAfter: 400000
                })
            );
        });

        it('keeps a finished splice when its channel closes', async () => {
            const store = await trackingStore();
            emit(pendingEvent);
            lock();

            emit({
                type: 'channelClosed',
                userChannelId: 'user-chan',
                channelId: 'chan'
            });
            channelsStore.channels = [];
            channelsStore.hasChannelData = true;

            expect(store.splices).toHaveLength(1);
            expect(store.splices[0].status).toEqual('locked');
        });

        it('does not keep a splice that failed', async () => {
            const store = await trackingStore();
            emit(pendingEvent);

            emit({
                type: 'spliceFailed',
                userChannelId: 'user-chan',
                channelId: 'chan'
            });

            expect(store.splices).toEqual([]);
        });

        it("keeps a channel's earlier splices when it splices again", async () => {
            const store = await trackingStore();
            emit(pendingEvent);
            lock();

            emit({ ...pendingEvent, txid: 'second-txid' });

            expect(store.splices.map((splice) => splice.txid)).toEqual([
                'splice-txid',
                'second-txid'
            ]);
            expect(store.getPendingSplice(channel as any)?.txid).toEqual(
                'second-txid'
            );
        });

        it(`keeps the latest ${SPLICE_HISTORY_LIMIT} finished splices`, async () => {
            const finished = Array.from(
                { length: SPLICE_HISTORY_LIMIT + 2 },
                (_, i) => ({
                    userChannelId: `chan-${i}`,
                    channelId: `chan-${i}`,
                    txid: `txid-${i}`,
                    initiator: 'remote',
                    startedAt: i,
                    status: 'locked',
                    nodePubkey: '03me'
                })
            );
            mockStored(finished);
            const store = await trackingStore();

            emit(pendingEvent);

            expect(store.pendingSplices).toHaveLength(1);
            expect(store.splices).toHaveLength(SPLICE_HISTORY_LIMIT + 1);
            const kept = store.splices.map((splice) => splice.txid);
            expect(kept).not.toContain('txid-0');
            expect(kept).not.toContain('txid-1');
            expect(kept).toContain(`txid-${SPLICE_HISTORY_LIMIT + 1}`);
        });
    });

    describe('across restarts', () => {
        const stored = (overrides: any = {}) => ({
            userChannelId: 'user-chan',
            channelId: 'chan',
            txid: 'splice-txid',
            initiator: 'local',
            direction: 'in',
            amountSats: 50000,
            startedAt: 1,
            status: 'pending',
            nodePubkey: '03me',
            ...overrides
        });

        it("loads this wallet's saved splices and not another wallet's", async () => {
            mockStored([
                stored(),
                stored({ userChannelId: 'theirs', nodePubkey: '02other' })
            ]);

            const store = await trackingStore();

            expect(store.pendingSplices).toEqual([
                expect.objectContaining({
                    userChannelId: 'user-chan',
                    direction: 'in',
                    amountSats: 50000
                })
            ]);
            expect(store.pendingSplices[0]).not.toHaveProperty('nodePubkey');
        });

        it("saves a new splice next to other wallets' splices", async () => {
            const theirs = stored({
                userChannelId: 'theirs',
                nodePubkey: '02other'
            });
            mockStored([theirs]);
            await trackingStore();

            emit(pendingEvent);
            await flushSaves();

            expect(Storage.setItem).toHaveBeenCalledWith(
                'zeus-splices',
                expect.any(Array)
            );
            expect(lastSaved()).toEqual([
                theirs,
                expect.objectContaining({
                    userChannelId: 'user-chan',
                    txid: 'splice-txid',
                    nodePubkey: '03me'
                })
            ]);
        });

        it('saves a splice that locked as finished', async () => {
            await trackingStore();
            emit(pendingEvent);
            emit({
                type: 'channelReady',
                userChannelId: 'user-chan',
                channelId: 'chan'
            });
            await flushSaves();

            expect(lastSaved()).toEqual([
                expect.objectContaining({
                    txid: 'splice-txid',
                    status: 'locked',
                    lockedAt: expect.any(Number)
                })
            ]);
        });

        it('finishes a splice that locked while the app was closed', async () => {
            mockStored([stored({ capacityBefore: 300000 })]);
            const store = await trackingStore();
            expect(store.pendingSplices).toHaveLength(1);

            channelsStore.channels = [
                {
                    ...channel,
                    channel_point: 'splice-txid:1',
                    capacity: '350000'
                }
            ];
            channelsStore.hasChannelData = true;
            await flushSaves();

            expect(store.pendingSplices).toEqual([]);
            expect(store.splices).toEqual([
                expect.objectContaining({
                    status: 'locked',
                    capacityBefore: 300000,
                    capacityAfter: 350000
                })
            ]);
            expect(lastSaved()[0].status).toEqual('locked');
        });

        it('treats a record saved without a status as pending', async () => {
            const { status: _status, ...legacy } = stored();
            mockStored([legacy]);

            const store = await trackingStore();

            expect(store.pendingSplices).toHaveLength(1);
        });

        it('drops a splice whose channel is no longer open', async () => {
            mockStored([stored()]);
            channelsStore.channels = [];
            channelsStore.hasChannelData = true;

            const store = await trackingStore();

            expect(store.pendingSplices).toEqual([]);
        });

        it('keeps a splice that is still waiting to confirm', async () => {
            mockStored([stored()]);
            channelsStore.hasChannelData = true;

            const store = await trackingStore();

            expect(store.pendingSplices).toHaveLength(1);
            expect(Storage.setItem).not.toHaveBeenCalled();
        });

        it('keeps splices while the channel list is empty because it has not loaded', async () => {
            mockStored([stored()]);
            channelsStore.channels = [];

            const store = await trackingStore();

            expect(store.pendingSplices).toHaveLength(1);
        });

        it('does not subscribe for a wallet that was switched away while loading', async () => {
            let finishLoad: (value: any) => void = () => {};
            (Storage.getItem as jest.Mock).mockReturnValue(
                new Promise((resolve) => (finishLoad = resolve))
            );
            const store = newStore();

            const tracking = store.trackSplices();
            store.stopTracking();
            finishLoad(JSON.stringify([stored()]));
            await tracking;

            expect(BackendUtils.watchSpliceEvents).not.toHaveBeenCalled();
            expect(store.pendingSplices).toEqual([]);
        });

        it('keeps splices in memory only when the node pubkey is unknown', async () => {
            nodeInfoStore.nodeInfo = {};
            const store = await trackingStore();

            emit(pendingEvent);
            await flushSaves();

            expect(store.pendingSplices).toHaveLength(1);
            expect(Storage.getItem).not.toHaveBeenCalled();
            expect(Storage.setItem).not.toHaveBeenCalled();
        });
    });
});
