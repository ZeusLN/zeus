jest.mock('./Stores', () => ({}));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('../ldknode/LdkNodeInjection', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        getBlockchainBalance: jest.fn(),
        getLightningBalance: jest.fn(),
        getTransactions: jest.fn(),
        supportsOnchainBalance: jest.fn(() => true),
        supportsUnconfirmedTransactionOrigin: jest.fn(() => true)
    }
}));

import { runInAction } from 'mobx';

import BalanceStore from './BalanceStore';
import BackendUtils from '../utils/BackendUtils';

const blockchainBalance = {
    total_balance: '0',
    confirmed_balance: '0',
    unconfirmed_balance: '0'
};

describe('BalanceStore balance fetch', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    const mockBalances = () => {
        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValue({
            balance: '50000',
            pending_open_balance: '1000'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValue({
            total_balance: '100000',
            confirmed_balance: '100000',
            unconfirmed_balance: '0'
        });
    };

    it('writes both balances in getCombinedBalance', async () => {
        mockBalances();
        const store = new BalanceStore();

        await store.getCombinedBalance();

        expect(store.lightningBalance).toEqual(50000);
        expect(store.pendingOpenBalance).toEqual(1000);
        expect(store.confirmedBlockchainBalance).toEqual(100000);
        expect(store.totalBlockchainBalance).toEqual(100000);
        expect(store.error).toBe(false);
    });

    it('marks the on-chain balance as fetched only once it was written', async () => {
        mockBalances();
        const store = new BalanceStore();
        expect(store.hasBlockchainBalanceData).toBe(false);

        // set = false only returns the balance
        await store.getBlockchainBalance(false, false);
        expect(store.hasBlockchainBalanceData).toBe(false);

        await store.getBlockchainBalance(true, false);
        expect(store.hasBlockchainBalanceData).toBe(true);

        store.reset();
        expect(store.hasBlockchainBalanceData).toBe(false);

        await store.getCombinedBalance();
        expect(store.hasBlockchainBalanceData).toBe(true);
    });

    it('does not mark the on-chain balance as fetched when the request fails', async () => {
        mockBalances();
        (BackendUtils.getBlockchainBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();
        store.reset();

        await store.getCombinedBalance();

        expect(store.confirmedBlockchainBalance).toBe(0);
        expect(store.hasBlockchainBalanceData).toBe(false);
    });

    it('fetches Lightning and on-chain balances concurrently in getCombinedBalance', async () => {
        let resolveLightning = (_value: unknown) => {};
        let resolveBlockchain = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValue(
            new Promise((resolve) => {
                resolveLightning = resolve;
            })
        );
        (BackendUtils.getBlockchainBalance as jest.Mock).mockReturnValue(
            new Promise((resolve) => {
                resolveBlockchain = resolve;
            })
        );
        const store = new BalanceStore();

        const pending = store.getCombinedBalance();

        // Both RPCs must be dispatched before either settles
        expect(BackendUtils.getLightningBalance).toHaveBeenCalledTimes(1);
        expect(BackendUtils.getBlockchainBalance).toHaveBeenCalledTimes(1);

        resolveBlockchain({
            total_balance: '100000',
            confirmed_balance: '100000',
            unconfirmed_balance: '0'
        });
        resolveLightning({ balance: '50000', pending_open_balance: '1000' });
        await pending;

        expect(store.lightningBalance).toEqual(50000);
        expect(store.totalBlockchainBalance).toEqual(100000);
    });

    it('does not let an older getCombinedBalance overwrite a newer getCombinedBalance on-chain result', async () => {
        const flushPromises = () =>
            new Promise((resolve) => setTimeout(resolve, 0));
        let resolveFirstLightning = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFirstLightning = resolve;
            })
        );
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '100000',
            confirmed_balance: '100000',
            unconfirmed_balance: '0'
        });
        const store = new BalanceStore();

        const first = store.getCombinedBalance();
        await flushPromises();

        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '55000',
            pending_open_balance: '500'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '60000',
            confirmed_balance: '60000',
            unconfirmed_balance: '0'
        });
        await store.getCombinedBalance();

        expect(store.totalBlockchainBalance).toEqual(60000);
        expect(store.confirmedBlockchainBalance).toEqual(60000);
        expect(store.lightningBalance).toEqual(55000);

        resolveFirstLightning({
            balance: '50000',
            pending_open_balance: '1000'
        });
        await first;

        expect(store.totalBlockchainBalance).toEqual(60000);
        expect(store.confirmedBlockchainBalance).toEqual(60000);
        expect(store.lightningBalance).toEqual(55000);
    });

    it('does not let an older getCombinedBalance overwrite a newer getBlockchainBalance', async () => {
        const flushPromises = () =>
            new Promise((resolve) => setTimeout(resolve, 0));
        let resolveFirstLightning = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFirstLightning = resolve;
            })
        );
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '100000',
            confirmed_balance: '100000',
            unconfirmed_balance: '0'
        });
        const store = new BalanceStore();

        const first = store.getCombinedBalance();
        await flushPromises();

        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '60000',
            confirmed_balance: '60000',
            unconfirmed_balance: '0'
        });
        await store.getBlockchainBalance(true, false);

        expect(store.totalBlockchainBalance).toEqual(60000);

        resolveFirstLightning({
            balance: '50000',
            pending_open_balance: '1000'
        });
        await first;

        expect(store.totalBlockchainBalance).toEqual(60000);
        expect(store.confirmedBlockchainBalance).toEqual(60000);
        expect(store.lightningBalance).toEqual(50000);
    });

    it('does not let an older getCombinedBalance overwrite a newer getLightningBalance', async () => {
        const flushPromises = () =>
            new Promise((resolve) => setTimeout(resolve, 0));
        let resolveFirstBlockchain = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '50000',
            pending_open_balance: '1000'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveFirstBlockchain = resolve;
            })
        );
        const store = new BalanceStore();

        const first = store.getCombinedBalance();
        await flushPromises();

        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '80000',
            pending_open_balance: '0'
        });
        await store.getLightningBalance(true);

        expect(store.lightningBalance).toEqual(80000);

        resolveFirstBlockchain({
            total_balance: '100000',
            confirmed_balance: '100000',
            unconfirmed_balance: '0'
        });
        await first;

        expect(store.lightningBalance).toEqual(80000);
        expect(store.totalBlockchainBalance).toEqual(100000);
    });

    it('ignores in-flight getCombinedBalance results and errors after reset', async () => {
        let rejectLightning = (_err: unknown) => {};
        let resolveBlockchain = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectLightning = reject;
            })
        );
        (BackendUtils.getBlockchainBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveBlockchain = resolve;
            })
        );
        const store = new BalanceStore();

        const pending = store.getCombinedBalance();
        store.reset();

        resolveBlockchain({
            total_balance: '100000',
            confirmed_balance: '100000',
            unconfirmed_balance: '0'
        });
        rejectLightning(new Error('Request timeout'));
        await pending;

        expect(store.totalBlockchainBalance).toEqual(0);
        expect(store.hasBlockchainBalanceData).toBe(false);
        expect(store.lightningBalance).toEqual(0);
        expect(store.error).toBe(false);
        expect(store.loadingBlockchainBalance).toBe(false);
        expect(store.loadingLightningBalance).toBe(false);
    });

    it('does not let a superseded direct fetch overwrite a newer fetch or its error and loading state', async () => {
        let rejectFirst = (_err: unknown) => {};
        let resolveSecond = (_value: unknown) => {};
        (BackendUtils.getBlockchainBalance as jest.Mock)
            .mockReturnValueOnce(
                new Promise((_, reject) => {
                    rejectFirst = reject;
                })
            )
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveSecond = resolve;
                })
            );
        const store = new BalanceStore();

        const first = store.getBlockchainBalance(true, false);
        const second = store.getBlockchainBalance(true, false);

        rejectFirst(new Error('Request timeout'));
        await first;

        expect(store.error).toBe(false);
        expect(store.loadingBlockchainBalance).toBe(true);

        resolveSecond({
            total_balance: '60000',
            confirmed_balance: '60000',
            unconfirmed_balance: '0'
        });
        await second;

        expect(store.totalBlockchainBalance).toEqual(60000);
        expect(store.error).toBe(false);
        expect(store.loadingBlockchainBalance).toBe(false);
    });

    it('sets error when the Lightning balance request fails', async () => {
        (BackendUtils.getLightningBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();

        await store.getLightningBalance(true);

        expect(store.error).toBe(true);
        expect(store.loadingLightningBalance).toBe(false);
    });

    it('sets error when the on-chain balance request fails', async () => {
        (BackendUtils.getBlockchainBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);

        expect(store.error).toBe(true);
        expect(store.loadingBlockchainBalance).toBe(false);
    });

    it('sets error in getCombinedBalance when one request fails', async () => {
        mockBalances();
        (BackendUtils.getLightningBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();
        store.reset();

        await store.getCombinedBalance();

        expect(store.error).toBe(true);
        expect(store.lightningBalance).toEqual(0);
        expect(store.totalBlockchainBalance).toEqual(100000);
    });

    it('keeps the last Lightning balance when its request fails', async () => {
        mockBalances();
        const store = new BalanceStore();
        await store.getCombinedBalance();

        (BackendUtils.getLightningBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        await store.getCombinedBalance();

        expect(store.error).toBe(true);
        expect(store.lightningBalance).toEqual(50000);
        expect(store.pendingOpenBalance).toEqual(1000);
    });

    it('keeps the last on-chain balance when its request fails', async () => {
        mockBalances();
        const store = new BalanceStore();
        await store.getCombinedBalance();

        (BackendUtils.getBlockchainBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        await store.getCombinedBalance();

        expect(store.error).toBe(true);
        expect(store.confirmedBlockchainBalance).toEqual(100000);
        expect(store.totalBlockchainBalance).toEqual(100000);
    });

    it('clears the on-chain balance without on-chain support', async () => {
        mockBalances();
        const store = new BalanceStore();
        await store.getCombinedBalance();

        (BackendUtils.supportsOnchainBalance as jest.Mock).mockReturnValueOnce(
            false
        );
        await store.getCombinedBalance();

        expect(store.error).toBe(false);
        expect(store.totalBlockchainBalance).toEqual(0);
        expect(store.lightningBalance).toEqual(50000);
    });

    it('clears error when the next refresh succeeds', async () => {
        (BackendUtils.getLightningBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();

        await store.getCombinedBalance();
        expect(store.error).toBe(true);

        mockBalances();
        await store.getCombinedBalance();

        expect(store.error).toBe(false);
    });

    it('keeps error until the failed request succeeds', async () => {
        mockBalances();
        (BackendUtils.getBlockchainBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);
        await store.getLightningBalance(true);
        expect(store.error).toBe(true);

        mockBalances();
        await store.getBlockchainBalance(true, false);

        expect(store.error).toBe(false);
    });

    it('keeps the on-chain loading flag while that request is pending', async () => {
        let resolveBlockchain = (_value: unknown) => {};
        (BackendUtils.getBlockchainBalance as jest.Mock).mockReturnValue(
            new Promise((resolve) => {
                resolveBlockchain = resolve;
            })
        );
        (BackendUtils.getLightningBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();

        const onChain = store.getBlockchainBalance(true, false);
        await store.getLightningBalance(true);

        expect(store.loadingLightningBalance).toBe(false);
        expect(store.loadingBlockchainBalance).toBe(true);

        resolveBlockchain(blockchainBalance);
        await onChain;

        expect(store.loadingBlockchainBalance).toBe(false);
    });

    it('keeps the Lightning loading flag while that request is pending', async () => {
        let resolveLightning = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValue(
            new Promise((resolve) => {
                resolveLightning = resolve;
            })
        );
        (BackendUtils.getBlockchainBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();

        const lightning = store.getLightningBalance(true);
        await store.getBlockchainBalance(true, false);

        expect(store.loadingBlockchainBalance).toBe(false);
        expect(store.loadingLightningBalance).toBe(true);

        resolveLightning({ balance: '50000' });
        await lightning;

        expect(store.loadingLightningBalance).toBe(false);
    });

    it('clears error on reset', async () => {
        (BackendUtils.getLightningBalance as jest.Mock).mockRejectedValue(
            new Error('Request timeout')
        );
        const store = new BalanceStore();

        await store.getLightningBalance(true);
        store.reset();

        expect(store.error).toBe(false);
    });
});

describe('BalanceStore cooperative close overlap', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('counts an unconfirmed cooperative close once', async () => {
        // lnd reports the close as 47,151 sats of limbo and as a
        // 50,000 sat unconfirmed closing output at the same time
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValue({
            total_balance: '150000',
            confirmed_balance: '100000',
            unconfirmed_balance: '50000'
        });
        (BackendUtils.getTransactions as jest.Mock).mockResolvedValue({
            transactions: [
                {
                    tx_hash: 'coop',
                    amount: '50000',
                    total_fees: '0',
                    num_confirmations: 0
                }
            ]
        });
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);
        store.setPendingCloseBalance(47151, [
            { closingTxid: 'coop', limboBalance: 47151 }
        ]);

        expect(store.externalUnconfirmedBalance).toEqual(50000);
        expect(store.externalUnconfirmedTxids).toEqual(['coop']);
        expect(store.cooperativeCloseOverlap).toEqual(47151);
    });

    it('keeps the limbo balance of a force close', async () => {
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValue(
            blockchainBalance
        );
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);
        store.setPendingCloseBalance(47151);

        expect(BackendUtils.getTransactions).not.toHaveBeenCalled();
        expect(store.cooperativeCloseOverlap).toEqual(0);
    });
});

describe('BalanceStore force close sweep overlap', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    // regtest vector from #4740: the sweep is broadcast one block before
    // maturity, while lnd still reports the 96,860 sat limbo balance
    const mockUnconfirmedSweep = () => {
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValue({
            total_balance: '1087810',
            confirmed_balance: '991415',
            unconfirmed_balance: '96395'
        });
        (BackendUtils.getTransactions as jest.Mock).mockResolvedValue({
            transactions: [
                {
                    tx_hash: 'sweep',
                    amount: '96395',
                    total_fees: '0',
                    num_confirmations: 0,
                    previous_outpoints: [
                        { outpoint: 'commit:0', is_our_output: false }
                    ]
                }
            ]
        });
    };

    it('counts a force close with an unconfirmed sweep once', async () => {
        mockUnconfirmedSweep();
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);
        store.setPendingCloseBalance(
            96860,
            [],
            [{ txids: ['commit'], limboBalance: 96860 }]
        );

        expect(store.forceCloseSweepOverlap).toEqual(96395);
        // total + pending is 1,088,275 rather than 1,184,670: the sweep
        // output is counted once, and only the 330 sat anchor and the
        // 135 sat fee sit on top of the 1,087,810 sat wallet total until
        // the sweep confirms
        const pending =
            96860 +
            store.externalUnconfirmedBalance -
            store.forceCloseSweepOverlap;
        expect(pending).toEqual(96860);
        expect(store.settledBlockchainBalance + pending).toEqual(1088275);
    });

    it('never drops more than the cooperative close overlap leaves', async () => {
        mockUnconfirmedSweep();
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);
        store.setPendingCloseBalance(
            96860,
            [{ closingTxid: 'sweep', limboBalance: 50000 }],
            [{ txids: ['commit'], limboBalance: 96860 }]
        );

        expect(store.cooperativeCloseOverlap).toEqual(50000);
        expect(store.forceCloseSweepOverlap).toEqual(46860);
    });
});

describe('BalanceStore settled blockchain balance', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('excludes an external unconfirmed deposit', async () => {
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValue({
            total_balance: '150000',
            confirmed_balance: '100000',
            unconfirmed_balance: '50000'
        });
        (BackendUtils.getTransactions as jest.Mock).mockResolvedValue({
            transactions: [
                {
                    tx_hash: 'deposit',
                    amount: '50000',
                    total_fees: '0',
                    num_confirmations: 0
                }
            ]
        });
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);

        expect(store.totalBlockchainBalance).toEqual(150000);
        expect(store.settledBlockchainBalance).toEqual(100000);
    });

    it('keeps unconfirmed change from our own spend', async () => {
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValue({
            total_balance: '150000',
            confirmed_balance: '100000',
            unconfirmed_balance: '50000'
        });
        (BackendUtils.getTransactions as jest.Mock).mockResolvedValue({
            transactions: [
                {
                    tx_hash: 'funding',
                    amount: '-200000',
                    total_fees: '1000',
                    num_confirmations: 0
                }
            ]
        });
        const store = new BalanceStore();

        await store.getBlockchainBalance(true, false);

        expect(store.externalUnconfirmedBalance).toEqual(0);
        expect(store.settledBlockchainBalance).toEqual(150000);
    });

    it('handles a string total before any external balance is set', () => {
        const store = new BalanceStore();
        runInAction(() => {
            store.totalBlockchainBalance = '25000';
        });

        expect(store.settledBlockchainBalance).toEqual(25000);
    });
});
