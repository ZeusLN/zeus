jest.mock('react-native-randombytes', () => ({
    randomBytes: () => Buffer.alloc(32)
}));
jest.mock('../utils/BackendUtils', () => ({
    getChannels: jest.fn(),
    getPendingChannels: jest.fn(),
    getClosedChannels: jest.fn(),
    getNodeInfo: jest.fn(() => Promise.resolve(null)),
    getPayments: jest.fn(() => Promise.resolve({ payments: [] })),
    closeChannel: jest.fn(),
    connectPeer: jest.fn(),
    openChannelSync: jest.fn(),
    openChannelStream: jest.fn(),
    fundPsbt: jest.fn(),
    signPsbt: jest.fn(),
    fundingStateStep: jest.fn(),
    supportsClosedChannels: jest.fn(() => false),
    supportsPendingChannels: jest.fn(() => false),
    isLNDBased: jest.fn(() => false)
}));
jest.mock('../utils/LocaleUtils');
// the real BackendUtils, loaded below with jest.requireActual, reads the
// implementation from Stores and constructs every backend
jest.mock('./Stores');
const mockLdkCloseChannel = jest.fn();
function mockBackend() {
    return {
        __esModule: true,
        default: class {
            closeChannel = (...args: any[]) => mockLdkCloseChannel(...args);
        }
    };
}
jest.mock('../backends/LND', () => mockBackend());
jest.mock('../backends/LightningNodeConnect', () => mockBackend());
jest.mock('../backends/EmbeddedLND', () => mockBackend());
jest.mock('../backends/LdkNode', () => mockBackend());
jest.mock('../backends/CLNRest', () => mockBackend());
jest.mock('../backends/LndHub', () => mockBackend());
jest.mock('../backends/NostrWalletConnect', () => mockBackend());
// the stub PSBT of the batch tests does not parse
jest.mock('../utils/ChannelOpenUtils', () => ({
    ...jest.requireActual('../utils/ChannelOpenUtils'),
    signingKeepsTxid: () => true
}));

import { autorun } from 'mobx';

import ChannelsStore from './ChannelsStore';
import BackendUtils from '../utils/BackendUtils';
import ChannelInfo from '../models/ChannelInfo';
import { settingsStore } from './Stores';
import { parseLdkNodeError } from '../utils/ErrorUtils';

const RealBackendUtils = jest.requireActual('../utils/BackendUtils').default;

const channel = (
    localBalance: number,
    remoteBalance: number,
    active: boolean
) => ({
    active,
    local_balance: String(localBalance),
    remote_balance: String(remoteBalance),
    remote_pubkey: `pubkey-${localBalance}-${remoteBalance}`,
    channel_id: `chan-${localBalance}-${remoteBalance}`
});

// cln-rest short-circuits the node-info enrichment reaction, which would
// otherwise leave its 10s lookup timeout pending after each test. The balance
// accounting under test is implementation independent.
const makeStore = () =>
    new ChannelsStore(
        { implementation: 'cln-rest' } as any,
        { setPendingCloseBalance: jest.fn() } as any
    );

describe('ChannelsStore.getChannels', () => {
    let store: ChannelsStore;

    beforeEach(() => {
        jest.clearAllMocks();
        store = makeStore();
    });

    it('splits local balance by channel activity', async () => {
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true), channel(4000, 1000, false)]
        } as any);

        await store.getChannels();

        expect(store.hasChannelData).toBe(true);
        expect(store.totalOutbound).toBe(11243);
        expect(store.totalInbound).toBe(5000);
        // the offline channel's local balance is tracked apart from its
        // total capacity, so callers can tell it from an empty wallet
        expect(store.totalOutboundOffline).toBe(4000);
        expect(store.totalOffline).toBe(5000);
    });

    it('reports no capacity, not stale capacity, when every channel is offline', async () => {
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, false)]
        } as any);

        await store.getChannels();

        expect(store.totalOutbound).toBe(0);
        expect(store.totalOutboundOffline).toBe(11243);
    });

    it('keeps the previous totals visible while a refresh is in flight', async () => {
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true)]
        } as any);
        await store.getChannels();

        let release: (value: any) => void = () => {};
        jest.mocked(BackendUtils.getChannels).mockReturnValue(
            new Promise((resolve) => {
                release = resolve;
            }) as any
        );

        const refresh = store.getChannels();

        // Observers such as ChoosePaymentMethod read these synchronously while
        // the fetch is outstanding. Zeroing them here is what let a 12,000 sat
        // payment be offered against 11,243 sats of real capacity.
        expect(store.hasChannelData).toBe(true);
        expect(store.totalOutbound).toBe(11243);
        expect(store.channels.length).toBe(1);

        release({ channels: [channel(9000, 5000, true)] });
        await refresh;

        expect(store.totalOutbound).toBe(9000);
    });

    it('never publishes the data flag ahead of the totals', async () => {
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true)]
        } as any);
        await store.getChannels();

        // an observer of the store sees every intermediate state, the way
        // ChoosePaymentMethod does
        const seen: Array<{ flag: boolean; outbound: number }> = [];
        const dispose = autorun(() =>
            seen.push({
                flag: store.hasChannelData,
                outbound: store.totalOutbound + store.totalOutboundOffline
            })
        );

        await store.getChannels();
        await store.getChannels();
        dispose();

        // the flag reading true against zeroed totals is the state that
        // renders "not enough funds" for a wallet that has the funds
        expect(seen.some((s) => s.flag && s.outbound === 0)).toBe(false);
    });

    it('clears the totals and the data flag when the fetch fails', async () => {
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true)]
        } as any);
        await store.getChannels();

        jest.mocked(BackendUtils.getChannels).mockRejectedValue(
            new Error('offline')
        );
        await store.getChannels();

        expect(store.hasChannelData).toBe(false);
        expect(store.totalOutbound).toBe(0);
        expect(store.totalOutboundOffline).toBe(0);
        expect(store.totalInbound).toBe(0);
        expect(store.totalOffline).toBe(0);
        expect(store.channels).toEqual([]);
        expect(store.error).toBe(true);
    });

    it('drops stale channel, closed, and pending responses after session invalidation', async () => {
        const balanceStore = { setPendingCloseBalance: jest.fn() };
        const scopedStore = new ChannelsStore(
            { implementation: 'cln-rest' } as any,
            balanceStore as any
        );
        jest.mocked(BackendUtils.supportsClosedChannels).mockReturnValue(true);
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(true);

        let resolveAChannels = (_value: any) => {};
        let resolveAClosed = (_value: any) => {};
        let resolveAPending = (_value: any) => {};
        jest.mocked(BackendUtils.getChannels).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveAChannels = resolve;
            }) as any
        );
        jest.mocked(BackendUtils.getClosedChannels).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveAClosed = resolve;
            }) as any
        );
        jest.mocked(BackendUtils.getPendingChannels).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveAPending = resolve;
            }) as any
        );

        let walletACurrent = true;
        const walletAPending = scopedStore.getChannels(() => walletACurrent);

        // Switch to Wallet B
        walletACurrent = false;
        scopedStore.reset();
        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: [channel(22200, 5000, true)]
        } as any);
        jest.mocked(BackendUtils.getClosedChannels).mockResolvedValueOnce({
            channels: []
        } as any);
        jest.mocked(BackendUtils.getPendingChannels).mockResolvedValueOnce({
            total_limbo_balance: '500',
            pending_open_channels: [],
            pending_closing_channels: [],
            waiting_close_channels: [],
            pending_force_closing_channels: []
        } as any);
        await scopedStore.getChannels(() => true);

        expect(scopedStore.totalOutbound).toBe(22200);
        expect(balanceStore.setPendingCloseBalance).toHaveBeenCalledTimes(1);
        expect(balanceStore.setPendingCloseBalance).toHaveBeenCalledWith(
            '500',
            [],
            []
        );

        // Delayed Wallet A responses must not overwrite Wallet B
        resolveAChannels({ channels: [channel(11100, 1000, true)] });
        resolveAClosed({
            channels: [{ ...channel(0, 0, false), close_type: 'REMOTE' }]
        });
        resolveAPending({
            total_limbo_balance: '999',
            pending_open_channels: [],
            pending_closing_channels: [],
            waiting_close_channels: [],
            pending_force_closing_channels: []
        });
        await walletAPending;

        expect(scopedStore.totalOutbound).toBe(22200);
        expect(scopedStore.channels).toHaveLength(1);
        expect(scopedStore.closedChannels).toHaveLength(0);
        expect(balanceStore.setPendingCloseBalance).toHaveBeenCalledTimes(1);
        expect(scopedStore.error).toBe(false);

        jest.mocked(BackendUtils.supportsClosedChannels).mockReturnValue(false);
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(
            false
        );
    });

    it('ignores stale getChannels rejections after session invalidation', async () => {
        let rejectAChannels = (_error: Error) => {};
        jest.mocked(BackendUtils.getChannels).mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectAChannels = reject;
            }) as any
        );

        let walletACurrent = true;
        const walletAPending = store.getChannels(() => walletACurrent);

        walletACurrent = false;
        store.reset();
        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: [channel(22200, 5000, true)]
        } as any);
        await store.getChannels(() => true);

        rejectAChannels(new Error('old wallet disconnected'));
        await walletAPending;

        expect(store.hasChannelData).toBe(true);
        expect(store.totalOutbound).toBe(22200);
        expect(store.channels).toHaveLength(1);
        expect(store.error).toBe(false);
    });
});

describe('ChannelsStore enrichment staleness guards', () => {
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(BackendUtils.getNodeInfo).mockImplementation(() =>
            Promise.resolve(null)
        );
        jest.mocked(BackendUtils.supportsClosedChannels).mockReturnValue(false);
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(
            false
        );
        jest.mocked(BackendUtils.isLNDBased).mockReturnValue(false);
    });

    afterEach(() => {
        jest.mocked(BackendUtils.supportsClosedChannels).mockReturnValue(false);
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(
            false
        );
        jest.mocked(BackendUtils.isLNDBased).mockReturnValue(false);
    });

    it('drops stale open-channel enrichment after reset and wallet switch', async () => {
        jest.mocked(BackendUtils.isLNDBased).mockReturnValue(true);
        const lndStore = new ChannelsStore(
            { implementation: 'lnd' } as any,
            { setPendingCloseBalance: jest.fn() } as any
        );

        let resolvePeerA = (_value: any) => {};
        jest.mocked(BackendUtils.getNodeInfo).mockImplementation(
            ([pubkey]: any) => {
                if (pubkey === 'pubkey-a') {
                    return new Promise((resolve) => {
                        resolvePeerA = resolve;
                    }) as any;
                }
                return Promise.resolve({
                    node: { alias: 'Peer B', pub_key: 'pubkey-b' }
                }) as any;
            }
        );

        // Wallet A loads a channel whose peer lookup stays pending
        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: [
                {
                    ...channel(11100, 1000, true),
                    remote_pubkey: 'pubkey-a',
                    channel_id: 'chan-a',
                    pending_htlcs: [
                        {
                            incoming: false,
                            amount: '100',
                            hash_lock: 'hash-a',
                            expiration_height: 10
                        }
                    ]
                }
            ]
        } as any);
        await lndStore.getChannels();
        await flush();

        expect(BackendUtils.getNodeInfo).toHaveBeenCalledWith(['pubkey-a']);

        // Switch to Wallet B while Wallet A's peer lookup is still pending
        lndStore.reset();
        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: [
                {
                    ...channel(22200, 5000, true),
                    remote_pubkey: 'pubkey-b',
                    channel_id: 'chan-b',
                    pending_htlcs: [
                        {
                            incoming: true,
                            amount: '200',
                            hash_lock: 'hash-b',
                            expiration_height: 20
                        }
                    ]
                }
            ]
        } as any);
        await lndStore.getChannels();
        await flush();

        expect(lndStore.channels.map((c) => c.channelId)).toEqual(['chan-b']);
        expect(lndStore.enrichedChannels.map((c) => c.channelId)).toEqual([
            'chan-b'
        ]);
        expect(lndStore.filteredChannels.map((c) => c.channelId)).toEqual([
            'chan-b'
        ]);
        expect(lndStore.pendingHTLCs.map((h) => h.hash_lock)).toEqual([
            'hash-b'
        ]);

        // Resolve Wallet A's delayed peer lookup
        resolvePeerA({ node: { alias: 'Peer A', pub_key: 'pubkey-a' } });
        await flush();

        expect(lndStore.channels.map((c) => c.channelId)).toEqual(['chan-b']);
        expect(lndStore.enrichedChannels.map((c) => c.channelId)).toEqual([
            'chan-b'
        ]);
        expect(lndStore.filteredChannels.map((c) => c.channelId)).toEqual([
            'chan-b'
        ]);
        expect(lndStore.nodes['pubkey-a']).toBeUndefined();
        expect(lndStore.aliasMap.get('pubkey-a')).toBeUndefined();
        expect(lndStore.pendingHTLCs.map((h) => h.hash_lock)).toEqual([
            'hash-b'
        ]);
    });

    it('drops stale pending and closed channel enrichments after reset', async () => {
        jest.mocked(BackendUtils.supportsClosedChannels).mockReturnValue(true);
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(true);
        const lndStore = new ChannelsStore(
            { implementation: 'lnd' } as any,
            { setPendingCloseBalance: jest.fn() } as any
        );

        let resolvePendingPeerA = (_value: any) => {};
        let resolveClosedPeerA = (_value: any) => {};
        jest.mocked(BackendUtils.getNodeInfo).mockImplementation(
            ([pubkey]: any) => {
                if (pubkey === 'pending-peer-a') {
                    return new Promise((resolve) => {
                        resolvePendingPeerA = resolve;
                    }) as any;
                }
                if (pubkey === 'closed-peer-a') {
                    return new Promise((resolve) => {
                        resolveClosedPeerA = resolve;
                    }) as any;
                }
                return Promise.resolve({
                    node: { alias: `Alias ${pubkey}`, pub_key: pubkey }
                }) as any;
            }
        );

        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: []
        } as any);
        jest.mocked(BackendUtils.getClosedChannels).mockResolvedValueOnce({
            channels: [
                {
                    ...channel(0, 0, false),
                    remote_pubkey: 'closed-peer-a',
                    channel_id: 'closed-a',
                    close_type: 'REMOTE'
                }
            ]
        } as any);
        jest.mocked(BackendUtils.getPendingChannels).mockResolvedValueOnce({
            total_limbo_balance: '0',
            pending_open_channels: [
                {
                    channel: {
                        ...channel(1000, 0, false),
                        remote_pubkey: 'pending-peer-a',
                        remote_node_pub: 'pending-peer-a',
                        channel_point: 'pending-a:0'
                    },
                    confirmations_until_active: 3,
                    confirmation_height: 0
                }
            ],
            pending_closing_channels: [],
            waiting_close_channels: [],
            pending_force_closing_channels: []
        } as any);
        await lndStore.getChannels();
        await flush();

        expect(BackendUtils.getNodeInfo).toHaveBeenCalledWith([
            'pending-peer-a'
        ]);
        expect(BackendUtils.getNodeInfo).toHaveBeenCalledWith([
            'closed-peer-a'
        ]);

        // Switch to Wallet B
        lndStore.reset();
        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: []
        } as any);
        jest.mocked(BackendUtils.getClosedChannels).mockResolvedValueOnce({
            channels: [
                {
                    ...channel(0, 0, false),
                    remote_pubkey: 'closed-peer-b',
                    channel_id: 'closed-b',
                    close_type: 'REMOTE'
                }
            ]
        } as any);
        jest.mocked(BackendUtils.getPendingChannels).mockResolvedValueOnce({
            total_limbo_balance: '0',
            pending_open_channels: [
                {
                    channel: {
                        ...channel(2000, 0, false),
                        remote_pubkey: 'pending-peer-b',
                        remote_node_pub: 'pending-peer-b',
                        channel_point: 'pending-b:0'
                    },
                    confirmations_until_active: 1,
                    confirmation_height: 0
                }
            ],
            pending_closing_channels: [],
            waiting_close_channels: [],
            pending_force_closing_channels: []
        } as any);
        await lndStore.getChannels();
        await flush();

        resolvePendingPeerA({
            node: { alias: 'Pending A', pub_key: 'pending-peer-a' }
        });
        resolveClosedPeerA({
            node: { alias: 'Closed A', pub_key: 'closed-peer-a' }
        });
        await flush();

        expect(
            lndStore.enrichedPendingChannels.map((c) => c.remotePubkey)
        ).toEqual(['pending-peer-b']);
        expect(
            lndStore.filteredPendingChannels.map((c) => c.remotePubkey)
        ).toEqual(['pending-peer-b']);
        expect(lndStore.enrichedClosedChannels.map((c) => c.channelId)).toEqual(
            ['closed-b']
        );
        expect(lndStore.filteredClosedChannels.map((c) => c.channelId)).toEqual(
            ['closed-b']
        );
    });

    it('drops superseded enrichment on same-wallet refresh and does not clear active loading', async () => {
        const lndStore = new ChannelsStore(
            { implementation: 'lnd' } as any,
            { setPendingCloseBalance: jest.fn() } as any
        );

        let resolveFirstPeer = (_value: any) => {};
        jest.mocked(BackendUtils.getNodeInfo).mockImplementation(
            ([pubkey]: any) => {
                if (pubkey === 'peer-old') {
                    return new Promise((resolve) => {
                        resolveFirstPeer = resolve;
                    }) as any;
                }
                return Promise.resolve({
                    node: { alias: 'Peer New', pub_key: 'peer-new' }
                }) as any;
            }
        );

        // First refresh starts slow peer lookup
        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: [
                {
                    ...channel(1000, 1000, true),
                    remote_pubkey: 'peer-old',
                    channel_id: 'chan-old'
                }
            ]
        } as any);
        await lndStore.getChannels();
        await flush();

        // Second refresh in the same wallet completes first
        jest.mocked(BackendUtils.getChannels).mockResolvedValueOnce({
            channels: [
                {
                    ...channel(5000, 5000, true),
                    remote_pubkey: 'peer-new',
                    channel_id: 'chan-new'
                }
            ]
        } as any);
        await lndStore.getChannels();
        await flush();

        // Start a third fetch that is still loading while the first peer lookup resolves
        let resolveThirdChannels = (_value: any) => {};
        jest.mocked(BackendUtils.getChannels).mockReturnValueOnce(
            new Promise((resolve) => {
                resolveThirdChannels = resolve;
            }) as any
        );
        const thirdFetch = lndStore.getChannels();
        expect(lndStore.loading).toBe(true);

        resolveFirstPeer({ node: { alias: 'Peer Old', pub_key: 'peer-old' } });
        await flush();

        expect(lndStore.loading).toBe(true);
        expect(lndStore.enrichedChannels.map((c) => c.channelId)).toEqual([
            'chan-new'
        ]);
        expect(lndStore.filteredChannels.map((c) => c.channelId)).toEqual([
            'chan-new'
        ]);

        resolveThirdChannels({
            channels: [
                {
                    ...channel(5000, 5000, true),
                    remote_pubkey: 'peer-new',
                    channel_id: 'chan-new'
                }
            ]
        });
        await thirdFetch;
        await flush();

        expect(lndStore.loading).toBe(false);
    });
});

describe('ChannelsStore pending channel data flag', () => {
    const NO_PENDING = {
        pending_open_channels: [],
        pending_closing_channels: [],
        pending_force_closing_channels: [],
        waiting_close_channels: []
    };
    const getChannels = jest.mocked(BackendUtils.getChannels);
    const getPendingChannels = jest.mocked(BackendUtils.getPendingChannels);
    const supportsPendingChannels =
        BackendUtils.supportsPendingChannels as jest.Mock;
    const tick = () => new Promise((resolve) => setTimeout(resolve, 0));

    beforeEach(() => {
        jest.clearAllMocks();
        supportsPendingChannels.mockReturnValue(true);
        getChannels.mockResolvedValue({ channels: [] } as any);
        getPendingChannels.mockResolvedValue(NO_PENDING as any);
    });

    afterEach(() => supportsPendingChannels.mockReturnValue(false));

    it('is set by a fetch and cleared by a reset', async () => {
        const store = makeStore();
        expect(store.hasPendingChannelData).toBe(false);

        await store.getChannels();
        expect(store.hasPendingChannelData).toBe(true);

        store.reset();
        expect(store.hasPendingChannelData).toBe(false);
    });

    it('stays unset while only the open channels have loaded', async () => {
        getPendingChannels.mockReturnValue(new Promise(() => {}) as any);
        const store = makeStore();

        store.getChannels();
        await tick();

        expect(store.hasChannelData).toBe(true);
        expect(store.hasPendingChannelData).toBe(false);
    });

    it('stays unset when the pending fetch fails before the open channels load', async () => {
        let release: (value: any) => void = () => {};
        getChannels.mockReturnValue(
            new Promise((resolve) => {
                release = resolve;
            }) as any
        );
        getPendingChannels.mockRejectedValue(new Error('offline'));
        const store = makeStore();

        await store.getChannels();
        release({ channels: [] });
        await tick();

        // the late channel list sets its own flag again
        expect(store.hasChannelData).toBe(true);
        expect(store.hasPendingChannelData).toBe(false);
    });

    it('is cleared when a refresh fails', async () => {
        const store = makeStore();
        await store.getChannels();

        getPendingChannels.mockRejectedValue(new Error('offline'));
        await store.getChannels();

        expect(store.hasPendingChannelData).toBe(false);
    });
});

describe('ChannelsStore pending close balance', () => {
    afterEach(() => {
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(
            false
        );
    });

    it('hands BalanceStore the force closes a sweep can overlap', async () => {
        const balanceStore = { setPendingCloseBalance: jest.fn() };
        const store = new ChannelsStore(
            { implementation: 'cln-rest' } as any,
            balanceStore as any
        );
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(true);
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: []
        } as any);
        jest.mocked(BackendUtils.getPendingChannels).mockResolvedValue({
            total_limbo_balance: '96860',
            pending_open_channels: [],
            pending_closing_channels: [],
            waiting_close_channels: [],
            pending_force_closing_channels: [
                {
                    channel: channel(96860, 0, false),
                    closing_txid: 'commit',
                    limbo_balance: '96860',
                    blocks_til_maturity: 1,
                    pending_htlcs: []
                }
            ]
        } as any);

        await store.getChannels();

        expect(balanceStore.setPendingCloseBalance).toHaveBeenCalledWith(
            '96860',
            [],
            [{ txids: ['commit'], limboBalance: 96860 }]
        );
    });
});

describe('ChannelsStore.closeChannel', () => {
    let store: ChannelsStore;
    let balanceStore: {
        setPendingCloseBalance: jest.Mock;
        getCombinedBalance: jest.Mock;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.useFakeTimers();
        balanceStore = {
            setPendingCloseBalance: jest.fn(),
            getCombinedBalance: jest.fn(() => Promise.resolve())
        };
        store = new ChannelsStore(
            { implementation: 'cln-rest' } as any,
            balanceStore as any
        );
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: []
        } as any);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    const expectOneRefresh = () => {
        expect(BackendUtils.getChannels).toHaveBeenCalledTimes(1);
        expect(balanceStore.getCombinedBalance).toHaveBeenCalledTimes(1);
        // resetting would show zero balances until the reload completes
        expect(balanceStore.getCombinedBalance).toHaveBeenCalledWith();
    };

    it('reloads channels and balances when the close request succeeds', async () => {
        jest.mocked(BackendUtils.closeChannel).mockResolvedValue({} as any);

        await store.closeChannel(undefined, 'chan');

        expectOneRefresh();
        expect(store.closeChannelErr).toBeNull();
    });

    it('reloads channels and balances when the close request fails', async () => {
        jest.mocked(BackendUtils.closeChannel).mockRejectedValue(
            new Error('fee proposal exceeds max fee')
        );

        await store.closeChannel(undefined, 'chan');

        expectOneRefresh();
        expect(store.closeChannelErr).toBeTruthy();
    });

    it('clears the channel list when the node is unreachable for both the close and the refresh', async () => {
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true)]
        } as any);
        await store.getChannels();
        jest.clearAllMocks();

        jest.mocked(BackendUtils.closeChannel).mockRejectedValue(
            new Error('offline')
        );
        jest.mocked(BackendUtils.getChannels).mockRejectedValue(
            new Error('offline')
        );

        await store.closeChannel(undefined, 'chan');
        await jest.advanceTimersByTimeAsync(0);

        expectOneRefresh();
        expect(store.closeChannelErr).toBe('offline');
        expect(store.channels).toEqual([]);
        expect(store.hasChannelData).toBe(false);
        expect(store.error).toBe(true);
    });

    it('reloads channels and balances when the close request is still pending after six seconds', async () => {
        jest.mocked(BackendUtils.closeChannel).mockReturnValue(
            new Promise(() => {}) as any
        );

        const close = store.closeChannel(undefined, 'chan');
        await jest.advanceTimersByTimeAsync(6000);
        await close;

        expectOneRefresh();
    });

    it('passes the channel point and close options to the backend on LND', async () => {
        store = new ChannelsStore(
            { implementation: 'lnd' } as any,
            balanceStore as any
        );
        jest.mocked(BackendUtils.closeChannel).mockResolvedValue({} as any);

        await store.closeChannel(
            { funding_txid_str: 'txid', output_index: '1' },
            undefined,
            '10',
            false,
            'bcrt1qdelivery'
        );

        expect(BackendUtils.closeChannel).toHaveBeenCalledWith([
            'txid',
            '1',
            false,
            '10',
            'bcrt1qdelivery'
        ]);
        expectOneRefresh();
    });

    it('ignores a result that arrives after the forced resolution', async () => {
        let reject: (error: Error) => void = () => {};
        jest.mocked(BackendUtils.closeChannel).mockReturnValue(
            new Promise((_, rej) => {
                reject = rej;
            }) as any
        );

        const close = store.closeChannel(undefined, 'chan');
        await jest.advanceTimersByTimeAsync(6000);
        await close;
        // the REST close call stays open until the request times out
        reject(new Error('Request timeout'));
        await jest.advanceTimersByTimeAsync(0);

        expect(store.closeChannelErr).toBeNull();
        expectOneRefresh();
    });

    describe('on LDK Node', () => {
        const CHANNEL_POINT = { funding_txid_str: 'txid', output_index: '1' };

        beforeEach(() => {
            store = new ChannelsStore(
                { implementation: 'ldk-node' } as any,
                balanceStore as any
            );
        });

        it('reports a close that fails after six seconds', async () => {
            let reject: (error: Error) => void = () => {};
            jest.mocked(BackendUtils.closeChannel).mockReturnValue(
                new Promise((_, rej) => {
                    reject = rej;
                }) as any
            );

            const close = store.closeChannel(CHANNEL_POINT);
            await jest.advanceTimersByTimeAsync(10_000);

            expect(store.closingChannel).toBe(true);
            expect(BackendUtils.getChannels).not.toHaveBeenCalled();

            // the backend resolves on LDK's channelClosed event, which
            // comes once the shutdown negotiation ends
            reject(new Error('cooperative close became a force close'));
            await close;

            expect(store.closingChannel).toBe(false);
            expect(store.closeChannelErr).toBe(
                'cooperative close became a force close'
            );
            expectOneRefresh();
        });

        it('reloads channels and balances once the close succeeds', async () => {
            jest.mocked(BackendUtils.closeChannel).mockResolvedValue({} as any);

            await store.closeChannel(CHANNEL_POINT);

            expectOneRefresh();
            expect(store.closeChannelErr).toBeNull();
        });

        // the error the backend throws when LDK force closes a channel
        // after a failed cooperative close
        const channelClosedError = () =>
            Object.assign(new Error('force closed instead'), {
                channelClosed: true
            });

        it('does not send a second close request for a channel the failed close already closed', async () => {
            jest.mocked(BackendUtils.closeChannel).mockRejectedValue(
                channelClosedError()
            );
            await store.closeChannel(CHANNEL_POINT);

            expect(store.closedByFailedCloseChannelPoint).toBe('txid:1');
            expect(store.closeChannelErr).toBe('force closed instead');
            expectOneRefresh();

            // the Channel view still shows the channel it was opened with
            jest.mocked(BackendUtils.closeChannel).mockRejectedValue(
                new Error('Channel with funding txid txid not found')
            );
            await store.closeChannel(CHANNEL_POINT);

            expect(BackendUtils.closeChannel).toHaveBeenCalledTimes(1);
            expect(store.closeChannelErr).toBe('force closed instead');
            expect(store.closingChannel).toBe(false);
            expectOneRefresh();
        });

        it('still closes another channel after a failed close closed one', async () => {
            jest.mocked(BackendUtils.closeChannel).mockRejectedValueOnce(
                channelClosedError()
            );
            await store.closeChannel(CHANNEL_POINT);

            jest.mocked(BackendUtils.closeChannel).mockResolvedValue({} as any);
            await store.closeChannel({
                funding_txid_str: 'txid',
                output_index: '2'
            });

            expect(BackendUtils.closeChannel).toHaveBeenCalledTimes(2);
            expect(BackendUtils.closeChannel).toHaveBeenLastCalledWith([
                'txid',
                '2',
                undefined,
                undefined,
                undefined
            ]);
            expect(store.closeChannelErr).toBeNull();
        });

        it('allows a retry after a close error that left the channel open', async () => {
            jest.mocked(BackendUtils.closeChannel).mockRejectedValueOnce(
                new Error('peer is offline')
            );
            await store.closeChannel(CHANNEL_POINT);

            expect(store.closedByFailedCloseChannelPoint).toBeNull();
            expect(store.closeChannelErr).toBe('peer is offline');

            jest.mocked(BackendUtils.closeChannel).mockResolvedValue({} as any);
            await store.closeChannel(CHANNEL_POINT);

            expect(BackendUtils.closeChannel).toHaveBeenCalledTimes(2);
            expect(store.closeChannelErr).toBeNull();
        });

        it('reports a requested force close as a success', async () => {
            jest.mocked(BackendUtils.closeChannel).mockResolvedValue({} as any);

            await store.closeChannel(CHANNEL_POINT, undefined, undefined, true);

            expect(BackendUtils.closeChannel).toHaveBeenCalledWith([
                'txid',
                '1',
                true,
                undefined,
                undefined
            ]);
            expect(store.closedByFailedCloseChannelPoint).toBeNull();
            expect(store.closeChannelErr).toBeNull();
            expectOneRefresh();
        });

        it('does not send a second close request when the error passes through BackendUtils.call', async () => {
            settingsStore.implementation = 'ldk-node';
            // only the first request should reach the backend
            jest.mocked(BackendUtils.closeChannel).mockImplementationOnce(
                (...args: any[]) => RealBackendUtils.closeChannel(...args)
            );
            mockLdkCloseChannel.mockRejectedValueOnce(channelClosedError());

            await store.closeChannel(CHANNEL_POINT);

            expect(mockLdkCloseChannel).toHaveBeenCalledWith([
                'txid',
                '1',
                undefined,
                undefined,
                undefined
            ]);
            expect(store.closedByFailedCloseChannelPoint).toBe('txid:1');
            expect(store.closeChannelErr).toBe('force closed instead');

            await store.closeChannel(CHANNEL_POINT);

            expect(mockLdkCloseChannel).toHaveBeenCalledTimes(1);
            expect(store.closeChannelErr).toBe('force closed instead');
        });
    });

    describe('on LNC', () => {
        const CHANNEL_POINT = { funding_txid_str: 'txid', output_index: '1' };

        beforeEach(() => {
            store = new ChannelsStore(
                { implementation: 'lightning-node-connect' } as any,
                balanceStore as any
            );
        });

        it('reloads channels and balances once the close stream succeeds', async () => {
            jest.mocked(BackendUtils.closeChannel).mockResolvedValue({} as any);

            await store.closeChannel(CHANNEL_POINT);

            expectOneRefresh();
            expect(store.closeChannelErr).toBeNull();
        });

        it('reloads channels and balances when the close stream fails', async () => {
            jest.mocked(BackendUtils.closeChannel).mockRejectedValue(
                new Error('peer is offline')
            );

            await store.closeChannel(CHANNEL_POINT);

            expectOneRefresh();
            expect(store.closeChannelErr).toBe('peer is offline');
        });

        it('waits for the close stream instead of resolving after six seconds', async () => {
            let finishClose: () => void = () => {};
            jest.mocked(BackendUtils.closeChannel).mockReturnValue(
                new Promise((resolve) => {
                    finishClose = () => resolve({});
                }) as any
            );

            const close = store.closeChannel(CHANNEL_POINT);
            await jest.advanceTimersByTimeAsync(60_000);

            expect(store.closingChannel).toBe(true);
            expect(BackendUtils.getChannels).not.toHaveBeenCalled();

            finishClose();
            await close;

            expect(store.closingChannel).toBe(false);
            expectOneRefresh();
        });
    });
});

describe('ChannelsStore.haveAnnouncedChannels', () => {
    const pendingChannels = (pendingOpen: any[]) => ({
        pending_open_channels: pendingOpen,
        pending_closing_channels: [],
        pending_force_closing_channels: [],
        waiting_close_channels: []
    });

    // lets the enrichment reactions of all channel lists run to completion
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(true);
        jest.mocked(BackendUtils.getPendingChannels).mockResolvedValue(
            pendingChannels([])
        );
    });

    afterEach(() => {
        jest.mocked(BackendUtils.supportsPendingChannels).mockReturnValue(
            false
        );
        jest.mocked(BackendUtils.supportsClosedChannels).mockReturnValue(false);
    });

    it('is not cleared by a pending channel', async () => {
        const store = makeStore();
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [
                channel(11243, 5000, true),
                { ...channel(4000, 1000, true), private: true }
            ]
        } as any);
        // an inbound channel open from another node
        jest.mocked(BackendUtils.getPendingChannels).mockResolvedValue(
            pendingChannels([
                {
                    channel: {
                        remote_node_pub: 'stranger',
                        channel_point: 'txid:0',
                        capacity: '20000'
                    }
                }
            ])
        );

        await store.getChannels();
        await settle();

        expect(store.pendingChannels.length).toBe(1);
        expect(store.haveAnnouncedChannels).toBe(true);
    });

    it('ignores unannounced and inactive channels', async () => {
        const store = makeStore();
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [
                channel(11243, 5000, false),
                { ...channel(4000, 1000, true), private: true }
            ]
        } as any);

        await store.getChannels();
        await settle();

        expect(store.haveAnnouncedChannels).toBe(false);
    });

    it('is not cleared by a closed channel', async () => {
        const store = makeStore();
        jest.mocked(BackendUtils.supportsClosedChannels).mockReturnValue(true);
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true)]
        } as any);
        jest.mocked(BackendUtils.getClosedChannels).mockResolvedValue({
            channels: [{ ...channel(0, 0, false), close_type: 'REMOTE' }]
        } as any);

        await store.getChannels();
        await settle();

        expect(store.closedChannels.length).toBe(1);
        expect(store.haveAnnouncedChannels).toBe(true);
    });

    it('follows the open channel list across refreshes', async () => {
        const store = makeStore();
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true)]
        } as any);
        await store.getChannels();
        await settle();
        expect(store.haveAnnouncedChannels).toBe(true);

        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [
                channel(11243, 5000, false),
                { ...channel(4000, 1000, true), private: true }
            ]
        } as any);
        await store.getChannels();
        await settle();
        expect(store.haveAnnouncedChannels).toBe(false);
    });

    it('is set before node info lookups finish', async () => {
        jest.useFakeTimers();
        try {
            // lnd looks up node info for each new peer, which can take up
            // to 10s before it times out
            const store = new ChannelsStore(
                { implementation: 'lnd' } as any,
                { setPendingCloseBalance: jest.fn() } as any
            );
            jest.mocked(BackendUtils.getNodeInfo).mockReturnValue(
                new Promise(() => {}) as any
            );
            jest.mocked(BackendUtils.getChannels).mockResolvedValue({
                channels: [channel(11243, 5000, true)]
            } as any);

            await store.getChannels();

            expect(BackendUtils.getNodeInfo).toHaveBeenCalled();
            expect(store.haveAnnouncedChannels).toBe(true);
        } finally {
            jest.clearAllTimers();
            jest.useRealTimers();
            jest.mocked(BackendUtils.getNodeInfo).mockImplementation(() =>
                Promise.resolve(null)
            );
        }
    });

    it('keeps its value when a refresh fails', async () => {
        const store = makeStore();
        jest.mocked(BackendUtils.getChannels).mockResolvedValue({
            channels: [channel(11243, 5000, true)]
        } as any);
        await store.getChannels();
        await settle();

        jest.mocked(BackendUtils.getChannels).mockRejectedValue(
            new Error('offline')
        );
        await store.getChannels();
        await settle();

        expect(store.error).toBe(true);
        expect(store.channels.length).toBe(0);
        expect(store.haveAnnouncedChannels).toBe(true);
    });
});

describe('ChannelsStore.getNodePolicy', () => {
    it('returns undefined for LND-shaped channel info missing CLNRest fields (issue #4591)', () => {
        const store = makeStore();
        // lnd getChanInfo response for a channel where neither side's
        // policy is in the graph yet: policies are null, and none of the
        // CLNRest fields (delay, htlc_minimum_msat, ...) exist
        store.chanInfo['123x456x0'] = new ChannelInfo({
            channel_id: '123x456x0',
            node1_pub: 'node1',
            node2_pub: 'node2',
            node1_policy: null,
            node2_policy: null
        });

        expect(store.getNodePolicy('123x456x0')).toBeUndefined();
    });

    it('returns undefined when channel info is missing entirely', () => {
        const store = makeStore();

        expect(store.getNodePolicy('unknown')).toBeUndefined();
    });

    it('builds a policy from CLNRest-shaped channel info', () => {
        const store = makeStore();
        store.chanInfo['456'] = new ChannelInfo({
            short_channel_id: '456',
            delay: 34,
            htlc_minimum_msat: 1000,
            htlc_maximum_msat: 990000000,
            base_fee_millisatoshi: 1000,
            fee_per_millionth: 10,
            last_update: 1700000000
        });

        expect(store.getNodePolicy('456')).toEqual({
            time_lock_delta: 34,
            min_htlc: '1000',
            fee_base_msat: '1000',
            fee_rate_milli_msat: '10',
            disabled: false,
            max_htlc_msat: '990000000',
            last_update: 1700000000
        });
    });

    it('leaves last_update undefined instead of NaN when absent', () => {
        const store = makeStore();
        store.chanInfo['789'] = new ChannelInfo({
            short_channel_id: '789',
            delay: 34,
            htlc_minimum_msat: 1000,
            htlc_maximum_msat: 990000000,
            base_fee_millisatoshi: 1000,
            fee_per_millionth: 10
        });

        expect(store.getNodePolicy('789')?.last_update).toBeUndefined();
    });
});

describe('ChannelsStore.connectPeer', () => {
    let store: ChannelsStore;

    beforeEach(() => {
        jest.clearAllMocks();
        store = makeStore();
    });

    it('surfaces an error for an empty host instead of hitting the backend when only connecting a peer', async () => {
        await store.connectPeer(
            {
                node_pubkey_string: 'abc',
                host: '',
                local_funding_amount: ''
            } as any,
            false,
            true
        );

        expect(BackendUtils.connectPeer).not.toHaveBeenCalled();
        // the empty-host fallthrough used to queue a channel request here,
        // sending LND an open with an empty funding amount
        expect(BackendUtils.openChannelSync).not.toHaveBeenCalled();
        expect(store.channelRequest).toBeFalsy();
        expect(store.errorPeerConnect).toBe(true);
        expect(store.errorMsgPeer).toBe('views.OpenChannel.hostRequired');
        expect(store.connectingToPeer).toBe(false);
    });

    it('surfaces an error for an empty host instead of opening a channel in the channel flow', async () => {
        await store.connectPeer({
            node_pubkey_string: 'abc',
            host: '',
            local_funding_amount: '100000',
            account: 'default'
        } as any);

        expect(BackendUtils.connectPeer).not.toHaveBeenCalled();
        expect(BackendUtils.openChannelSync).not.toHaveBeenCalled();
        expect(store.channelRequest).toBeFalsy();
        expect(store.errorPeerConnect).toBe(true);
        expect(store.errorMsgPeer).toBe('views.OpenChannel.hostRequired');
        expect(store.connectingToPeer).toBe(false);
    });

    it('leaves the peer error state untouched for an empty host when silent', async () => {
        store.errorMsgPeer = 'previous error';
        store.errorPeerConnect = true;

        await store.connectPeer(
            {
                node_pubkey_string: 'abc',
                host: '',
                local_funding_amount: '100000',
                account: 'default'
            } as any,
            false,
            false,
            true
        );

        expect(BackendUtils.connectPeer).not.toHaveBeenCalled();
        expect(BackendUtils.openChannelSync).not.toHaveBeenCalled();
        expect(store.channelRequest).toBeFalsy();
        expect(store.errorMsgPeer).toBe('previous error');
        expect(store.errorPeerConnect).toBe(true);
        expect(store.connectingToPeer).toBe(false);
    });

    it('queues the channel request for a peer that is already connected', async () => {
        jest.mocked(BackendUtils.connectPeer).mockRejectedValue(
            new Error('already connected to peer')
        );
        // keep the open pending so the queued request stays observable
        jest.mocked(BackendUtils.openChannelSync).mockReturnValue(
            new Promise(() => {})
        );
        const request = {
            node_pubkey_string: 'abc',
            host: 'peer.example.com:9735',
            local_funding_amount: '100000',
            account: 'default'
        };

        await expect(store.connectPeer(request as any)).resolves.toBe(true);

        expect(store.channelRequest).toEqual(request);
        expect(store.errorPeerConnect).toBe(false);
        expect(store.errorMsgPeer).toBeNull();
    });

    it('reports an already connected peer when only connecting a peer', async () => {
        jest.mocked(BackendUtils.connectPeer).mockRejectedValue(
            new Error('already connected to peer')
        );

        await expect(
            store.connectPeer(
                {
                    node_pubkey_string: 'abc',
                    host: 'peer.example.com:9735',
                    local_funding_amount: ''
                } as any,
                false,
                true
            )
        ).resolves.toBe(true);

        expect(store.channelRequest).toBeFalsy();
        expect(store.errorPeerConnect).toBe(true);
        expect(store.errorMsgPeer).toBe('already connected to peer');
        expect(BackendUtils.openChannelSync).not.toHaveBeenCalled();
    });

    it('does not queue a channel request when only connecting a peer with a host', async () => {
        jest.mocked(BackendUtils.connectPeer).mockResolvedValue({} as any);

        await store.connectPeer(
            {
                node_pubkey_string: 'abc',
                host: 'peer.example.com:9735',
                local_funding_amount: ''
            } as any,
            false,
            true
        );

        expect(BackendUtils.connectPeer).toHaveBeenCalledWith({
            addr: { pubkey: 'abc', host: 'peer.example.com:9735' },
            perm: false
        });
        expect(store.peerSuccess).toBe(true);
        expect(store.channelRequest).toBeFalsy();
        expect(BackendUtils.openChannelSync).not.toHaveBeenCalled();
    });

    it('surfaces an error for an additional channel without a host in the channel flow', async () => {
        await store.connectPeer({
            node_pubkey_string: 'abc',
            host: 'peer.example.com:9735',
            local_funding_amount: '100000',
            account: 'default',
            additionalChannels: [
                {
                    node_pubkey_string: 'def',
                    host: '',
                    satAmount: 50000
                }
            ]
        } as any);

        expect(BackendUtils.connectPeer).not.toHaveBeenCalled();
        expect(BackendUtils.openChannelSync).not.toHaveBeenCalled();
        expect(store.channelRequest).toBeFalsy();
        expect(store.errorPeerConnect).toBe(true);
        expect(store.errorMsgPeer).toBe('views.OpenChannel.hostRequired');
        expect(store.connectingToPeer).toBe(false);
    });

    it('ignores additional channels without a host when only connecting a peer', async () => {
        jest.mocked(BackendUtils.connectPeer).mockResolvedValue({} as any);

        await store.connectPeer(
            {
                node_pubkey_string: 'abc',
                host: 'peer.example.com:9735',
                local_funding_amount: '',
                additionalChannels: [
                    {
                        node_pubkey_string: 'def',
                        host: '',
                        satAmount: 50000
                    }
                ]
            } as any,
            false,
            true
        );

        expect(BackendUtils.connectPeer).toHaveBeenCalledWith({
            addr: { pubkey: 'abc', host: 'peer.example.com:9735' },
            perm: false
        });
        expect(store.peerSuccess).toBe(true);
        expect(store.errorPeerConnect).toBe(false);
    });
});

describe('ChannelsStore batch channel open', () => {
    let store: ChannelsStore;

    const PSBT = 'cHNidP8BAFICAAAAAQ==';

    // two channels funded by one transaction: A is opened with no_publish,
    // B last, and B's psbt_finalize is what makes LND publish the batch
    const batchRequest = () =>
        ({
            node_pubkey_string: 'abc',
            host: 'peer-a.example.com:9735',
            local_funding_amount: '500000',
            account: 'default',
            additionalChannels: [
                {
                    node_pubkey_string: 'def',
                    host: 'peer-b.example.com:9735',
                    satAmount: '300000'
                }
            ]
        } as any);

    const fundingSteps = () =>
        jest
            .mocked(BackendUtils.fundingStateStep)
            .mock.calls.map(([step]: any) => step);

    const flushPromises = async () => {
        for (let i = 0; i < 10; i++) {
            await new Promise<void>((resolve) => setImmediate(resolve));
        }
    };

    beforeEach(() => {
        jest.clearAllMocks();
        store = makeStore();

        jest.mocked(BackendUtils.connectPeer).mockResolvedValue({} as any);
        ['chan-a', 'chan-b'].forEach((pending_chan_id) =>
            jest.mocked(BackendUtils.openChannelStream).mockResolvedValueOnce({
                result: {
                    pending_chan_id,
                    psbt_fund: {
                        funding_address: `bc1q${pending_chan_id}`,
                        funding_amount: 1,
                        psbt: PSBT
                    }
                },
                chanPending: Promise.resolve({})
            } as any)
        );
        jest.mocked(BackendUtils.fundPsbt).mockResolvedValue({
            funded_psbt: PSBT
        } as any);
        jest.mocked(BackendUtils.signPsbt).mockResolvedValue({
            signed_psbt: PSBT
        } as any);
    });

    it('finalizes once LND has verified the PSBT for every channel', async () => {
        jest.mocked(BackendUtils.fundingStateStep).mockResolvedValue({} as any);

        await store.connectPeer(batchRequest());
        await flushPromises();

        expect(fundingSteps()).toEqual([
            {
                psbt_verify: {
                    funded_psbt: PSBT,
                    pending_chan_id: 'chan-a',
                    skip_finalize: true
                }
            },
            {
                psbt_verify: {
                    funded_psbt: PSBT,
                    pending_chan_id: 'chan-b'
                }
            },
            {
                psbt_finalize: {
                    signed_psbt: PSBT,
                    pending_chan_id: 'chan-b'
                }
            }
        ]);
        expect(store.channelSuccess).toBe(true);
        expect(store.errorOpenChannel).toBe(false);
    });

    it('does not finalize when LND fails to verify the PSBT for one of the channels', async () => {
        jest.mocked(BackendUtils.fundingStateStep).mockImplementation(
            (step: any) =>
                step.psbt_verify?.pending_chan_id === 'chan-a'
                    ? Promise.reject(new Error('Request timeout'))
                    : Promise.resolve({})
        );

        await store.connectPeer(batchRequest());
        await flushPromises();

        // finalizing B would have LND publish a transaction that also pays
        // A's funding output, for which no channel was negotiated
        expect(fundingSteps().filter((step: any) => !step.shim_cancel)).toEqual(
            [
                {
                    psbt_verify: {
                        funded_psbt: PSBT,
                        pending_chan_id: 'chan-a',
                        skip_finalize: true
                    }
                }
            ]
        );
        // and both pending channels are cancelled on the node
        expect(
            fundingSteps()
                .filter((step: any) => step.shim_cancel)
                .map((step: any) => step.shim_cancel.pending_chan_id)
        ).toEqual(['chan-a', 'chan-b']);
        expect(store.channelSuccess).toBe(false);
        expect(store.errorOpenChannel).toBe(true);
        expect(store.errorMsgChannel).toBe('Request timeout');
    });

    describe('dispatch order', () => {
        // A is opened first, B in between and C last; C's psbt_finalize is
        // what makes LND publish the batch
        const threeChannelRequest = () => {
            const request = batchRequest();
            request.additionalChannels.push({
                node_pubkey_string: 'ghi',
                host: 'peer-c.example.com:9735',
                satAmount: '200000'
            });
            return request;
        };

        const streamResult = (pending_chan_id: string) =>
            ({
                result: {
                    pending_chan_id,
                    psbt_fund: {
                        funding_address: `bc1q${pending_chan_id}`,
                        funding_amount: 1,
                        psbt: PSBT
                    }
                },
                chanPending: Promise.resolve({})
            } as any);

        // the request object is reused between channels, so record what
        // each openChannelStream call was sent at the time it was made
        let dispatched: Array<{ node: string; no_publish: boolean }>;

        const streamReplies = (replies: Array<() => Promise<any>>) => {
            dispatched = [];
            jest.mocked(BackendUtils.openChannelStream)
                .mockReset()
                .mockImplementation((request: any) => {
                    dispatched.push({
                        node: request.node_pubkey_string,
                        no_publish: request.funding_shim.psbt_shim.no_publish
                    });
                    return replies[dispatched.length - 1]();
                });
        };

        // the pending_chan_ids handleChannelOpen worked from, read when it
        // finalizes
        let idsAtFinalize: Array<string> | undefined;

        beforeEach(() => {
            idsAtFinalize = undefined;
            jest.mocked(BackendUtils.fundingStateStep).mockImplementation(
                (step: any) => {
                    if (step.psbt_finalize) {
                        idsAtFinalize = [...store.pending_chan_ids];
                    }
                    return Promise.resolve({});
                }
            );
        });

        it('opens the final channel only after the one before it is pending', async () => {
            let answerB: (value: any) => void = () => {};
            streamReplies([
                () => Promise.resolve(streamResult('chan-a')),
                () => new Promise((resolve) => (answerB = resolve)),
                () => Promise.resolve(streamResult('chan-c'))
            ]);

            await store.connectPeer(threeChannelRequest());
            await flushPromises();

            // B's peer has not answered yet, so C must not be opened: its
            // psbt_fund would start the funding flow without B's output
            expect(dispatched).toEqual([
                { node: 'abc', no_publish: true },
                { node: 'def', no_publish: true }
            ]);
            expect(BackendUtils.fundPsbt).not.toHaveBeenCalled();

            answerB(streamResult('chan-b'));
            await flushPromises();

            expect(dispatched).toEqual([
                { node: 'abc', no_publish: true },
                { node: 'def', no_publish: true },
                { node: 'ghi', no_publish: false }
            ]);
            expect(idsAtFinalize).toEqual(['chan-a', 'chan-b', 'chan-c']);
            expect(BackendUtils.fundPsbt).toHaveBeenCalledTimes(1);
            expect(
                Object.keys(
                    jest.mocked(BackendUtils.fundPsbt).mock.calls[0][0].raw
                        .outputs
                )
            ).toEqual(['bc1qchan-a', 'bc1qchan-b', 'bc1qchan-c']);
            expect(fundingSteps()).toEqual([
                {
                    psbt_verify: {
                        funded_psbt: PSBT,
                        pending_chan_id: 'chan-a',
                        skip_finalize: true
                    }
                },
                {
                    psbt_verify: {
                        funded_psbt: PSBT,
                        pending_chan_id: 'chan-b',
                        skip_finalize: true
                    }
                },
                {
                    psbt_verify: {
                        funded_psbt: PSBT,
                        pending_chan_id: 'chan-c'
                    }
                },
                {
                    psbt_finalize: {
                        signed_psbt: PSBT,
                        pending_chan_id: 'chan-c'
                    }
                }
            ]);
            expect(store.channelSuccess).toBe(true);
            expect(store.errorOpenChannel).toBe(false);
        });

        it('stops the batch when a channel before the final one is rejected', async () => {
            streamReplies([
                () => Promise.resolve(streamResult('chan-a')),
                () => Promise.reject(new Error('peer b rejected the channel')),
                () => Promise.resolve(streamResult('chan-c'))
            ]);

            await store.connectPeer(threeChannelRequest());
            await flushPromises();

            // opening C anyway would fund and publish a transaction without
            // B's channel, and its success would replace B's error
            expect(dispatched).toEqual([
                { node: 'abc', no_publish: true },
                { node: 'def', no_publish: true }
            ]);
            expect(BackendUtils.fundPsbt).not.toHaveBeenCalled();
            // the only funding steps cancel the shims of A and B
            expect(
                jest
                    .mocked(BackendUtils.fundingStateStep)
                    .mock.calls.map(([step]: any) => Object.keys(step))
            ).toEqual([['shim_cancel'], ['shim_cancel']]);
            expect(store.channelSuccess).toBe(false);
            expect(store.errorOpenChannel).toBe(true);
            expect(store.errorMsgChannel).toBe('peer b rejected the channel');
        });

        it('keeps opening the second of two channels after the first is pending', async () => {
            let answerA: (value: any) => void = () => {};
            streamReplies([
                () => new Promise((resolve) => (answerA = resolve)),
                () => Promise.resolve(streamResult('chan-b'))
            ]);

            await store.connectPeer(batchRequest());
            await flushPromises();

            expect(dispatched).toEqual([{ node: 'abc', no_publish: true }]);

            answerA(streamResult('chan-a'));
            await flushPromises();

            expect(dispatched).toEqual([
                { node: 'abc', no_publish: true },
                { node: 'def', no_publish: false }
            ]);
            expect(idsAtFinalize).toEqual(['chan-a', 'chan-b']);
            expect(store.channelSuccess).toBe(true);
        });
    });
});

describe('BackendUtils.call on LDK Node', () => {
    const ANDROID_ERROR =
        'org.lightningdevkit.ldknode.NodeException$ChannelClosingFailed: Failed to close channel.';

    beforeEach(() => {
        mockLdkCloseChannel.mockReset();
        settingsStore.implementation = 'ldk-node';
    });

    const closeError = async () => {
        let caught: any;
        await RealBackendUtils.closeChannel(['txid', '1']).catch(
            (error: any) => {
                caught = error;
            }
        );
        return caught;
    };

    it('keeps channelClosed on the wrapped error', async () => {
        const original = Object.assign(new Error(`Error: ${ANDROID_ERROR}`), {
            channelClosed: true
        });
        mockLdkCloseChannel.mockRejectedValue(original);

        const error = await closeError();

        expect(error).not.toBe(original);
        expect(error).toBeInstanceOf(Error);
        expect(error.channelClosed).toBe(true);
        expect(error.message).toBe(parseLdkNodeError(original));
        expect(error.message).toBe('Failed to close channel.');
    });

    it('wraps an ordinary error as before', async () => {
        const original = new Error(ANDROID_ERROR);
        original.name = 'NodeException';
        mockLdkCloseChannel.mockRejectedValue(original);

        const error = await closeError();

        expect(error).not.toBe(original);
        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('Failed to close channel.');
        expect(error.name).toBe('NodeException');
        expect(Object.keys(error)).toEqual(['name']);
    });

    it('wraps a string rejection without copying its characters', async () => {
        mockLdkCloseChannel.mockRejectedValue(ANDROID_ERROR);

        const error = await closeError();

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('Failed to close channel.');
        expect(error.name).toBe('Error');
        expect(Object.keys(error)).toEqual(['name']);
    });

    it('keeps the parsed message when the rejection has an enumerable message', async () => {
        mockLdkCloseChannel.mockRejectedValue({
            message: ANDROID_ERROR,
            channelClosed: true
        });

        const error = await closeError();

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe('Failed to close channel.');
        expect(error.channelClosed).toBe(true);
    });
});
