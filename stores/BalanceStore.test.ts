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

    it('drops stale getCombinedBalance results when the session changes', async () => {
        let resolveWalletALightning = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveWalletALightning = resolve;
            })
        );
        const store = new BalanceStore();
        let walletACurrent = true;

        const walletAFetch = store.getCombinedBalance(
            false,
            () => walletACurrent
        );

        // Switch from Wallet A to Wallet B while A's request is still in flight
        walletACurrent = false;
        store.reset();
        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '222',
            pending_open_balance: '0'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '333',
            confirmed_balance: '333',
            unconfirmed_balance: '0'
        });
        await store.getCombinedBalance(false, () => true);

        expect(store.lightningBalance).toEqual(222);
        expect(store.totalBlockchainBalance).toEqual(333);

        // Delayed response from Wallet A must not overwrite Wallet B or trigger
        // a follow-up on-chain balance fetch
        resolveWalletALightning({ balance: '111', pending_open_balance: '50' });
        await walletAFetch;

        expect(store.lightningBalance).toEqual(222);
        expect(store.pendingOpenBalance).toEqual(0);
        expect(store.totalBlockchainBalance).toEqual(333);
        expect(BackendUtils.getBlockchainBalance).toHaveBeenCalledTimes(1);
        expect(store.error).toBe(false);
    });

    it('drops stale on-chain balance responses and errors after session invalidation', async () => {
        let resolveWalletABlockchain = (_value: unknown) => {};
        let rejectWalletALightning = (_error: Error) => {};

        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '111',
            pending_open_balance: '0'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveWalletABlockchain = resolve;
            })
        );

        const store = new BalanceStore();
        let walletACurrent = true;
        const walletACombined = store.getCombinedBalance(
            false,
            () => walletACurrent
        );
        await new Promise((resolve) => setImmediate(resolve));

        // Switch wallets while A's on-chain request is in flight
        walletACurrent = false;
        store.reset();
        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '222',
            pending_open_balance: '0'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '444',
            confirmed_balance: '444',
            unconfirmed_balance: '0'
        });
        await store.getCombinedBalance(false, () => true);

        resolveWalletABlockchain({
            total_balance: '111',
            confirmed_balance: '11',
            unconfirmed_balance: '100'
        });
        await walletACombined;

        expect(store.lightningBalance).toEqual(222);
        expect(store.totalBlockchainBalance).toEqual(444);
        expect(BackendUtils.getTransactions).not.toHaveBeenCalled();
        expect(store.error).toBe(false);

        // Also ensure a stale failure after reset does not flip error on Wallet B
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectWalletALightning = reject;
            })
        );
        const staleFail = store.getCombinedBalance(false, () => true);
        store.reset();
        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '555',
            pending_open_balance: '0'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '666',
            confirmed_balance: '666',
            unconfirmed_balance: '0'
        });
        await store.getCombinedBalance(false, () => true);

        rejectWalletALightning(new Error('old wallet disconnected'));
        await staleFail;

        expect(store.lightningBalance).toEqual(555);
        expect(store.totalBlockchainBalance).toEqual(666);
        expect(store.error).toBe(false);
    });

    it('returns successful values to superseded same-session getLightningBalance callers without reverting store state', async () => {
        let resolveFirst = (_value: unknown) => {};
        let resolveSecond = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock)
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveFirst = resolve;
                })
            )
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveSecond = resolve;
                })
            );

        const store = new BalanceStore();
        const first = store.getLightningBalance(true);
        const second = store.getLightningBalance(true);

        resolveSecond({ balance: '222', pending_open_balance: '10' });
        expect(await second).toEqual({
            lightningBalance: 222,
            pendingOpenBalance: 10
        });
        expect(store.lightningBalance).toEqual(222);
        expect(store.pendingOpenBalance).toEqual(10);
        expect(store.loadingLightningBalance).toBe(false);

        resolveFirst({ balance: '111', pending_open_balance: '5' });
        expect(await first).toEqual({
            lightningBalance: 111,
            pendingOpenBalance: 5
        });
        expect(store.lightningBalance).toEqual(222);
        expect(store.pendingOpenBalance).toEqual(10);
        expect(store.loadingLightningBalance).toBe(false);
        expect(store.error).toBe(false);
    });

    it('returns successful values to superseded same-session getBlockchainBalance callers without reverting store state', async () => {
        let resolveFirst = (_value: unknown) => {};
        let resolveSecond = (_value: unknown) => {};
        (BackendUtils.getBlockchainBalance as jest.Mock)
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveFirst = resolve;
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

        resolveSecond({
            total_balance: '444',
            confirmed_balance: '444',
            unconfirmed_balance: '0'
        });
        const secondResult = await second;
        expect(secondResult?.totalBlockchainBalance).toEqual(444);
        expect(store.totalBlockchainBalance).toEqual(444);

        resolveFirst({
            total_balance: '111',
            confirmed_balance: '111',
            unconfirmed_balance: '0'
        });
        const firstResult = await first;
        expect(firstResult?.totalBlockchainBalance).toEqual(111);
        expect(store.totalBlockchainBalance).toEqual(444);
        expect(store.error).toBe(false);
    });

    it('returns undefined from getLightningBalance when the wallet session is invalidated', async () => {
        let resolveWalletA = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveWalletA = resolve;
            })
        );

        const store = new BalanceStore();
        let current = true;
        const walletAFetch = store.getLightningBalance(
            true,
            false,
            () => current
        );

        current = false;
        store.reset();
        resolveWalletA({ balance: '111', pending_open_balance: '0' });

        expect(await walletAFetch).toBeUndefined();
        expect(store.lightningBalance).toEqual(0);
    });

    it('preserves a newer standalone Lightning balance when getCombinedBalance finishes its delayed on-chain fetch', async () => {
        let resolveCombinedBlockchain = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '111',
            pending_open_balance: '5'
        });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveCombinedBlockchain = resolve;
            })
        );

        const store = new BalanceStore();
        const combined = store.getCombinedBalance(false);
        await new Promise((resolve) => setImmediate(resolve));

        // Standalone Lightning refresh completes while combined on-chain is still in flight
        (BackendUtils.getLightningBalance as jest.Mock).mockResolvedValueOnce({
            balance: '222',
            pending_open_balance: '20'
        });
        const standalone = await store.getLightningBalance(true);
        expect(standalone).toEqual({
            lightningBalance: 222,
            pendingOpenBalance: 20
        });
        expect(store.lightningBalance).toEqual(222);

        // Original combined on-chain response resolves: keep 222 Lightning, apply 444 on-chain
        resolveCombinedBlockchain({
            total_balance: '444',
            confirmed_balance: '444',
            unconfirmed_balance: '0'
        });
        await combined;

        expect(store.lightningBalance).toEqual(222);
        expect(store.pendingOpenBalance).toEqual(20);
        expect(store.totalBlockchainBalance).toEqual(444);
        expect(store.hasBlockchainBalanceData).toBe(true);
        expect(store.error).toBe(false);
    });

    it('preserves a newer standalone Lightning balance that completes during getCombinedBalance Lightning fetch', async () => {
        let resolveCombinedLightning = (_value: unknown) => {};
        (BackendUtils.getLightningBalance as jest.Mock)
            .mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveCombinedLightning = resolve;
                })
            )
            .mockResolvedValueOnce({
                balance: '222',
                pending_open_balance: '0'
            });
        (BackendUtils.getBlockchainBalance as jest.Mock).mockResolvedValueOnce({
            total_balance: '333',
            confirmed_balance: '333',
            unconfirmed_balance: '0'
        });

        const store = new BalanceStore();
        const combined = store.getCombinedBalance(false);

        await store.getLightningBalance(true);
        expect(store.lightningBalance).toEqual(222);

        resolveCombinedLightning({
            balance: '111',
            pending_open_balance: '0'
        });
        await combined;

        expect(store.lightningBalance).toEqual(222);
        expect(store.totalBlockchainBalance).toEqual(333);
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
