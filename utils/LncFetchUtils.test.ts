jest.mock('./BackendUtils', () => ({
    isConnected: jest.fn(),
    checkPerms: jest.fn(),
    supportsAccounts: jest.fn(),
    supportsChannelManagement: jest.fn(),
    supportsOnchainBalance: jest.fn(() => true),
    supportsUnconfirmedTransactionOrigin: jest.fn(() => false),
    getLightningBalance: jest.fn(),
    getBlockchainBalance: jest.fn()
}));

import BalanceStore from '../stores/BalanceStore';
import BackendUtils from './BackendUtils';
import { fetchLncData } from './LncFetchUtils';

const backend = jest.mocked(BackendUtils);

const makeStores = () => {
    const SettingsStore = {
        error: false,
        errorMsg: '',
        connect: jest.fn(async (): Promise<string | undefined> => undefined),
        clearConnectError: jest.fn(() => {
            SettingsStore.error = false;
            SettingsStore.errorMsg = '';
        })
    };
    return {
        SettingsStore,
        NodeInfoStore: { getNodeInfo: jest.fn(async () => ({})) },
        UTXOsStore: { listAccounts: jest.fn(async () => []) },
        BalanceStore: { getCombinedBalance: jest.fn(async () => ({})) },
        ChannelsStore: { getChannels: jest.fn(async () => []) }
    };
};

describe('fetchLncData', () => {
    let logSpy: jest.SpyInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        backend.isConnected.mockResolvedValue(true);
        backend.checkPerms.mockResolvedValue(undefined);
        backend.supportsAccounts.mockReturnValue(true);
        backend.supportsChannelManagement.mockReturnValue(true);
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        logSpy.mockRestore();
    });

    it('clears a stale connect error once a session that came up in the background serves the RPCs', async () => {
        const stores = makeStores();
        stores.SettingsStore.error = true;
        stores.SettingsStore.errorMsg = 'stores.SettingsStore.lncConnectError';

        expect(await fetchLncData(false, stores)).toBe(true);

        expect(stores.SettingsStore.connect).not.toHaveBeenCalled();
        expect(stores.NodeInfoStore.getNodeInfo).toHaveBeenCalled();
        expect(stores.SettingsStore.clearConnectError).toHaveBeenCalled();
        expect(stores.SettingsStore.error).toBe(false);
        expect(stores.SettingsStore.errorMsg).toBe('');
    });

    it('keeps the connect error when the RPCs fail', async () => {
        const stores = makeStores();
        stores.SettingsStore.error = true;
        stores.NodeInfoStore.getNodeInfo.mockRejectedValue(
            new Error('Session Not Found')
        );

        expect(await fetchLncData(false, stores)).toBe(false);

        expect(stores.SettingsStore.clearConnectError).not.toHaveBeenCalled();
        expect(stores.SettingsStore.error).toBe(true);
    });

    it('does not touch the store when there is no error', async () => {
        const stores = makeStores();

        expect(await fetchLncData(false, stores)).toBe(true);

        expect(stores.SettingsStore.clearConnectError).not.toHaveBeenCalled();
    });

    it('stops without the RPCs when connect() reports an error', async () => {
        const stores = makeStores();
        backend.isConnected.mockResolvedValue(false);
        stores.SettingsStore.connect.mockResolvedValue(
            'stores.SettingsStore.lncConnectError'
        );

        expect(await fetchLncData(false, stores)).toBe(false);

        expect(stores.SettingsStore.connect).toHaveBeenCalledTimes(1);
        expect(stores.NodeInfoStore.getNodeInfo).not.toHaveBeenCalled();
    });

    it('treats a connect() throw as a connect error', async () => {
        const stores = makeStores();
        backend.isConnected.mockResolvedValue(false);
        stores.SettingsStore.connect.mockRejectedValue(
            new Error('keychain read failed')
        );

        expect(await fetchLncData(false, stores)).toBe(false);

        expect(stores.NodeInfoStore.getNodeInfo).not.toHaveBeenCalled();
    });

    it('connects on a wallet switch even when a session is live', async () => {
        const stores = makeStores();

        expect(await fetchLncData(true, stores)).toBe(true);

        expect(stores.SettingsStore.connect).toHaveBeenCalledTimes(1);
        expect(backend.isConnected).not.toHaveBeenCalled();
        expect(stores.NodeInfoStore.getNodeInfo).toHaveBeenCalled();
    });

    it.each([undefined, 'old timeout'])(
        'stops a stale connection before fetching node data (result: %s)',
        async (result) => {
            const stores = makeStores();
            let current = true;
            stores.SettingsStore.connect.mockImplementation(async () => {
                current = false;
                return result;
            });
            expect(await fetchLncData(true, stores, () => current)).toBe(false);
            expect(backend.checkPerms).not.toHaveBeenCalled();
            expect(stores.NodeInfoStore.getNodeInfo).not.toHaveBeenCalled();
            expect(
                stores.SettingsStore.clearConnectError
            ).not.toHaveBeenCalled();
        }
    );

    it('does not start a connect after a stale connection probe', async () => {
        const stores = makeStores();
        let current = true;
        backend.isConnected.mockImplementationOnce(async () => {
            current = false;
            return false;
        });
        expect(await fetchLncData(false, stores, () => current)).toBe(false);
        expect(stores.SettingsStore.connect).not.toHaveBeenCalled();
    });

    it('stops the remaining refresh after a wallet switch during node info', async () => {
        const stores = makeStores();
        let current = true;
        stores.NodeInfoStore.getNodeInfo.mockImplementation(async () => {
            current = false;
            return {};
        });
        expect(await fetchLncData(false, stores, () => current)).toBe(false);
        expect(stores.UTXOsStore.listAccounts).not.toHaveBeenCalled();
        expect(stores.BalanceStore.getCombinedBalance).not.toHaveBeenCalled();
        expect(stores.SettingsStore.clearConnectError).not.toHaveBeenCalled();
    });

    it('skips accounts and channels when the backend does not support them', async () => {
        const stores = makeStores();
        backend.supportsAccounts.mockReturnValue(false);
        backend.supportsChannelManagement.mockReturnValue(false);

        expect(await fetchLncData(false, stores)).toBe(true);

        expect(stores.UTXOsStore.listAccounts).not.toHaveBeenCalled();
        expect(stores.ChannelsStore.getChannels).not.toHaveBeenCalled();
        expect(stores.BalanceStore.getCombinedBalance).toHaveBeenCalled();
    });

    it('runs accounts, balance, and channels concurrently after getNodeInfo', async () => {
        const stores = makeStores();
        let resolveAccounts!: (value: never[]) => void;
        let resolveBalance!: (value: any) => void;
        let resolveChannels!: (value: never[]) => void;

        stores.UTXOsStore.listAccounts.mockImplementation(
            () => new Promise<never[]>((res) => (resolveAccounts = res))
        );
        stores.BalanceStore.getCombinedBalance.mockImplementation(
            () => new Promise<any>((res) => (resolveBalance = res))
        );
        stores.ChannelsStore.getChannels.mockImplementation(
            () => new Promise<never[]>((res) => (resolveChannels = res))
        );

        const pending = fetchLncData(false, stores);
        await new Promise((resolve) => setImmediate(resolve));

        expect(stores.NodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
        expect(stores.UTXOsStore.listAccounts).toHaveBeenCalledTimes(1);
        expect(stores.BalanceStore.getCombinedBalance).toHaveBeenCalledTimes(1);
        expect(stores.ChannelsStore.getChannels).toHaveBeenCalledTimes(1);

        resolveAccounts([]);
        resolveBalance({});
        resolveChannels([]);
        expect(await pending).toBe(true);
    });

    it('keeps Wallet B balance when Wallet A parallel balance resolves after session invalidation', async () => {
        const balanceStore = new BalanceStore();
        let resolveWalletAAccounts!: (value: never[]) => void;
        let resolveWalletALightning!: (value: any) => void;

        backend.getLightningBalance.mockReturnValueOnce(
            new Promise((res) => {
                resolveWalletALightning = res;
            })
        );

        const stores = {
            ...makeStores(),
            BalanceStore: balanceStore
        };
        stores.UTXOsStore.listAccounts.mockImplementationOnce(
            () => new Promise<never[]>((res) => (resolveWalletAAccounts = res))
        );

        let walletACurrent = true;
        const walletAPending = fetchLncData(
            false,
            stores,
            () => walletACurrent
        );
        await new Promise((resolve) => setImmediate(resolve));

        // Invalidate Wallet A, reset the store, and load Wallet B's 222 sats
        walletACurrent = false;
        balanceStore.reset();
        backend.getLightningBalance.mockResolvedValueOnce({
            balance: '222',
            pending_open_balance: '0'
        });
        backend.getBlockchainBalance.mockResolvedValueOnce({
            total_balance: '0',
            confirmed_balance: '0',
            unconfirmed_balance: '0'
        });
        await balanceStore.getCombinedBalance(false, () => true);
        expect(balanceStore.lightningBalance).toBe(222);

        // Wallet A's delayed balance and accounts resolve
        resolveWalletALightning({ balance: '111', pending_open_balance: '0' });
        resolveWalletAAccounts([]);

        expect(await walletAPending).toBe(false);
        expect(balanceStore.lightningBalance).toBe(222);
        expect(balanceStore.error).toBe(false);
    });
});
