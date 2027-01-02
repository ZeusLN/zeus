jest.mock('react-native-blob-util', () => ({ fetch: jest.fn() }));
jest.mock('../lndmobile/LndMobileInjection', () => ({
    __esModule: true,
    default: {
        index: {
            subscribeCustomMessages: jest.fn(() => Promise.resolve()),
            decodeCustomMessage: jest.fn()
        },
        channel: { channelAcceptor: jest.fn(() => Promise.resolve()) }
    }
}));
jest.mock('../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn(), setItem: jest.fn() }
}));
jest.mock('../utils/LndMobileUtils', () => ({
    LndMobileEventEmitter: {
        addListener: jest.fn(() => ({ remove: jest.fn() }))
    }
}));
jest.mock('../utils/LspUtils', () => ({
    ...jest.requireActual('../utils/LspUtils'),
    verifyWrappedInvoice: jest.fn()
}));
jest.mock('../utils/ClientInfoUtils', () => ({ getClientInfo: jest.fn() }));
jest.mock('../utils/BackendUtils', () => ({
    sendCustomMessage: jest.fn(),
    subscribeCustomMessages: jest.fn(),
    initChanAcceptor: jest.fn(),
    supportsFlowLSP: jest.fn(() => true),
    supportsSimpleTaprootChannels: jest.fn(() => true),
    supportsLSPScustomMessage: () => true,
    supportsLSPS1rest: jest.fn(() => false),
    supportsLSPS1native: jest.fn(() => false),
    supportsLSPS7native: jest.fn(() => false),
    lsps7GetExtendableChannels: jest.fn(),
    requestLsps1Liquidity: jest.fn(),
    checkLsps1OrderStatus: jest.fn(),
    lsps7CheckOrderStatus: jest.fn()
}));
jest.mock('../utils/LocaleUtils');
jest.mock('./SettingsStore', () => ({
    __esModule: true,
    default: class {},
    getLspConfigForNetwork: () => mockLspConfig
}));
let mockLspConfig: any;
const DEFAULT_MOCK_LSP_CONFIG = {
    lsps1Pubkey: 'aa',
    flowHost: 'https://flow.test'
};
beforeEach(() => {
    mockLspConfig = { ...DEFAULT_MOCK_LSP_CONFIG };
});

import ReactNativeBlobUtil from 'react-native-blob-util';
import { observable } from 'mobx';

import LSPStore from './LSPStore';
import BackendUtils from '../utils/BackendUtils';
import * as LocaleUtils from '../utils/LocaleUtils';
import LndMobileInjection from '../lndmobile/LndMobileInjection';
import Storage from '../storage';
import { LSPService } from '../models/LSP';
import { LndMobileEventEmitter } from '../utils/LndMobileUtils';

const TIMEOUT_MS = 7000;

const makeStore = (implementation = 'lnd') =>
    new LSPStore(
        { implementation, settings: {} } as any,
        { channels: [] } as any,
        { nodeInfo: {}, getNodeInfo: jest.fn() } as any
    );

const customReply = (store: LSPStore, id: string, reply: any) =>
    store.handleCustomMessages({
        peer: Buffer.from('aa', 'hex').toString('base64'),
        data: Buffer.from(
            JSON.stringify({ jsonrpc: '2.0', id, ...reply })
        ).toString('base64')
    });

describe('LSPStore custom-message request timeouts', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('times out get_info even after a subscription already succeeded', async () => {
        // embedded-lnd is the path where customMessagesSubscriber is kept and
        // the early return skips any later subscription-level timer (#4669)
        const store = makeStore('embedded-lnd');
        await store.subscribeCustomMessages();
        jest.advanceTimersByTime(TIMEOUT_MS);
        store.error = false;
        store.error_msg = '';
        await store.subscribeCustomMessages();

        store.lsps1GetInfoCustomMessage();
        expect(store.loadingLSPS1).toBe(true);

        jest.advanceTimersByTime(TIMEOUT_MS);

        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('views.LSPS1.timeoutError');
        expect(store.loadingLSPS1).toBe(false);
    });

    it('does not report a timeout from a superseded overlapping request', async () => {
        const store = makeStore();
        store.lsps1GetInfoCustomMessage();
        jest.advanceTimersByTime(3000);
        store.lsps1GetInfoCustomMessage();

        // first request's timer would have fired here if it were still armed
        jest.advanceTimersByTime(TIMEOUT_MS - 3000);
        expect(store.error).toBe(false);
        expect(store.loadingLSPS1).toBe(true);

        // second request still times out on its own schedule
        jest.advanceTimersByTime(3000);
        expect(store.error).toBe(true);
        expect(store.loadingLSPS1).toBe(false);
    });

    it('does not time out once the response arrives', () => {
        const store = makeStore();
        const promise = store.lsps1GetInfoCustomMessage();
        const payload = { jsonrpc: '2.0', id: store.getInfoId, result: {} };
        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(JSON.stringify(payload)).toString('base64')
        });

        jest.advanceTimersByTime(TIMEOUT_MS);

        expect(store.error).toBe(false);
        expect(store.loadingLSPS1).toBe(false);
        return expect(promise).resolves.toBeUndefined();
    });

    it('background get_extendable_channels probe timeout only sets the lease error', async () => {
        const store = makeStore();
        store.loadingLSPS7 = true;

        const probe = store.getExtendableChannels();
        await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
        await probe;

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.loadingLSPS7).toBe(true);
        expect(store.getExtendableChannelsError).toBe(true);
    });

    it('probe timeout does not clear an in-flight create_order spinner', async () => {
        const store = makeStore();
        const probe = store.getExtendableChannels();
        await jest.advanceTimersByTimeAsync(3000);
        store.lsps7CreateOrderCustomMessage({});
        expect(store.loadingLSPS7).toBe(true);

        await jest.advanceTimersByTimeAsync(4000);
        await probe;

        expect(store.loadingLSPS7).toBe(true);
        expect(store.error).toBe(false);
    });

    it('resetLSPS1Data cancels pending timers so no stale timeout fires', () => {
        const store = makeStore();
        store.lsps1GetInfoCustomMessage();
        store.resetLSPS1Data();

        jest.advanceTimersByTime(TIMEOUT_MS);

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
    });

    it('resetLSPS7Data cancels a pending create_order timer', async () => {
        const store = makeStore();
        store.lsps7CreateOrderCustomMessage({});
        store.resetLSPS7Data();

        await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
    });

    it('resetLSPS1Data ignores a send failure that lands after the reset', async () => {
        let rejectSend: (e: any) => void = () => {};
        jest.mocked(BackendUtils.sendCustomMessage).mockReturnValue(
            new Promise((_, reject) => {
                rejectSend = reject;
            }) as any
        );
        const store = makeStore();
        store.lsps1GetInfoCustomMessage();
        store.resetLSPS1Data();

        rejectSend('peer not connected');
        await Promise.resolve();
        await Promise.resolve();

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
    });

    it('resetLSPS1Data drops a late get_info response', () => {
        const store = makeStore();
        store.lsps1GetInfoCustomMessage();
        const lateId = store.getInfoId;
        store.resetLSPS1Data();

        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({ jsonrpc: '2.0', id: lateId, result: { x: 1 } })
            ).toString('base64')
        });

        expect(store.getInfoData).toEqual({});
    });

    it('resetLSPS1Data drops a late get_order response', () => {
        const store = makeStore();
        store.lsps1GetOrderCustomMessage('order-x', 'aa');
        const lateId = store.getOrderId;
        store.resetLSPS1Data();

        const handled = store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: lateId,
                    result: { order_state: 'COMPLETED' }
                })
            ).toString('base64')
        });

        expect(handled).toBe(false);
        expect(store.getOrderResponse).toEqual({});
    });

    it('resetLSPS7Data drops a late get_extension_order response', () => {
        const store = makeStore();
        store.lsps7GetOrderCustomMessage('order-y', 'aa');
        const lateId = store.getExtensionOrderId;
        store.resetLSPS7Data();

        const handled = store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: lateId,
                    result: { order_state: 'COMPLETED' }
                })
            ).toString('base64')
        });

        expect(handled).toBe(false);
        expect(store.getExtensionOrderResponse).toEqual({});
    });

    it('resetLSPS1Data drops a late get_order error reply', () => {
        const store = makeStore();
        store.lsps1GetOrderCustomMessage('order-x', 'aa');
        const lateId = store.getOrderId;
        store.resetLSPS1Data();

        customReply(store, lateId, { error: { message: 'boom' } });

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
    });

    it('resetLSPS7Data drops a late get_extension_order error reply', () => {
        const store = makeStore();
        store.lsps7GetOrderCustomMessage('order-y', 'aa');
        const lateId = store.getExtensionOrderId;
        store.resetLSPS7Data();

        customReply(store, lateId, {
            error: { data: { message: 'boom' } }
        });

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
    });

    it('accepts the reply to a get_order sent after a reset, not the old one', () => {
        const store = makeStore();
        store.lsps1GetOrderCustomMessage('order-a', 'aa');
        const oldId = store.getOrderId;
        store.resetLSPS1Data();
        store.lsps1GetOrderCustomMessage('order-b', 'aa');

        expect(
            customReply(store, oldId, { result: { order_id: 'order-a' } })
        ).toBe(false);
        expect(
            customReply(store, store.getOrderId, {
                result: { order_id: 'order-b' }
            })
        ).toBe(true);
        expect(store.getOrderResponse.result.order_id).toBe('order-b');
    });

    it('resetLSPS1Data releases a pending get_order', async () => {
        const store = makeStore();
        const done = jest.fn();
        store.lsps1GetOrderCustomMessage('order-x', 'aa').then(done);
        store.resetLSPS1Data();

        await jest.advanceTimersByTimeAsync(0);

        expect(done).toHaveBeenCalled();
    });

    it('resetLSPS7Data releases a pending get_extension_order', async () => {
        const store = makeStore();
        const done = jest.fn();
        store.lsps7GetOrderCustomMessage('order-y', 'aa').then(done);
        await jest.advanceTimersByTimeAsync(0);
        store.resetLSPS7Data();

        await jest.advanceTimersByTimeAsync(0);

        expect(done).toHaveBeenCalled();
    });

    it.each([
        ['LSPS1', 'lsps1GetOrderCustomMessage', 'getOrderId'],
        ['LSPS7', 'lsps7GetOrderCustomMessage', 'getExtensionOrderId']
    ] as const)(
        "an earlier %s get_order timeout doesn't hold up the next request",
        async (_service, request, idField) => {
            const store = makeStore();
            store[request]('order-a', 'aa');
            await jest.advanceTimersByTimeAsync(3000);
            const done = jest.fn();
            store[request]('order-b', 'aa').then(done);
            await jest.advanceTimersByTimeAsync(0);

            // the first request's timer fires here
            await jest.advanceTimersByTimeAsync(TIMEOUT_MS - 3000);
            customReply(store, store[idField], {
                result: { order_id: 'order-b' }
            });
            await jest.advanceTimersByTimeAsync(0);

            expect(done).toHaveBeenCalled();
        }
    );

    it.each([
        [
            LSPService.LSPS1,
            'getOrderId',
            'createOrderResponse',
            'resetLSPS1Data'
        ],
        [
            LSPService.LSPS7,
            'getExtensionOrderId',
            'createExtensionOrderResponse',
            'resetLSPS7Data'
        ]
    ] as const)(
        "%s free-order poll doesn't finish from the previous order's reply",
        async (service, idField, createField, reset) => {
            jest.mocked(Storage.getItem).mockResolvedValue(null);
            const store = makeStore();

            store.startFreeOrderStatusPolling('order-a', service);
            await jest.advanceTimersByTimeAsync(0);
            customReply(store, store[idField], {
                result: { order_id: 'order-a', order_state: 'COMPLETED' }
            });
            await jest.advanceTimersByTimeAsync(0);
            expect(store[createField].result.order_id).toBe('order-a');

            store[reset]();
            store.startFreeOrderStatusPolling('order-b', service);
            // order-b's get_order gets no reply and times out
            await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

            expect(store[createField]).toEqual({});
            store.stopFreeOrderStatusPolling();
        }
    );

    it('LSPS1 free-order poll ignores a reply for a different order', async () => {
        jest.mocked(Storage.getItem).mockResolvedValue(null);
        const store = makeStore();

        store.startFreeOrderStatusPolling('order-b', LSPService.LSPS1);
        await jest.advanceTimersByTimeAsync(0);
        customReply(store, store.getOrderId, {
            result: { order_id: 'order-a', order_state: 'COMPLETED' }
        });
        await jest.advanceTimersByTimeAsync(0);

        expect(store.createOrderResponse).toEqual({});
        expect(Storage.getItem).not.toHaveBeenCalled();
        store.stopFreeOrderStatusPolling();
    });

    it.each([
        ['an empty id', { id: '' }],
        ['no id', {}],
        ['a null id', { id: null }]
    ])(
        'ignores a create_order response with %s before the order is created',
        (_name, idField) => {
            const store = makeStore();
            store.lsps1GetInfoCustomMessage();
            store.resetLSPS1Data();

            const handled = store.handleCustomMessages({
                peer: Buffer.from('bb', 'hex').toString('base64'),
                data: Buffer.from(
                    JSON.stringify({
                        jsonrpc: '2.0',
                        ...idField,
                        result: { order_id: 'other-order' }
                    })
                ).toString('base64')
            });

            expect(handled).toBe(false);
            expect(store.createOrderResponse).toEqual({});
        }
    );

    it('ignores a message whose payload is null', () => {
        const store = makeStore();

        expect(
            store.handleCustomMessages({
                peer: Buffer.from('bb', 'hex').toString('base64'),
                data: Buffer.from('null').toString('base64')
            })
        ).toBe(false);
    });

    it('ignores a get_info reply from a peer the request was not sent to', () => {
        const store = makeStore();
        store.lsps1GetInfoCustomMessage();

        const handled = store.handleCustomMessages({
            peer: Buffer.from('bb', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getInfoId,
                    result: { min_channel_size: 777777 }
                })
            ).toString('base64')
        });

        expect(handled).toBe(false);
        expect(store.getInfoData).toEqual({});
    });

    it('accepts a get_info reply from the peer the request was sent to', () => {
        const store = makeStore();
        store.lsps1GetInfoCustomMessage();

        const handled = store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getInfoId,
                    result: { min_channel_size: 100000 }
                })
            ).toString('base64')
        });

        expect(handled).toBe(true);
        expect(store.getInfoData?.result?.min_channel_size).toBe(100000);
    });

    it('ignores an extendable_channels reply from a peer the request was not sent to', () => {
        const store = makeStore();
        store.getExtendableChannels();

        const handled = store.handleCustomMessages({
            peer: Buffer.from('bb', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getExtendableChannelsId,
                    result: {
                        extendable_channels: [{ short_channel_id: '1x1x1' }]
                    }
                })
            ).toString('base64')
        });

        expect(handled).toBe(false);
        expect(store.getExtendableChannelsData).toEqual([]);
    });

    it('ignores a create_extension_order reply from a peer the request was not sent to', () => {
        const store = makeStore();
        store.lsps7CreateOrderCustomMessage({});

        const handled = store.handleCustomMessages({
            peer: Buffer.from('bb', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.createExtensionOrderId,
                    result: { order_id: 'other-order' }
                })
            ).toString('base64')
        });

        expect(handled).toBe(false);
        expect(store.createExtensionOrderResponse).toEqual({});
    });

    it('accepts a get_info reply when the configured pubkey is uppercase', () => {
        const store = makeStore();
        jest.spyOn(store, 'getLSPSPubkey').mockReturnValue('AA');
        store.lsps1GetInfoCustomMessage();

        const handled = store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getInfoId,
                    result: { min_channel_size: 100000 }
                })
            ).toString('base64')
        });

        expect(handled).toBe(true);
        expect(store.getInfoData?.result?.min_channel_size).toBe(100000);
    });

    it.each([
        [
            'lsps1.get_order',
            (store: LSPStore) =>
                store.lsps1GetOrderCustomMessage('order-1', 'cc'),
            (store: LSPStore) => store.getOrderId,
            (store: LSPStore) => store.getOrderResponse
        ],
        [
            'lsps7.get_order',
            (store: LSPStore) =>
                store.lsps7GetOrderCustomMessage('order-1', 'cc'),
            (store: LSPStore) => store.getExtensionOrderId,
            (store: LSPStore) => store.getExtensionOrderResponse
        ]
    ])(
        'binds %s to the peer stored with the order, not the configured LSP',
        (_method, getOrder, requestId, response) => {
            const store = makeStore();
            getOrder(store);
            const reply = (peer: string) =>
                store.handleCustomMessages({
                    peer: Buffer.from(peer, 'hex').toString('base64'),
                    data: Buffer.from(
                        JSON.stringify({
                            jsonrpc: '2.0',
                            id: requestId(store),
                            result: { order_state: 'COMPLETED' }
                        })
                    ).toString('base64')
                });

            // 'aa' is the configured LSP pubkey
            expect(reply('aa')).toBe(false);
            expect(response(store)).toEqual({});

            expect(reply('cc')).toBe(true);
            expect(response(store)?.result?.order_state).toBe('COMPLETED');
        }
    );

    it('resetLSPS1Data drops a late get_order reply', () => {
        const store = makeStore();
        store.lsps1GetOrderCustomMessage('order-1', 'aa');
        store.resetLSPS1Data();

        const handled = store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getOrderId,
                    result: { order_state: 'COMPLETED' }
                })
            ).toString('base64')
        });

        expect(handled).toBe(false);
        expect(store.getOrderResponse).toEqual({});
    });

    it('drops the peer binding of a timed-out get_order once the next poll replaces it', async () => {
        const store = makeStore();
        const peers = (store as any).customMessageRequestPeers;

        const first = store.lsps7GetOrderCustomMessage('order-1', 'aa');
        await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
        await first;
        const firstId = store.getExtensionOrderId;

        store.lsps7GetOrderCustomMessage('order-1', 'aa');

        expect(peers[firstId]).toBeUndefined();
        expect(Object.keys(peers)).toEqual([store.getExtensionOrderId]);
    });

    it('background probe send failure only sets the lease error', async () => {
        jest.mocked(BackendUtils.sendCustomMessage).mockRejectedValue(
            'peer not connected'
        );
        const store = makeStore();

        await store.getExtendableChannels();

        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.getExtendableChannelsError).toBe(true);
    });

    describe('replies that arrive after the timeout (#4946)', () => {
        const reply = (store: LSPStore, payload: any) =>
            store.handleCustomMessages({
                peer: Buffer.from('aa', 'hex').toString('base64'),
                data: Buffer.from(
                    JSON.stringify({ jsonrpc: '2.0', ...payload })
                ).toString('base64')
            });

        const createOrder = (store: LSPStore) =>
            store.lsps1CreateOrderCustomMessage({
                lspBalanceSat: 100000,
                clientBalanceSat: 0,
                requiredChannelConfirmations: '0',
                confirmsWithinBlocks: '6',
                channelExpiryBlocks: 13000
            });

        // an order with the terms createOrder asked for
        const lateOrder = {
            order_id: 'late',
            lsp_balance_sat: '100000',
            client_balance_sat: '0',
            required_channel_confirmations: 0,
            funding_confirms_within_blocks: 6,
            channel_expiry_blocks: 13000
        };

        it('a late get_info reply fills the info and clears the timeout error', () => {
            const store = makeStore();
            store.lsps1GetInfoCustomMessage();
            const id = store.getInfoId;
            jest.advanceTimersByTime(TIMEOUT_MS);
            expect(store.error_msg).toBe('views.LSPS1.timeoutError');

            expect(reply(store, { id, result: { min_channel_size: 1 } })).toBe(
                true
            );

            expect(store.getInfoData.result.min_channel_size).toBe(1);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.loadingLSPS1).toBe(false);
        });

        it('a late create_order reply fills the order and clears the timeout error', () => {
            const store = makeStore();
            createOrder(store);
            const id = store.createOrderId;
            jest.advanceTimersByTime(TIMEOUT_MS);
            expect(store.error).toBe(true);

            expect(reply(store, { id, result: lateOrder })).toBe(true);

            expect(store.createOrderResponse.result.order_id).toBe('late');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.loadingLSPS1).toBe(false);
        });

        it('a late lsps7 create_order reply fills the order and clears the timeout error', async () => {
            const store = makeStore();
            store.lsps7CreateOrderCustomMessage({});
            const id = store.createExtensionOrderId;
            await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
            expect(store.error).toBe(true);

            expect(reply(store, { id, result: { order_id: 'late7' } })).toBe(
                true
            );

            expect(store.createExtensionOrderResponse.result.order_id).toBe(
                'late7'
            );
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
        });

        describe('when the language changed since the timeout', () => {
            let localeSpy: jest.SpyInstance;

            // the timeout text was set in the old language
            const changeLanguage = () => {
                localeSpy = jest
                    .spyOn(LocaleUtils, 'localeString')
                    .mockImplementation((key: string) => `translated ${key}`);
            };

            afterEach(() => localeSpy.mockRestore());

            it('a late get_info reply still clears the timeout error', () => {
                const store = makeStore();
                store.lsps1GetInfoCustomMessage();
                const id = store.getInfoId;
                jest.advanceTimersByTime(TIMEOUT_MS);
                expect(store.error_msg).toBe('views.LSPS1.timeoutError');
                changeLanguage();

                reply(store, { id, result: { min_channel_size: 1 } });

                expect(store.error).toBe(false);
                expect(store.error_msg).toBe('');
            });

            it('a late create_order reply still clears the timeout error', () => {
                const store = makeStore();
                createOrder(store);
                const id = store.createOrderId;
                jest.advanceTimersByTime(TIMEOUT_MS);
                expect(store.error_msg).toBe('views.LSPS1.timeoutError');
                changeLanguage();

                reply(store, { id, result: lateOrder });

                expect(store.error).toBe(false);
                expect(store.error_msg).toBe('');
            });

            it('a late lsps7 create_order reply still clears the timeout error', async () => {
                const store = makeStore();
                store.lsps7CreateOrderCustomMessage({});
                const id = store.createExtensionOrderId;
                await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
                expect(store.error_msg).toBe('views.LSPS1.timeoutError');
                changeLanguage();

                reply(store, { id, result: { order_id: 'late7' } });

                expect(store.error).toBe(false);
                expect(store.error_msg).toBe('');
            });
        });

        it('a late create_order error reply replaces the timeout error', () => {
            const store = makeStore();
            createOrder(store);
            const id = store.createOrderId;
            jest.advanceTimersByTime(TIMEOUT_MS);

            reply(store, {
                id,
                error: { code: 1, data: { message: 'balance too low' } }
            });

            expect(store.createOrderResponse).toEqual({});
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('balance too low');
        });

        it('ignores a reply to a create_order that a newer request replaced', () => {
            const store = makeStore();
            createOrder(store);
            const oldId = store.createOrderId;
            jest.advanceTimersByTime(TIMEOUT_MS);
            createOrder(store);

            expect(
                reply(store, { id: oldId, result: { order_id: 'old' } })
            ).toBe(false);

            expect(store.createOrderResponse).toEqual({});
            expect(store.loadingLSPS1).toBe(true);
            expect(store.error).toBe(false);
        });

        it('a late get_info reply does not clear a later create_order error', () => {
            const store = makeStore();
            store.lsps1GetInfoCustomMessage();
            const infoId = store.getInfoId;
            jest.advanceTimersByTime(TIMEOUT_MS);
            createOrder(store);
            reply(store, {
                id: store.createOrderId,
                error: { code: 1, data: { message: 'balance too low' } }
            });

            reply(store, { id: infoId, result: { min_channel_size: 1 } });

            expect(store.getInfoData.result.min_channel_size).toBe(1);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('balance too low');
        });

        it('a late create_order reply does not clear a later get_info error', () => {
            const store = makeStore();
            createOrder(store);
            const orderId = store.createOrderId;
            jest.advanceTimersByTime(TIMEOUT_MS);
            store.lsps1GetInfoCustomMessage();
            reply(store, {
                id: store.getInfoId,
                error: { code: 1, message: 'info failed' }
            });
            const infoError = store.error_msg;
            expect(store.error).toBe(true);
            expect(infoError).not.toBe('views.LSPS1.timeoutError');

            reply(store, { id: orderId, result: lateOrder });

            expect(store.createOrderResponse.result.order_id).toBe('late');
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe(infoError);
        });

        it('a repeated get_info reply does not clear a create_order timeout', () => {
            const store = makeStore();
            store.lsps1GetInfoCustomMessage();
            const infoId = store.getInfoId;
            reply(store, { id: infoId, result: {} });
            createOrder(store);
            jest.advanceTimersByTime(TIMEOUT_MS);

            reply(store, { id: infoId, result: {} });

            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('views.LSPS1.timeoutError');
        });
    });

    describe.each([
        ['LSPS1', 'lsps1GetOrderCustomMessage', 'getOrderId', 'loadingLSPS1'],
        [
            'LSPS7',
            'lsps7GetOrderCustomMessage',
            'getExtensionOrderId',
            'loadingLSPS7'
        ]
    ] as const)('%s get_order', (_service, request, idField, loadingField) => {
        // replies only count from the peer the request went to
        const PEER = 'aa';
        const replyTo = (store: LSPStore, id: string) =>
            store.handleCustomMessages({
                peer: Buffer.from(PEER, 'hex').toString('base64'),
                data: Buffer.from(
                    JSON.stringify({
                        jsonrpc: '2.0',
                        id,
                        result: { order_id: 'order-b' }
                    })
                ).toString('base64')
            });

        it('clears the loading flag and sets an error when the LSP does not answer', async () => {
            const store = makeStore();
            store[request]('order-a', PEER);
            await jest.advanceTimersByTimeAsync(0);
            expect(store[loadingField]).toBe(true);

            await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

            expect(store[loadingField]).toBe(false);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('views.LSPS1.timeoutError');
        });

        it('clears the loading flag when the send fails', async () => {
            jest.mocked(BackendUtils.sendCustomMessage).mockRejectedValue(
                'peer not connected'
            );
            const store = makeStore();

            await store[request]('order-a', PEER);

            expect(store[loadingField]).toBe(false);
            expect(store.error).toBe(true);
        });

        it('a superseded request timing out leaves the newer one alone', async () => {
            const store = makeStore();
            store[request]('order-a', PEER);
            await jest.advanceTimersByTimeAsync(3000);
            const done = jest.fn();
            store[request]('order-b', PEER).then(done);
            await jest.advanceTimersByTimeAsync(0);

            // the first request's timer fires here
            await jest.advanceTimersByTimeAsync(TIMEOUT_MS - 3000);
            expect(store.error).toBe(false);
            expect(store[loadingField]).toBe(true);

            // the newer request's resolver is still armed, so its reply
            // settles it before its own timeout
            replyTo(store, store[idField]);
            await jest.advanceTimersByTimeAsync(0);
            expect(done).toHaveBeenCalled();
            expect(store[loadingField]).toBe(false);
        });

        it('a superseded request failing to send leaves the newer one alone', async () => {
            let rejectSend: (e: any) => void = () => {};
            jest.mocked(BackendUtils.sendCustomMessage)
                .mockReturnValueOnce(
                    new Promise((_, reject) => {
                        rejectSend = reject;
                    }) as any
                )
                .mockResolvedValue({});
            const store = makeStore();
            store[request]('order-a', PEER);
            await jest.advanceTimersByTimeAsync(0);
            store[request]('order-b', PEER);
            await jest.advanceTimersByTimeAsync(0);

            rejectSend('peer not connected');
            await jest.advanceTimersByTimeAsync(0);

            expect(store.error).toBe(false);
            expect(store[loadingField]).toBe(true);
        });

        it('ignores a send failure that arrives after the reply', async () => {
            let rejectSend: (e: any) => void = () => {};
            jest.mocked(BackendUtils.sendCustomMessage).mockReturnValueOnce(
                new Promise((_, reject) => {
                    rejectSend = reject;
                }) as any
            );
            const store = makeStore();
            const done = jest.fn();
            store[request]('order-a', PEER).then(done);
            await jest.advanceTimersByTimeAsync(0);

            replyTo(store, store[idField]);
            await jest.advanceTimersByTimeAsync(0);
            expect(done).toHaveBeenCalled();

            rejectSend('peer not connected');
            await jest.advanceTimersByTimeAsync(0);

            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store[loadingField]).toBe(false);
        });

        it('keeps the timeout error when the send fails after the timeout', async () => {
            let rejectSend: (e: any) => void = () => {};
            jest.mocked(BackendUtils.sendCustomMessage).mockReturnValueOnce(
                new Promise((_, reject) => {
                    rejectSend = reject;
                }) as any
            );
            const store = makeStore();
            store[request]('order-a', PEER);
            await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
            expect(store.error_msg).toBe('views.LSPS1.timeoutError');

            rejectSend('peer not connected');
            await jest.advanceTimersByTimeAsync(0);

            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('views.LSPS1.timeoutError');
            expect(store[loadingField]).toBe(false);
        });

        it('a new request clears the previous timeout error', async () => {
            const store = makeStore();
            store[request]('order-a', PEER);
            await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
            expect(store.error).toBe(true);

            store[request]('order-b', PEER);
            await jest.advanceTimersByTimeAsync(0);

            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
        });
    });
});

const extendableChannelsReply = (store: LSPStore, reply: any) =>
    store.handleCustomMessages({
        peer: Buffer.from('aa', 'hex').toString('base64'),
        data: Buffer.from(
            JSON.stringify({
                jsonrpc: '2.0',
                id: store.getExtendableChannelsId,
                ...reply
            })
        ).toString('base64')
    });

const deferred = <T>() => {
    let resolve!: (value: T) => void;
    let reject!: (reason: any) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

describe('LSPStore.cancelGetOrder', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.mocked(BackendUtils.supportsLSPS7native).mockReturnValue(false);
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    // stands in for the screen below with a request of its own
    const cancel = (store: LSPStore, service: LSPService) => {
        store.cancelGetOrder(service);
        store.loadingLSPS1 = true;
        store.loadingLSPS7 = true;
    };

    const expectUntouched = (store: LSPStore) => {
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.loadingLSPS1).toBe(true);
        expect(store.loadingLSPS7).toBe(true);
        expect(store.getOrderResponse).toEqual({});
        expect(store.getExtensionOrderResponse).toEqual({});
    };

    const customMessageCases: Array<
        [LSPService, 'getOrderId' | 'getExtensionOrderId']
    > = [
        [LSPService.LSPS1, 'getOrderId'],
        [LSPService.LSPS7, 'getExtensionOrderId']
    ];

    const sendCustom = (store: LSPStore, service: LSPService) =>
        service === LSPService.LSPS7
            ? store.lsps7GetOrderCustomMessage('order-1', 'aa')
            : store.lsps1GetOrderCustomMessage('order-1', 'aa');

    describe.each(customMessageCases)('%s custom message', (service, idKey) => {
        it('drops the timeout and releases the caller', async () => {
            const store = makeStore();
            const request = sendCustom(store, service);
            cancel(store, service);
            await request;

            await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

            expectUntouched(store);
        });

        it.each([
            ['error', { error: { message: 'late error' } }],
            ['success', { result: { order_id: 'order-1' } }]
        ])('drops a late %s reply', async (_label, reply) => {
            const store = makeStore();
            const request = sendCustom(store, service);
            const id = store[idKey];
            cancel(store, service);
            await request;

            expect(customReply(store, id, reply)).toBe(false);
            expectUntouched(store);
        });

        it('drops a late error reply to a request that timed out', async () => {
            const store = makeStore();
            const request = sendCustom(store, service);
            const id = store[idKey];
            await jest.advanceTimersByTimeAsync(TIMEOUT_MS);
            await request;
            cancel(store, service);
            store.error = false;
            store.error_msg = '';

            customReply(store, id, { error: { message: 'late error' } });

            expectUntouched(store);
        });

        it('drops the peer binding of a request that never got a reply', async () => {
            const store = makeStore();
            const request = sendCustom(store, service);
            const id = store[idKey];
            const peers = (store as any).customMessageRequestPeers;
            expect(peers[id]).toBeDefined();

            cancel(store, service);
            await request;
            // the next request must not leave the cancelled id behind
            const next = sendCustom(store, service);

            expect(peers[id]).toBeUndefined();
            cancel(store, service);
            await next;
        });
    });

    const promiseCases: Array<
        [string, LSPService, () => jest.Mock, (store: LSPStore) => any, any]
    > = [
        [
            'LSPS1 REST',
            LSPService.LSPS1,
            () => ReactNativeBlobUtil.fetch as jest.Mock,
            (store) => store.lsps1GetOrderREST('order-1', 'https://lsp'),
            { data: JSON.stringify({ order_id: 'order-1' }) }
        ],
        [
            'LSPS1 LDK Node',
            LSPService.LSPS1,
            () => BackendUtils.checkLsps1OrderStatus as jest.Mock,
            (store) => store.lsps1GetOrderNative('order-1'),
            { order_id: 'order-1' }
        ],
        [
            'LSPS7 LDK Node',
            LSPService.LSPS7,
            () => {
                jest.mocked(BackendUtils.supportsLSPS7native).mockReturnValue(
                    true
                );
                return BackendUtils.lsps7CheckOrderStatus as jest.Mock;
            },
            (store) => store.lsps7GetOrderCustomMessage('order-1', ''),
            { order_id: 'order-1' }
        ]
    ];

    describe.each(promiseCases)('%s', (_label, service, getMock, send, ok) => {
        const start = () => {
            let resolve: (value: any) => void = () => {};
            let reject: (error: any) => void = () => {};
            getMock().mockReturnValueOnce(
                new Promise((res, rej) => {
                    resolve = res;
                    reject = rej;
                })
            );
            const store = makeStore();
            return { store, request: send(store), resolve, reject };
        };

        it('drops a late failure', async () => {
            const { store, request, reject } = start();
            cancel(store, service);
            reject(new Error('late failure'));
            await request;

            expectUntouched(store);
        });

        it('drops a late success', async () => {
            const { store, request, resolve } = start();
            cancel(store, service);
            resolve(ok);
            await request;

            expectUntouched(store);
        });

        it('still reports a failure that was not cancelled', async () => {
            const { store, request, reject } = start();
            reject(new Error('failure'));
            await request;

            expect(store.error).toBe(true);
            expect(store.error_msg).not.toBe('');
        });

        it('still stores a reply that was not cancelled', async () => {
            const { store, request, resolve } = start();
            resolve(ok);
            await request;

            const response: any =
                service === LSPService.LSPS7
                    ? store.getExtensionOrderResponse
                    : store.getOrderResponse;
            expect((response.result || response).order_id).toBe('order-1');
        });
    });

    it('drops a late LSPS1 REST error body', async () => {
        let resolve: (value: any) => void = () => {};
        (ReactNativeBlobUtil.fetch as jest.Mock).mockReturnValueOnce(
            new Promise((res) => {
                resolve = res;
            })
        );
        const store = makeStore();
        const request = store.lsps1GetOrderREST('order-1', 'https://lsp');
        cancel(store, LSPService.LSPS1);
        resolve({ data: JSON.stringify({ error: true, message: 'late' }) });
        await request;

        expectUntouched(store);
    });

    it('leaves the other data and the other service alone', async () => {
        const store = makeStore();
        store.lsps7GetOrderCustomMessage('order-1', 'aa');
        const id = store.getExtensionOrderId;
        store.getInfoData = { result: {} };
        store.createOrderResponse = { result: { order_id: 'order-1' } };

        store.cancelGetOrder(LSPService.LSPS1);

        expect(store.getInfoData).toEqual({ result: {} });
        expect(store.createOrderResponse).toEqual({
            result: { order_id: 'order-1' }
        });
        expect(store.getExtensionOrderId).toBe(id);
        expect(customReply(store, id, { result: {} })).toBe(true);
        // let the settled request finish
        await jest.advanceTimersByTimeAsync(0);
    });
});

describe('LSPStore.getExtendableChannels over custom messages', () => {
    const channel = {
        short_channel_id: '800000x1x0',
        max_channel_extension_expiry_blocks: 0,
        expiration_block: 852560
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.mocked(console.error).mockRestore();
    });

    it('stores the channels and clears the error on a reply', async () => {
        const store = makeStore();
        store.getExtendableChannelsError = true;
        const probe = store.getExtendableChannels();

        extendableChannelsReply(store, {
            result: { extendable_channels: [channel] }
        });
        await probe;

        expect(store.getExtendableChannelsData).toEqual([channel]);
        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('sets only the lease error on a JSON-RPC error reply', async () => {
        const store = makeStore();
        const probe = store.getExtendableChannels();

        extendableChannelsReply(store, {
            error: { code: -32603, message: 'internal error' }
        });
        await probe;

        expect(store.getExtendableChannelsError).toBe(true);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.getExtendableChannelsData).toEqual([]);
    });

    it('keeps an error another LSP screen is showing', async () => {
        const store = makeStore();
        store.error = true;
        store.error_msg = 'order failed';
        const probe = store.getExtendableChannels();

        extendableChannelsReply(store, {
            result: { extendable_channels: [channel] }
        });
        await probe;

        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('order failed');
    });

    it.each([
        ['a reply', { result: { extendable_channels: [channel] } }],
        ['an error reply', { error: { code: -32603, message: 'x' } }]
    ])('leaves an LSPS7 order spinner alone on %s', async (_, reply) => {
        const store = makeStore();
        store.loadingLSPS7 = true;
        const probe = store.getExtendableChannels();

        extendableChannelsReply(store, reply);
        await probe;

        expect(store.loadingLSPS7).toBe(true);
    });

    it('does not time out once the reply arrives', async () => {
        const store = makeStore();
        const probe = store.getExtendableChannels();
        extendableChannelsReply(store, {
            result: { extendable_channels: [channel] }
        });
        await probe;

        await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('does not count a superseded probe as a timeout', async () => {
        const store = makeStore();
        const first = store.getExtendableChannels();
        await jest.advanceTimersByTimeAsync(3000);
        const second = store.getExtendableChannels();
        await first;

        // the first probe's timer would have fired here if still armed
        await jest.advanceTimersByTimeAsync(TIMEOUT_MS - 3000);
        expect(store.getExtendableChannelsError).toBe(false);

        extendableChannelsReply(store, {
            result: { extendable_channels: [channel] }
        });
        await second;
        expect(store.getExtendableChannelsError).toBe(false);
        expect(store.getExtendableChannelsData).toEqual([channel]);
    });

    it('ignores a reply to a superseded probe', async () => {
        const store = makeStore();
        store.getExtendableChannels();
        const firstId = store.getExtendableChannelsId;
        const second = store.getExtendableChannels();

        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: firstId,
                    error: { code: -32603, message: 'stale' }
                })
            ).toString('base64')
        });
        expect(store.getExtendableChannelsError).toBe(false);

        extendableChannelsReply(store, {
            result: { extendable_channels: [channel] }
        });
        await second;
        expect(store.getExtendableChannelsData).toEqual([channel]);
    });

    it('ignores a send failure from a superseded probe', async () => {
        const send = deferred<any>();
        jest.mocked(BackendUtils.sendCustomMessage)
            .mockReturnValueOnce(send.promise)
            .mockResolvedValue({});
        const store = makeStore();
        const first = store.getExtendableChannels();
        const second = store.getExtendableChannels();
        await first;

        send.reject('peer not connected');
        await jest.advanceTimersByTimeAsync(0);
        expect(store.getExtendableChannelsError).toBe(false);

        extendableChannelsReply(store, {
            result: { extendable_channels: [channel] }
        });
        await second;
        expect(store.getExtendableChannelsError).toBe(false);
    });
});

describe('LSPStore.reset and LSPS7 lease data', () => {
    const channel = {
        short_channel_id: '800000x1x0',
        max_channel_extension_expiry_blocks: 0,
        expiration_block: 852560
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.mocked(console.error).mockRestore();
    });

    it('starts with no LSPS7 spinner', () => {
        // the LSPS7 screen shows a spinner while this is true, and only an
        // order request should set it
        expect(makeStore().loadingLSPS7).toBe(false);
    });

    it('clears lease data and the fetch error', () => {
        const store = makeStore();
        store.getExtendableChannelsData = [channel];
        store.getExtendableChannelsError = true;

        store.reset();

        expect(store.getExtendableChannelsData).toEqual([]);
        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('keeps lease data when only the errors are reset', () => {
        const store = makeStore();
        store.getExtendableChannelsData = [channel];
        store.getExtendableChannelsError = true;

        store.reset(true);

        expect(store.getExtendableChannelsData).toEqual([channel]);
        expect(store.getExtendableChannelsError).toBe(true);
    });

    it('drops a probe reply and timeout that land after reset', async () => {
        const store = makeStore();
        const probe = store.getExtendableChannels();
        const staleId = store.getExtendableChannelsId;

        store.reset();
        await probe;
        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: staleId,
                    result: { extendable_channels: [channel] }
                })
            ).toString('base64')
        });
        await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

        expect(store.getExtendableChannelsData).toEqual([]);
        expect(store.getExtendableChannelsError).toBe(false);
    });
});

describe('LSPStore.getExtendableChannels on LDK Node', () => {
    const nativeChannel = {
        shortChannelId: '800000x1x0',
        maxChannelExtensionExpiryBlocks: 0,
        expirationBlock: 852560,
        originalOrder: { id: 'order-1' },
        extensionOrderIds: ['ext-1']
    };
    const normalized = {
        short_channel_id: '800000x1x0',
        max_channel_extension_expiry_blocks: 0,
        expiration_block: 852560,
        original_order: { id: 'order-1' },
        extension_order_ids: ['ext-1']
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(BackendUtils.supportsLSPS7native).mockReturnValue(true);
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.mocked(BackendUtils.supportsLSPS7native).mockReturnValue(false);
        jest.mocked(console.error).mockRestore();
    });

    it('normalizes the channels and clears the error on success', async () => {
        jest.mocked(BackendUtils.lsps7GetExtendableChannels).mockResolvedValue([
            nativeChannel
        ]);
        const store = makeStore('ldk-node');
        store.getExtendableChannelsError = true;

        await store.getExtendableChannels();

        expect(store.getExtendableChannelsData).toEqual([normalized]);
        expect(store.getExtendableChannelsError).toBe(false);
        expect(BackendUtils.sendCustomMessage).not.toHaveBeenCalled();
    });

    it('sets only the lease error when the native call rejects', async () => {
        jest.mocked(BackendUtils.lsps7GetExtendableChannels).mockRejectedValue(
            new Error('Liquidity request timed out')
        );
        const store = makeStore('ldk-node');

        await store.getExtendableChannels();

        expect(store.getExtendableChannelsError).toBe(true);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
        expect(store.getExtendableChannelsData).toEqual([]);
    });

    it('keeps an error another LSP screen is showing', async () => {
        jest.mocked(BackendUtils.lsps7GetExtendableChannels).mockResolvedValue([
            nativeChannel
        ]);
        const store = makeStore('ldk-node');
        store.error = true;
        store.error_msg = 'order failed';

        await store.getExtendableChannels();

        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('order failed');
    });

    it('leaves an LSPS7 order spinner alone on success', async () => {
        jest.mocked(BackendUtils.lsps7GetExtendableChannels).mockResolvedValue([
            nativeChannel
        ]);
        const store = makeStore('ldk-node');
        store.loadingLSPS7 = true;

        await store.getExtendableChannels();

        expect(store.loadingLSPS7).toBe(true);
    });

    it('leaves an LSPS7 order spinner alone on failure', async () => {
        jest.mocked(BackendUtils.lsps7GetExtendableChannels).mockRejectedValue(
            new Error('Liquidity request timed out')
        );
        const store = makeStore('ldk-node');
        store.loadingLSPS7 = true;

        await store.getExtendableChannels();

        expect(store.loadingLSPS7).toBe(true);
    });

    it('drops a rejection from an older call after a newer success', async () => {
        const older = deferred<any>();
        jest.mocked(BackendUtils.lsps7GetExtendableChannels)
            .mockReturnValueOnce(older.promise)
            .mockResolvedValueOnce([nativeChannel]);
        const store = makeStore('ldk-node');

        const first = store.getExtendableChannels();
        await store.getExtendableChannels();
        older.reject(new Error('Liquidity request timed out'));
        await first;

        expect(store.getExtendableChannelsError).toBe(false);
        expect(store.error).toBe(false);
        expect(store.getExtendableChannelsData).toEqual([normalized]);
    });

    it('drops a native result that lands after reset', async () => {
        const older = deferred<any>();
        jest.mocked(
            BackendUtils.lsps7GetExtendableChannels
        ).mockReturnValueOnce(older.promise);
        const store = makeStore('ldk-node');

        const call = store.getExtendableChannels();
        store.reset();
        older.reject(new Error('Liquidity request timed out'));
        await call;

        expect(store.getExtendableChannelsError).toBe(false);
        expect(store.error).toBe(false);
    });

    it('drops a success from an older call after a newer failure', async () => {
        const older = deferred<any>();
        jest.mocked(BackendUtils.lsps7GetExtendableChannels)
            .mockReturnValueOnce(older.promise)
            .mockRejectedValueOnce(new Error('Liquidity request timed out'));
        const store = makeStore('ldk-node');

        const first = store.getExtendableChannels();
        await store.getExtendableChannels();
        older.resolve([nativeChannel]);
        await first;

        expect(store.getExtendableChannelsError).toBe(true);
        expect(store.getExtendableChannelsData).toEqual([]);
    });
});

describe('LSPStore.initFlowLSP', () => {
    const makeFlowStore = (
        implementation: string,
        enableLSP = true,
        flowLspNotConfigured = false
    ) => {
        const store = new LSPStore(
            { implementation, settings: { enableLSP } } as any,
            { channels: [] } as any,
            {
                nodeInfo: {},
                getNodeInfo: jest.fn(),
                flowLspNotConfigured: jest.fn(() => ({
                    flowLspNotConfigured
                }))
            } as any
        );
        jest.spyOn(store, 'subscribeCustomMessages').mockResolvedValue(
            undefined
        );
        jest.spyOn(store, 'initChannelAcceptor').mockResolvedValue(undefined);
        return store;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(BackendUtils.supportsFlowLSP).mockReturnValue(true);
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.mocked(console.warn).mockRestore();
    });

    // getLSPInfo is not awaited; let its rejection and catch run
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    // regtest and plain signet have no Flow host unless the user set one
    it.each(['ldk-node', 'embedded-lnd', 'lnd'])(
        'does not fetch LSP info on %s when the network has no Flow host (#5681)',
        async (implementation) => {
            mockLspConfig = { lsps1Pubkey: '', flowHost: '' };
            const store = makeFlowStore(implementation);
            const getLSPInfo = jest.spyOn(store, 'getLSPInfo');

            store.initFlowLSP();
            await settle();

            expect(getLSPInfo).not.toHaveBeenCalled();
            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
            // the node-side setup does not depend on the LSP
            expect(store.initChannelAcceptor).toHaveBeenCalled();
        }
    );

    it('finishes setup when the LSP cannot be reached (#4779)', async () => {
        jest.mocked(ReactNativeBlobUtil.fetch).mockRejectedValue(
            new Error('connection refused')
        );
        const store = makeFlowStore('ldk-node');

        store.initFlowLSP();
        await settle();

        expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledTimes(1);
        expect(store.flow_error).toBe(true);
        expect(store.flow_error_msg).toBe('stores.LSPStore.connectionError');
        expect(store.subscribeCustomMessages).toHaveBeenCalled();
        expect(store.initChannelAcceptor).toHaveBeenCalled();
    });

    it('handles an error status from the LSP', async () => {
        jest.mocked(ReactNativeBlobUtil.fetch).mockResolvedValue({
            info: () => ({ status: 403 }),
            json: () => ({ message: 'unavailable in your country' }),
            text: () => ''
        } as any);
        const store = makeFlowStore('embedded-lnd');

        store.initFlowLSP();
        await settle();

        expect(store.flow_error).toBe(true);
        expect(store.showLspSettings).toBe(true);
        expect(store.initChannelAcceptor).toHaveBeenCalled();
    });

    it('does not wait for an LSP that never answers', () => {
        const store = makeFlowStore('embedded-lnd');
        jest.spyOn(store, 'getLSPInfo').mockReturnValue(new Promise(() => {}));

        expect(store.initFlowLSP()).toBeUndefined();

        expect(store.subscribeCustomMessages).toHaveBeenCalled();
        expect(store.initChannelAcceptor).toHaveBeenCalled();
    });

    it('fetches LSP info for embedded LND', async () => {
        const store = makeFlowStore('embedded-lnd');
        const getLSPInfo = jest
            .spyOn(store, 'getLSPInfo')
            .mockResolvedValue({});

        store.initFlowLSP();

        expect(getLSPInfo).toHaveBeenCalledTimes(1);
    });

    it('fetches LSP info for remote LND set up for Flow', async () => {
        const store = makeFlowStore('lnd');
        const getLSPInfo = jest
            .spyOn(store, 'getLSPInfo')
            .mockResolvedValue({});

        store.initFlowLSP();

        expect(getLSPInfo).toHaveBeenCalledTimes(1);
    });

    it('skips LSP info for remote LND not set up for Flow', async () => {
        const store = makeFlowStore('lnd', true, true);
        const getLSPInfo = jest.spyOn(store, 'getLSPInfo');

        store.initFlowLSP();

        expect(getLSPInfo).not.toHaveBeenCalled();
        expect(store.subscribeCustomMessages).toHaveBeenCalled();
        expect(store.initChannelAcceptor).toHaveBeenCalled();
    });

    it('skips LSP info for remote LND over Tor', async () => {
        const store = makeFlowStore('lnd');
        (store as any).settingsStore.enableTor = true;
        const getLSPInfo = jest.spyOn(store, 'getLSPInfo');

        store.initFlowLSP();

        expect(getLSPInfo).not.toHaveBeenCalled();
        expect(store.subscribeCustomMessages).toHaveBeenCalled();
        expect(store.initChannelAcceptor).toHaveBeenCalled();
    });

    it('logs a failed custom message subscription or channel acceptor', async () => {
        const store = makeFlowStore('embedded-lnd');
        jest.spyOn(store, 'getLSPInfo').mockResolvedValue({});
        jest.mocked(store.subscribeCustomMessages).mockRejectedValue(
            new Error('sub failed')
        );
        jest.mocked(store.initChannelAcceptor).mockRejectedValue(
            new Error('acceptor failed')
        );
        const error = jest.spyOn(console, 'error').mockImplementation(() => {});

        try {
            store.initFlowLSP();
            await settle();

            expect(error).toHaveBeenCalledWith(
                'Failed to subscribe to custom messages:',
                'sub failed'
            );
            expect(error).toHaveBeenCalledWith(
                'Failed to start channel acceptor:',
                'acceptor failed'
            );
        } finally {
            error.mockRestore();
        }
    });

    it('skips LSP info when the LSP is turned off', async () => {
        const store = makeFlowStore('ldk-node', false);
        const getLSPInfo = jest.spyOn(store, 'getLSPInfo');

        store.initFlowLSP();

        expect(getLSPInfo).not.toHaveBeenCalled();
        expect(store.initChannelAcceptor).toHaveBeenCalled();
    });

    it('does nothing on backends without Flow LSP support', async () => {
        jest.mocked(BackendUtils.supportsFlowLSP).mockReturnValue(false);
        const store = makeFlowStore('cln-rest');
        const getLSPInfo = jest.spyOn(store, 'getLSPInfo');

        store.initFlowLSP();

        expect(getLSPInfo).not.toHaveBeenCalled();
        expect(store.subscribeCustomMessages).not.toHaveBeenCalled();
        expect(store.initChannelAcceptor).not.toHaveBeenCalled();
    });
});

describe('LSPStore.getLSPInfo across reset', () => {
    const lspInfo = {
        pubkey: 'old-lsp-pubkey',
        connection_methods: [{ address: '203.0.113.1', port: 9735 }]
    };

    let resolveFetch: (response: any) => void;
    let rejectFetch: (error: any) => void;

    const makeInfoStore = () => {
        const connectPeer = jest.fn().mockResolvedValue(undefined);
        const store = new LSPStore(
            { implementation: 'embedded-lnd', settings: {} } as any,
            { channels: [], connectPeer } as any,
            { nodeInfo: {}, getNodeInfo: jest.fn() } as any
        );
        return { store, connectPeer };
    };

    const okResponse = {
        info: () => ({ status: 200 }),
        json: () => lspInfo,
        text: () => ''
    };

    const settle = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(ReactNativeBlobUtil.fetch).mockImplementation(
            () =>
                new Promise((resolve, reject) => {
                    resolveFetch = resolve;
                    rejectFetch = reject;
                }) as any
        );
    });

    it('applies a reply that arrives before reset', async () => {
        const { store, connectPeer } = makeInfoStore();

        const request = store.getLSPInfo();
        resolveFetch(okResponse);
        await expect(request).resolves.toEqual(lspInfo);
        await settle();

        expect(store.info).toEqual(lspInfo);
        expect(connectPeer).toHaveBeenCalledTimes(1);
    });

    it('drops a reply that arrives after reset', async () => {
        const { store, connectPeer } = makeInfoStore();

        const request = store.getLSPInfo();
        store.reset();
        resolveFetch(okResponse);
        await expect(request).rejects.toBeUndefined();
        await settle();

        expect(store.info).toEqual({});
        expect(connectPeer).not.toHaveBeenCalled();
    });

    it('drops a failure that arrives after reset', async () => {
        const { store } = makeInfoStore();

        const request = store.getLSPInfo();
        store.reset();
        rejectFetch(new Error('timed out'));
        await expect(request).rejects.toBeUndefined();

        expect(store.flow_error).toBe(false);
        expect(store.flow_error_msg).toBe('');
        expect(store.showLspSettings).toBe(false);
    });

    it('drops an error status that arrives after reset', async () => {
        const { store } = makeInfoStore();

        const request = store.getLSPInfo();
        store.reset();
        resolveFetch({
            info: () => ({ status: 403 }),
            json: () => ({ message: 'unavailable in your country' }),
            text: () => ''
        });
        await expect(request).rejects.toBeUndefined();

        expect(store.flow_error).toBe(false);
        expect(store.showLspSettings).toBe(false);
    });

    it('keeps a reply when only the errors were reset', async () => {
        const { store, connectPeer } = makeInfoStore();

        const request = store.getLSPInfo();
        store.reset(true);
        resolveFetch(okResponse);
        await expect(request).resolves.toEqual(lspInfo);
        await settle();

        expect(store.info).toEqual(lspInfo);
        expect(connectPeer).toHaveBeenCalledTimes(1);
    });

    it('applies a request made after reset', async () => {
        const { store, connectPeer } = makeInfoStore();

        store.reset();
        const request = store.getLSPInfo();
        resolveFetch(okResponse);
        await expect(request).resolves.toEqual(lspInfo);
        await settle();

        expect(store.info).toEqual(lspInfo);
        expect(connectPeer).toHaveBeenCalledTimes(1);
    });

    describe('overlapping requests', () => {
        let fetches: Array<{
            resolve: (value: any) => void;
            reject: (error: any) => void;
        }>;

        beforeEach(() => {
            fetches = [];
            jest.mocked(ReactNativeBlobUtil.fetch).mockImplementation(
                () =>
                    new Promise((resolve, reject) => {
                        fetches.push({ resolve, reject });
                    }) as any
            );
        });

        it('drops a failure from an older request after a newer success', async () => {
            const { store, connectPeer } = makeInfoStore();

            const older = store.getLSPInfo();
            const newer = store.getLSPInfo();
            fetches[1].resolve(okResponse);
            await expect(newer).resolves.toEqual(lspInfo);
            fetches[0].reject(new Error('timed out'));
            await expect(older).rejects.toBeUndefined();
            await settle();

            expect(store.info).toEqual(lspInfo);
            expect(store.flow_error).toBe(false);
            expect(store.flow_error_msg).toBe('');
            expect(store.showLspSettings).toBe(false);
            expect(connectPeer).toHaveBeenCalledTimes(1);
        });

        it('drops a success from an older request after a newer failure', async () => {
            const { store, connectPeer } = makeInfoStore();

            const older = store.getLSPInfo();
            const newer = store.getLSPInfo();
            fetches[1].resolve({
                info: () => ({ status: 403 }),
                json: () => ({ message: 'unavailable in your country' }),
                text: () => ''
            });
            await expect(newer).rejects.toBeUndefined();
            fetches[0].resolve(okResponse);
            await expect(older).rejects.toBeUndefined();
            await settle();

            expect(store.info).toEqual({});
            expect(store.flow_error).toBe(true);
            expect(store.showLspSettings).toBe(true);
            expect(connectPeer).not.toHaveBeenCalled();
        });
    });
});

describe('LSPStore remote LND sockets', () => {
    class FakeSocket {
        listeners: { [event: string]: Array<() => void> } = {};
        close = jest.fn(() => this.emit('close'));
        addEventListener(event: string, fn: () => void) {
            (this.listeners[event] ||= []).push(fn);
        }
        emit(event: string) {
            (this.listeners[event] || []).forEach((fn) => fn());
        }
    }

    let sockets: FakeSocket[];
    const openSocket = () => {
        const ws = new FakeSocket();
        sockets.push(ws);
        return ws;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        sockets = [];
        jest.mocked(BackendUtils.initChanAcceptor).mockImplementation(
            openSocket as any
        );
        jest.mocked(BackendUtils.subscribeCustomMessages).mockImplementation(
            openSocket as any
        );
    });

    it('keeps one channel acceptor open across fetches', async () => {
        const store = makeStore('lnd');

        await store.initChannelAcceptor();
        await store.initChannelAcceptor();

        expect(BackendUtils.initChanAcceptor).toHaveBeenCalledTimes(1);
        expect(store.channelAcceptor).toBe(sockets[0]);
    });

    it('opens a new channel acceptor after the socket closes', async () => {
        const store = makeStore('lnd');

        await store.initChannelAcceptor();
        sockets[0].emit('close');
        await store.initChannelAcceptor();

        expect(BackendUtils.initChanAcceptor).toHaveBeenCalledTimes(2);
        expect(store.channelAcceptor).toBe(sockets[1]);
    });

    it('ignores a close from a socket that was already replaced', async () => {
        const store = makeStore('lnd');

        await store.initChannelAcceptor();
        sockets[0].emit('error');
        await store.initChannelAcceptor();
        sockets[0].emit('close');

        expect(store.channelAcceptor).toBe(sockets[1]);
    });

    it('gives the acceptor the current LSP pubkey and zeroConfPeers', async () => {
        const store = makeStore('lnd');

        await store.initChannelAcceptor();
        const { getLspPubkey, getZeroConfPeers } = jest.mocked(
            BackendUtils.initChanAcceptor
        ).mock.calls[0][0];

        expect(getLspPubkey()).toBeUndefined();
        store.info = { pubkey: 'lsp' };
        store.settingsStore.settings.zeroConfPeers = ['peer'];
        expect(getLspPubkey()).toBe('lsp');
        expect(getZeroConfPeers()).toEqual(['peer']);
    });

    it('keeps one custom message subscription open across fetches', async () => {
        const store = makeStore('lnd');

        await store.subscribeCustomMessages();
        await store.subscribeCustomMessages();
        expect(BackendUtils.subscribeCustomMessages).toHaveBeenCalledTimes(1);

        sockets[0].emit('error');
        await store.subscribeCustomMessages();
        expect(BackendUtils.subscribeCustomMessages).toHaveBeenCalledTimes(2);
    });

    it.each([
        [
            'a socket error (string)',
            'backends.LND.wsReq.warning (SSL handshake failed)',
            'backends.LND.wsReq.warning (SSL handshake failed)'
        ],
        [
            'a stream error object',
            { code: 2, message: 'permission denied' },
            'permission denied'
        ]
    ])(
        'logs the reason for %s from the custom message subscription',
        async (_label, error, expected) => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => {});
            const store = makeStore('lnd');

            try {
                await store.subscribeCustomMessages();
                const onError = jest.mocked(
                    BackendUtils.subscribeCustomMessages
                ).mock.calls[0][1];
                onError(error);

                expect(consoleError).toHaveBeenCalledWith(
                    `sub custom messages error: ${expected}`
                );
            } finally {
                consoleError.mockRestore();
            }
        }
    );

    it('closes both sockets on reset and opens new ones on the next connect', async () => {
        const store = makeStore('lnd');
        await store.initChannelAcceptor();
        await store.subscribeCustomMessages();
        const [acceptor, subscriber] = sockets;

        store.reset();

        expect(acceptor.close).toHaveBeenCalledTimes(1);
        expect(subscriber.close).toHaveBeenCalledTimes(1);
        expect(store.channelAcceptor).toBeUndefined();
        expect(store.customMessagesSubscriber).toBeUndefined();

        await store.initChannelAcceptor();
        await store.subscribeCustomMessages();
        expect(store.channelAcceptor).toBe(sockets[2]);
        expect(store.customMessagesSubscriber).toBe(sockets[3]);
    });

    it('keeps the sockets open on an errors-only reset', async () => {
        const store = makeStore('lnd');
        await store.initChannelAcceptor();
        await store.subscribeCustomMessages();

        store.reset(true);

        expect(sockets[0].close).not.toHaveBeenCalled();
        expect(sockets[1].close).not.toHaveBeenCalled();
        expect(store.channelAcceptor).toBe(sockets[0]);
        expect(store.customMessagesSubscriber).toBe(sockets[1]);
    });
});

describe('LSPStore embedded LND listeners', () => {
    it('removes the custom message listener on reset', async () => {
        const store = makeStore('embedded-lnd');
        await store.subscribeCustomMessages();
        const listener = store.customMessagesSubscriber;

        store.reset();

        expect(listener.remove).toHaveBeenCalledTimes(1);
        expect(store.customMessagesSubscriber).toBeUndefined();
    });

    it('removes the channel acceptor listener when the stream fails to start', async () => {
        jest.clearAllMocks();
        const { channel } = LndMobileInjection as any;
        channel.channelAcceptor.mockRejectedValueOnce(new Error('rpc error'));
        const store = makeStore('embedded-lnd');

        await expect(store.initChannelAcceptor()).rejects.toThrow('rpc error');
        const listener = jest.mocked(LndMobileEventEmitter.addListener).mock
            .results[0].value;
        expect(listener.remove).toHaveBeenCalledTimes(1);
        expect(store.channelAcceptor).toBeNull();

        await store.initChannelAcceptor();
        expect(channel.channelAcceptor).toHaveBeenCalledTimes(2);
        expect(store.channelAcceptor).toBeTruthy();
    });

    it('removes the custom message listener when the subscription fails to start', async () => {
        const { index } = LndMobileInjection as any;
        index.subscribeCustomMessages.mockRejectedValueOnce(
            new Error('rpc error')
        );
        const store = makeStore('embedded-lnd');

        await expect(store.subscribeCustomMessages()).rejects.toThrow(
            'rpc error'
        );
        expect(store.customMessagesSubscriber).toBeNull();

        await store.subscribeCustomMessages();
        expect(store.customMessagesSubscriber).toBeTruthy();
    });

    it('logs a custom message that fails to decode and skips empty events', async () => {
        jest.clearAllMocks();
        const { index } = LndMobileInjection as any;
        index.decodeCustomMessage.mockImplementationOnce(() => {
            throw new Error('bad message');
        });
        const consoleError = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        const store = makeStore('embedded-lnd');

        try {
            await store.subscribeCustomMessages();
            const onEvent = jest.mocked(LndMobileEventEmitter.addListener).mock
                .calls[0][1];

            onEvent({});
            expect(index.decodeCustomMessage).not.toHaveBeenCalled();

            onEvent({ data: 'payload' });
            expect(index.decodeCustomMessage).toHaveBeenCalledWith('payload');
            expect(consoleError).toHaveBeenCalledWith(
                'sub custom messages error: bad message'
            );
        } finally {
            consoleError.mockRestore();
        }
    });
});

// zeroConfFee prices the invoice, bounds the wrapped invoice and is the fee
// shown to the user, so only the latest fee request may write it
describe('LSPStore.getZeroConfFee superseded requests', () => {
    let answers: {
        resolve: (response: any) => void;
        reject: (error: Error) => void;
    }[];

    const quote = (fee_amount_msat: number, id: string) => ({
        info: () => ({ status: 200 }),
        json: () => ({ fee_amount_msat, id })
    });

    beforeEach(() => {
        answers = [];
        jest.mocked(ReactNativeBlobUtil.fetch).mockImplementation(
            () =>
                new Promise((resolve, reject) => {
                    answers.push({ resolve, reject });
                }) as any
        );
    });

    it('ignores a quote that arrives after a newer request', async () => {
        const store = makeStore();
        const first = store.getZeroConfFee(100000000);
        const second = store.getZeroConfFee(100000000);
        answers[1].resolve(quote(2000000, 'second'));
        answers[0].resolve(quote(0, 'first'));

        await expect(second).resolves.toEqual({
            feeSats: 2000,
            feeId: 'second'
        });
        await expect(first).rejects.toBeUndefined();
        expect(store.zeroConfFee).toBe(2000);
        expect(store.feeId).toBe('second');
        expect(store.flow_error).toBe(false);
    });

    it('ignores a quote that arrives after resetFee', async () => {
        const store = makeStore();
        const request = store.getZeroConfFee(100000000);
        store.resetFee();
        answers[0].resolve(quote(1000000, 'first'));

        await expect(request).rejects.toBeUndefined();
        expect(store.zeroConfFee).toBeUndefined();
        expect(store.feeId).toBeUndefined();
    });

    it('still records a quote that arrives after clearFee', async () => {
        // an invoice without the LSP was created in the meantime
        const store = makeStore();
        store.zeroConfFee = 500;
        store.flow_error_msg = 'old error';
        const request = store.getZeroConfFee(100000000);
        store.clearFee();
        expect(store.zeroConfFee).toBeUndefined();
        expect(store.flow_error_msg).toBe('');
        answers[0].resolve(quote(1000000, 'first'));

        await expect(request).resolves.toEqual({
            feeSats: 1000,
            feeId: 'first'
        });
        expect(store.zeroConfFee).toBe(1000);
        expect(store.feeId).toBe('first');
    });

    it('ignores errors from requests that have been replaced', async () => {
        const store = makeStore();
        const rejected = store.getZeroConfFee(100000000);
        const failed = store.getZeroConfFee(100000000);
        const latest = store.getZeroConfFee(100000000);
        answers[2].resolve(quote(10000, 'latest'));
        answers[1].reject(new Error('timeout'));
        answers[0].resolve({
            info: () => ({ status: 500 }),
            json: () => ({ message: 'no' })
        });

        await expect(latest).resolves.toEqual({
            feeSats: 10,
            feeId: 'latest'
        });
        await expect(failed).rejects.toBeUndefined();
        await expect(rejected).rejects.toBeUndefined();
        expect(store.zeroConfFee).toBe(10);
        expect(store.flow_error).toBe(false);
        expect(store.flow_error_msg).toBe('');
    });

    it('rejects a negative quote without storing it', async () => {
        // the Swaps fee box shows any stored zeroConfFee
        const store = makeStore();
        const request = store.getZeroConfFee(100000000);
        answers[0].resolve(quote(-5000, 'negative'));

        await expect(request).rejects.toBeUndefined();
        expect(store.zeroConfFee).toBeUndefined();
        expect(store.feeId).toBeUndefined();
        expect(store.flow_error).toBe(true);
        expect(store.flow_error_msg).toBe(
            'stores.LSPStore.getInfoResponseError'
        );
    });

    it('ignores a quote or error that arrives after its invoice request was superseded', async () => {
        const store = makeStore();
        store.zeroConfFee = 500;
        let current = true;
        const answered = store.getZeroConfFee(100000000, () => current);
        current = false;
        answers[0].resolve(quote(1000000, 'late'));

        await expect(answered).rejects.toBeUndefined();
        expect(store.zeroConfFee).toBe(500);
        expect(store.feeId).toBeUndefined();

        const failed = store.getZeroConfFee(100000000, () => false);
        answers[1].reject(new Error('timeout'));
        await expect(failed).rejects.toBeUndefined();
        expect(store.flow_error).toBe(false);
    });

    it('still records the quote of the latest request', async () => {
        const store = makeStore();
        const request = store.getZeroConfFee(50000000);
        answers[0].resolve(quote(1500000, 'only'));

        await expect(request).resolves.toEqual({
            feeSats: 1500,
            feeId: 'only'
        });
        expect(store.zeroConfFee).toBe(1500);
        expect(store.feeId).toBe('only');
    });
});

describe('LSPStore.getZeroConfInvoice', () => {
    it('sends the fee_id of the quote it is given, not the shared one', async () => {
        const store = makeStore();
        store.feeId = 'later-preview';
        jest.mocked(ReactNativeBlobUtil.fetch).mockReset();
        jest.mocked(ReactNativeBlobUtil.fetch).mockResolvedValue({
            info: () => ({ status: 400 }),
            json: () => ({ message: 'rejected' })
        } as any);

        await expect(
            store.getZeroConfInvoice('lnbc-inner', {
                feeSats: 2000,
                feeId: 'accepted-quote'
            })
        ).rejects.toBeUndefined();

        const body = JSON.parse(
            jest.mocked(ReactNativeBlobUtil.fetch).mock.calls[0][3] as string
        );
        expect(body.fee_id).toBe('accepted-quote');
    });

    describe('simpleTaproot', () => {
        // sends one proposal with these settings and returns its body
        const proposalBody = async (
            settings: any,
            supportsSimpleTaproot = true
        ) => {
            const store = makeStore();
            (store as any).settingsStore.settings = settings;
            jest.mocked(BackendUtils.supportsSimpleTaprootChannels)
                .mockReset()
                .mockReturnValue(supportsSimpleTaproot);
            jest.mocked(ReactNativeBlobUtil.fetch).mockReset();
            jest.mocked(ReactNativeBlobUtil.fetch).mockResolvedValue({
                info: () => ({ status: 400 }),
                json: () => ({ message: 'rejected' })
            } as any);

            await expect(
                store.getZeroConfInvoice('lnbc-inner', {
                    feeSats: 2000,
                    feeId: 'quote'
                })
            ).rejects.toBeUndefined();

            return JSON.parse(
                jest.mocked(ReactNativeBlobUtil.fetch).mock
                    .calls[0][3] as string
            );
        };

        // proposalBody's mockReset drops the file's default; restore it
        afterEach(() => {
            jest.mocked(BackendUtils.supportsSimpleTaprootChannels)
                .mockReset()
                .mockReturnValue(true);
        });

        it('is not requested when the setting is off', async () => {
            // the default; SettingsStore.test.ts checks DEFAULT_SETTINGS
            const body = await proposalBody({ requestSimpleTaproot: false });
            expect(body.simpleTaproot).toBe(false);
        });

        it('is not requested when the setting is absent', async () => {
            // sent as false, not left out of the body for the server to
            // default
            const body = await proposalBody({});
            expect(body.simpleTaproot).toBe(false);
        });

        it('is requested when the user turns it on and the backend supports it', async () => {
            const body = await proposalBody({ requestSimpleTaproot: true });
            expect(body.simpleTaproot).toBe(true);
        });

        it('is not requested when the backend does not support it', async () => {
            const body = await proposalBody(
                { requestSimpleTaproot: true },
                false
            );
            expect(body.simpleTaproot).toBe(false);
        });
    });

    it('leaves the flow error fields alone once its invoice request was superseded', async () => {
        const store = makeStore();
        store.flow_error = true;
        store.flow_error_msg = 'error of the request on screen';
        jest.mocked(ReactNativeBlobUtil.fetch).mockReset();
        jest.mocked(ReactNativeBlobUtil.fetch).mockResolvedValue({
            info: () => ({ status: 400 }),
            json: () => ({ message: 'rejected' })
        } as any);

        await expect(
            store.getZeroConfInvoice(
                'lnbc-inner',
                { feeSats: 2000, feeId: 'old-quote' },
                () => false
            )
        ).rejects.toBeUndefined();

        expect(store.flow_error).toBe(true);
        expect(store.flow_error_msg).toBe('error of the request on screen');
    });
});

// The wallet loads channels before it subscribes to custom messages, so a
// probe sent from the channels reaction would get its reply before anything
// listens, time out and show a fetch error the LSP didn't cause.
describe('LSPStore lease fetch waits for the custom message subscription', () => {
    class FakeSocket {
        listeners: { [event: string]: Array<() => void> } = {};
        close = jest.fn(() => this.emit('close'));
        addEventListener(event: string, fn: () => void) {
            (this.listeners[event] ||= []).push(fn);
        }
        emit(event: string) {
            (this.listeners[event] || []).forEach((fn) => fn());
        }
    }
    const lspChannel = { remotePubkey: 'aa' };
    const otherChannel = { remotePubkey: 'other-pubkey' };

    let sockets: FakeSocket[];
    const makeStoreWithChannels = (implementation = 'lnd') => {
        const channelsStore = observable({ channels: [] as any[] });
        const store = new LSPStore(
            { implementation, settings: {} } as any,
            channelsStore as any,
            { nodeInfo: {}, getNodeInfo: jest.fn() } as any
        );
        return { store, channelsStore };
    };
    const probesSent = () =>
        jest
            .mocked(BackendUtils.sendCustomMessage)
            .mock.calls.map(
                ([{ data }]: any) =>
                    JSON.parse(Buffer.from(data, 'hex').toString()).method
            )
            .filter((m: string) => m === 'lsps7.get_extendable_channels')
            .length;

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        sockets = [];
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
        jest.mocked(BackendUtils.subscribeCustomMessages).mockImplementation(
            (() => {
                const ws = new FakeSocket();
                sockets.push(ws);
                return ws;
            }) as any
        );
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('sends the probe on remote LND once the socket opens', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(0);

        await store.subscribeCustomMessages();
        expect(probesSent()).toBe(0);

        sockets[0].emit('open');
        expect(probesSent()).toBe(1);
    });

    it('does not show a fetch error for a channel loaded before subscribing', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        channelsStore.channels = [lspChannel];

        await jest.advanceTimersByTimeAsync(TIMEOUT_MS);

        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('probes on channel changes while the socket is open', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        await store.subscribeCustomMessages();
        sockets[0].emit('open');
        expect(probesSent()).toBe(0);

        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(1);
    });

    it('stops probing after the socket closes', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        await store.subscribeCustomMessages();
        sockets[0].emit('open');
        sockets[0].emit('close');

        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(0);
    });

    it('stops probing after reset', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        await store.subscribeCustomMessages();
        sockets[0].emit('open');

        store.reset();
        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(0);
    });

    it('ignores an open from a socket dropped by reset', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        channelsStore.channels = [lspChannel];
        await store.subscribeCustomMessages();

        store.reset();
        sockets[0].emit('open');
        expect(probesSent()).toBe(0);
    });

    it('does not probe without a channel with the LSP', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        channelsStore.channels = [otherChannel];
        await store.subscribeCustomMessages();
        sockets[0].emit('open');

        expect(probesSent()).toBe(0);
    });

    it('sends the probe on embedded LND once the stream starts', async () => {
        const { store, channelsStore } = makeStoreWithChannels('embedded-lnd');
        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(0);

        await store.subscribeCustomMessages();
        expect(probesSent()).toBe(1);
    });

    it('does not probe on embedded LND when the stream fails to start', async () => {
        const { index } = LndMobileInjection as any;
        index.subscribeCustomMessages.mockRejectedValueOnce(
            new Error('rpc error')
        );
        const { store, channelsStore } = makeStoreWithChannels('embedded-lnd');
        channelsStore.channels = [lspChannel];

        await expect(store.subscribeCustomMessages()).rejects.toThrow(
            'rpc error'
        );
        expect(probesSent()).toBe(0);
    });

    it('resolves on LNC, which has no socket, and probes right away', async () => {
        jest.mocked(BackendUtils.subscribeCustomMessages).mockReturnValue(
            undefined as any
        );
        const { store, channelsStore } = makeStoreWithChannels(
            'lightning-node-connect'
        );
        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(0);

        await expect(store.subscribeCustomMessages()).resolves.toBeUndefined();
        expect(probesSent()).toBe(1);
    });

    it('probes on LNC channel changes after subscribing', async () => {
        jest.mocked(BackendUtils.subscribeCustomMessages).mockReturnValue(
            undefined as any
        );
        const { store, channelsStore } = makeStoreWithChannels(
            'lightning-node-connect'
        );
        await store.subscribeCustomMessages();
        expect(probesSent()).toBe(0);

        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(1);
    });

    it.each(['error', 'close'])(
        'shows the lease error when the socket fails with %s before opening',
        async (event) => {
            const { store, channelsStore } = makeStoreWithChannels();
            channelsStore.channels = [lspChannel];
            await store.subscribeCustomMessages();

            sockets[0].emit(event);

            expect(store.getExtendableChannelsError).toBe(true);
            expect(store.error).toBe(false);
            expect(probesSent()).toBe(0);
        }
    );

    it('clears the lease error once a new socket opens and the LSP answers', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        channelsStore.channels = [lspChannel];
        await store.subscribeCustomMessages();
        sockets[0].emit('error');
        expect(store.getExtendableChannelsError).toBe(true);

        await store.subscribeCustomMessages();
        sockets[1].emit('open');
        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getExtendableChannelsId,
                    result: { extendable_channels: [] }
                })
            ).toString('base64')
        });

        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('does not show the lease error for a failed socket without an LSP channel', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        channelsStore.channels = [otherChannel];
        await store.subscribeCustomMessages();

        sockets[0].emit('error');

        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('does not show the lease error when an open socket closes', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        await store.subscribeCustomMessages();
        sockets[0].emit('open');
        channelsStore.channels = [lspChannel];
        expect(probesSent()).toBe(1);

        sockets[0].emit('close');

        expect(store.getExtendableChannelsError).toBe(false);
        channelsStore.channels = [lspChannel, otherChannel];
        expect(probesSent()).toBe(1);
    });

    it('does not show the lease error when reset closes the socket', async () => {
        const { store, channelsStore } = makeStoreWithChannels();
        channelsStore.channels = [lspChannel];
        await store.subscribeCustomMessages();

        store.reset();
        sockets[0].emit('close');

        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('shows the lease error when the embedded stream fails to start', async () => {
        const { index } = LndMobileInjection as any;
        index.subscribeCustomMessages.mockRejectedValueOnce(
            new Error('rpc error')
        );
        const { store, channelsStore } = makeStoreWithChannels('embedded-lnd');
        channelsStore.channels = [lspChannel];

        await expect(store.subscribeCustomMessages()).rejects.toThrow(
            'rpc error'
        );
        expect(store.getExtendableChannelsError).toBe(true);
        expect(store.error).toBe(false);
    });

    it('does not show the lease error when reset runs while the embedded stream starts', async () => {
        const { index } = LndMobileInjection as any;
        let failStart!: (error: Error) => void;
        index.subscribeCustomMessages.mockReturnValueOnce(
            new Promise((_, reject) => {
                failStart = reject;
            })
        );
        const { store, channelsStore } = makeStoreWithChannels('embedded-lnd');
        channelsStore.channels = [lspChannel];

        const subscribing = store.subscribeCustomMessages();
        store.reset();
        failStart(new Error('rpc error'));

        await expect(subscribing).rejects.toThrow('rpc error');
        expect(store.getExtendableChannelsError).toBe(false);
    });

    it('does not probe again when LNC subscribes again', async () => {
        jest.mocked(BackendUtils.subscribeCustomMessages).mockReturnValue(
            undefined as any
        );
        const { store, channelsStore } = makeStoreWithChannels(
            'lightning-node-connect'
        );
        channelsStore.channels = [lspChannel];
        await store.subscribeCustomMessages();
        await store.subscribeCustomMessages();

        expect(probesSent()).toBe(1);
        expect(store.nodeInfoStore.getNodeInfo).toHaveBeenCalledTimes(1);
    });

    it('probes again when LNC subscribes after reset', async () => {
        jest.mocked(BackendUtils.subscribeCustomMessages).mockReturnValue(
            undefined as any
        );
        const { store, channelsStore } = makeStoreWithChannels(
            'lightning-node-connect'
        );
        channelsStore.channels = [lspChannel];
        await store.subscribeCustomMessages();
        store.reset();
        await store.subscribeCustomMessages();

        expect(probesSent()).toBe(2);
    });

    it('probes LDK Node from the channels reaction without a subscription', async () => {
        jest.mocked(BackendUtils.supportsLSPS7native).mockReturnValue(true);
        jest.mocked(BackendUtils.lsps7GetExtendableChannels).mockResolvedValue(
            []
        );
        try {
            const { channelsStore } = makeStoreWithChannels('ldk-node');
            channelsStore.channels = [lspChannel];

            expect(
                BackendUtils.lsps7GetExtendableChannels
            ).toHaveBeenCalledTimes(1);
        } finally {
            jest.mocked(BackendUtils.supportsLSPS7native).mockReturnValue(
                false
            );
        }
    });
});

describe('LSPStore get_extendable_channels response', () => {
    const extendableChannel = {
        short_channel_id: '900000x1x0',
        max_channel_extension_expiry_blocks: 52560,
        expiration_block: 901000
    };

    const answerStore = (extendable_channels: any) => {
        const store = makeStore();
        store.getExtendableChannels();
        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getExtendableChannelsId,
                    result: { extendable_channels }
                })
            ).toString('base64')
        });
        return store;
    };
    const answer = (extendable_channels: any) =>
        answerStore(extendable_channels).getExtendableChannelsData;

    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
        jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.mocked(console.error).mockRestore();
    });

    it('stores the list of extendable channels', () => {
        const lspDiscretion = { ...extendableChannel, expiration_block: 0 };
        expect(answer([extendableChannel, lspDiscretion])).toEqual([
            extendableChannel,
            lspDiscretion
        ]);
    });

    it.each([[{}], [5], ['x'], [true], [null], [undefined]])(
        'stores no channels when the first answer is %p',
        (extendable_channels) => {
            expect(answer(extendable_channels)).toEqual([]);
        }
    );

    it.each([[{}], [5], ['x'], [true], [null], [undefined]])(
        'reports a fetch error when the LSP answers with %p',
        (extendable_channels) => {
            const store = answerStore(extendable_channels);
            expect(store.getExtendableChannelsError).toBe(true);
            expect(store.error).toBe(false);
        }
    );

    it('keeps the earlier list when the LSP answers without a list', () => {
        const store = answerStore([extendableChannel]);
        store.getExtendableChannels();
        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getExtendableChannelsId,
                    result: { extendable_channels: {} }
                })
            ).toString('base64')
        });

        expect(store.getExtendableChannelsData).toEqual([extendableChannel]);
        expect(store.getExtendableChannelsError).toBe(true);
    });

    it('keeps the earlier list on a JSON-RPC error reply, like an answer without a list', () => {
        const store = answerStore([extendableChannel]);
        store.getExtendableChannels();
        store.handleCustomMessages({
            peer: Buffer.from('aa', 'hex').toString('base64'),
            data: Buffer.from(
                JSON.stringify({
                    jsonrpc: '2.0',
                    id: store.getExtendableChannelsId,
                    error: { code: -32603, message: 'internal error' }
                })
            ).toString('base64')
        });

        expect(store.getExtendableChannelsData).toEqual([extendableChannel]);
        expect(store.getExtendableChannelsError).toBe(true);
    });

    it('does not report a fetch error for a list, even with dropped entries', () => {
        expect(
            answerStore([null, extendableChannel]).getExtendableChannelsError
        ).toBe(false);
        expect(answerStore([]).getExtendableChannelsError).toBe(false);
    });

    it('keeps entries with missing or null block fields', () => {
        const noBlocks = { short_channel_id: '900000x2x0' };
        const nullBlocks = {
            short_channel_id: '900000x3x0',
            expiration_block: null,
            max_channel_extension_expiry_blocks: null
        };
        expect(answer([noBlocks, nullBlocks])).toEqual([noBlocks, nullBlocks]);
    });

    it('drops entries whose block fields are numeric strings', () => {
        expect(
            answer([
                { ...extendableChannel, expiration_block: '901000' },
                {
                    ...extendableChannel,
                    max_channel_extension_expiry_blocks: '52560'
                },
                extendableChannel
            ])
        ).toEqual([extendableChannel]);
    });

    it('drops the entries the channel views cannot draw', () => {
        expect(
            answer([
                null,
                5,
                {},
                { ...extendableChannel, short_channel_id: 5 },
                { ...extendableChannel, expiration_block: { toString: 1 } },
                {
                    ...extendableChannel,
                    max_channel_extension_expiry_blocks: [901000]
                },
                extendableChannel
            ])
        ).toEqual([extendableChannel]);
    });
});

describe('LSPStore.updateOrderInStorage', () => {
    const Storage = require('../storage').default;
    const storedOrder = {
        order: {
            result: {
                order_id: 'order-1',
                order_state: 'CREATED',
                lsp_balance_sat: '1000000'
            }
        },
        clientPubkey: '02'.repeat(33)
    };
    const flush = () => new Promise((resolve) => setImmediate(resolve));

    beforeEach(() => {
        jest.mocked(Storage.getItem).mockReset();
        jest.mocked(Storage.setItem).mockReset();
        jest.mocked(Storage.getItem).mockResolvedValue(
            JSON.stringify([JSON.stringify(storedOrder)])
        );
    });

    const storedOrders = () =>
        jest
            .mocked(Storage.setItem)
            .mock.calls.map(([, value]: any) =>
                value.map((item: string) => JSON.parse(item))
            );

    it('replaces the stored order with a well-formed reply', async () => {
        const reply = {
            jsonrpc: '2.0',
            id: 'req-1',
            result: {
                order_id: 'order-1',
                order_state: 'FAILED',
                lsp_balance_sat: '1000000'
            }
        };

        makeStore().updateOrderInStorage(reply);
        await flush();

        expect(storedOrders()).toEqual([[{ ...storedOrder, order: reply }]]);
    });

    it('stores a reply with an object field the readers do not use', async () => {
        const reply = {
            jsonrpc: '2.0',
            id: 'req-1',
            result: {
                order_id: 'order-1',
                order_state: 'COMPLETED',
                lsp_balance_sat: '1000000',
                metadata: { a: 1 }
            }
        };

        makeStore().updateOrderInStorage(reply);
        await flush();

        expect(storedOrders()).toEqual([[{ ...storedOrder, order: reply }]]);
    });

    it('keeps the stored order when the reply is malformed', async () => {
        const store = makeStore();
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        store.updateOrderInStorage({
            jsonrpc: '2.0',
            id: 'req-1',
            result: {
                order_id: 'order-1',
                order_state: 'FAILED',
                lsp_balance_sat: { toString: 0 }
            }
        });
        await flush();

        expect(Storage.setItem).not.toHaveBeenCalled();
        warn.mockRestore();
    });
});

describe('LSPStore.saveOrderToHistory', () => {
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const reply = (result: any) => ({ jsonrpc: '2.0', id: 'req-1', result });
    const storedOrders = () =>
        jest
            .mocked(Storage.setItem)
            .mock.calls.map(([, value]: any) =>
                value.map((item: string) => JSON.parse(item))
            );

    beforeEach(() => {
        jest.mocked(Storage.getItem).mockReset();
        jest.mocked(Storage.setItem).mockReset();
        jest.mocked(Storage.getItem).mockResolvedValue(null);
    });

    describe.each(['LSPS1', 'LSPS7'] as const)('%s', (service) => {
        it('stores a well-formed create_order reply', async () => {
            const order = reply({
                order_id: 'order-1',
                order_state: 'CREATED',
                lsp_balance_sat: '1000000'
            });

            await makeStore().saveOrderToHistory(order, service);
            await flush();

            expect(storedOrders()).toEqual([
                [expect.objectContaining({ order, service })]
            ]);
        });

        it('does not store a reply whose order_state is an object', async () => {
            const warn = jest
                .spyOn(console, 'warn')
                .mockImplementation(() => {});

            await makeStore().saveOrderToHistory(
                reply({
                    order_id: 'order-1',
                    order_state: { state: 'CREATED' },
                    lsp_balance_sat: '1000000'
                }),
                service
            );
            await flush();

            expect(Storage.setItem).not.toHaveBeenCalled();
            warn.mockRestore();
        });

        it('does not store a reply with an object in a field the readers use', async () => {
            const warn = jest
                .spyOn(console, 'warn')
                .mockImplementation(() => {});

            await makeStore().saveOrderToHistory(
                reply({
                    order_id: 'order-1',
                    order_state: 'CREATED',
                    lsp_balance_sat: '1000000',
                    payment: { bolt11: { order_total_sat: { n: 1 } } }
                }),
                service
            );
            await flush();

            expect(Storage.setItem).not.toHaveBeenCalled();
            warn.mockRestore();
        });
    });
});

describe('LSPStore LSPS1 create_order terms', () => {
    // LSPS1 screen state with Olympus's get_info defaults filled in
    const STATE = {
        lspBalanceSat: 1000000,
        clientBalanceSat: 0,
        requiredChannelConfirmations: '3',
        confirmsWithinBlocks: '6',
        channelExpiryBlocks: 13140,
        token: '',
        refundOnchainAddress: '',
        announceChannel: false
    };
    const ORDER = {
        order_id: 'order-1',
        order_state: 'CREATED',
        lsp_balance_sat: '1000000',
        client_balance_sat: '0',
        required_channel_confirmations: 3,
        funding_confirms_within_blocks: 6,
        channel_expiry_blocks: 13140,
        announce_channel: false,
        payment: { bolt11: { invoice: 'lnbc1', order_total_sat: '2000' } }
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
    });

    describe('REST', () => {
        const createOrder = async (order: any) => {
            const store = makeStore();
            jest.mocked(ReactNativeBlobUtil.fetch).mockReset();
            jest.mocked(ReactNativeBlobUtil.fetch).mockResolvedValue({
                data: JSON.stringify(order)
            } as any);
            await store.lsps1CreateOrderREST(STATE);
            return store;
        };

        it('keeps an order with the requested terms', async () => {
            const store = await createOrder(ORDER);
            expect(store.error).toBe(false);
            expect(store.createOrderResponse).toEqual(ORDER);
            expect(store.loadingLSPS1).toBe(false);
        });

        it('refuses an order with a smaller channel', async () => {
            const store = await createOrder({
                ...ORDER,
                lsp_balance_sat: '500000'
            });
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('stores.LSPStore.orderTermsMismatch');
            expect(store.createOrderResponse).toEqual({});
            expect(store.loadingLSPS1).toBe(false);
        });

        it('refuses an order that announces a private channel', async () => {
            const store = await createOrder({
                ...ORDER,
                announce_channel: true
            });
            expect(store.error).toBe(true);
            expect(store.createOrderResponse).toEqual({});
        });
    });

    describe('custom message', () => {
        const createOrder = async (order: any) => {
            const store = makeStore();
            const promise = store.lsps1CreateOrderCustomMessage(STATE);
            const payload = {
                jsonrpc: '2.0',
                id: store.createOrderId,
                result: order
            };
            store.handleCustomMessages({
                peer: Buffer.from('aa', 'hex').toString('base64'),
                data: Buffer.from(JSON.stringify(payload)).toString('base64')
            });
            await promise;
            return { store, payload };
        };

        it('keeps an order with the requested terms', async () => {
            const { store, payload } = await createOrder(ORDER);
            expect(store.error).toBe(false);
            expect(store.createOrderResponse).toEqual(payload);
        });

        it('refuses an order with fewer confirmations than requested', async () => {
            const { store } = await createOrder({
                ...ORDER,
                required_channel_confirmations: 0
            });
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('stores.LSPStore.orderTermsMismatch');
            expect(store.createOrderResponse).toEqual({});
            expect(store.loadingLSPS1).toBe(false);
        });

        it('refuses an order with a shorter channel lifetime', async () => {
            const { store } = await createOrder({
                ...ORDER,
                channel_expiry_blocks: 4380
            });
            expect(store.error).toBe(true);
            expect(store.createOrderResponse).toEqual({});
        });
    });

    describe('LDK Node', () => {
        // shape returned by LdkNode.requestLsps1Liquidity
        const LDK_ORDER = {
            order_id: 'order-1',
            lsp_balance_sat: 1000000,
            client_balance_sat: 0,
            funding_confirms_within_blocks: 6,
            channel_expiry_blocks: 13140,
            announce_channel: false,
            payment: {
                state: 'ExpectPayment',
                fee_total_sat: 2000,
                order_total_sat: 2000,
                bolt11_invoice: 'lnbc1'
            }
        };

        const createOrder = async (order: any) => {
            const store = makeStore('ldk-node');
            jest.mocked(BackendUtils.requestLsps1Liquidity).mockResolvedValue(
                order
            );
            await store.lsps1CreateOrderNative(STATE);
            return store;
        };

        it('keeps an order with the requested terms', async () => {
            const store = await createOrder(LDK_ORDER);
            expect(store.error).toBe(false);
            expect(store.createOrderResponse.result.order_id).toBe('order-1');
            expect(store.createOrderResponse.result.announce_channel).toBe(
                false
            );
        });

        it('refuses an order with a different client balance', async () => {
            const store = await createOrder({
                ...LDK_ORDER,
                client_balance_sat: 100000
            });
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('stores.LSPStore.orderTermsMismatch');
            expect(store.createOrderResponse).toEqual({});
            expect(store.loadingLSPS1).toBe(false);
        });

        it('does not check expiry when the screen left it unset', async () => {
            const store = makeStore('ldk-node');
            jest.mocked(BackendUtils.requestLsps1Liquidity).mockResolvedValue({
                ...LDK_ORDER,
                channel_expiry_blocks: 52560
            });
            await store.lsps1CreateOrderNative({
                ...STATE,
                channelExpiryBlocks: 'N/A'
            });
            expect(store.error).toBe(false);
        });
    });
});

describe('LSPStore LSPS error replies', () => {
    const LSPS1_STATE = {
        lspBalanceSat: 1000000,
        clientBalanceSat: 0,
        requiredChannelConfirmations: '3',
        confirmsWithinBlocks: '6',
        channelExpiryBlocks: 13140,
        announceChannel: false
    };

    const REQUESTS: Array<
        [string, (store: LSPStore) => any, (store: LSPStore) => string]
    > = [
        [
            'lsps1.get_info',
            (store) => store.lsps1GetInfoCustomMessage(),
            (store) => store.getInfoId
        ],
        [
            'lsps1.create_order',
            (store) => store.lsps1CreateOrderCustomMessage(LSPS1_STATE),
            (store) => store.createOrderId
        ],
        [
            'lsps1.get_order',
            (store) => store.lsps1GetOrderCustomMessage('order-1', 'aa'),
            (store) => store.getOrderId
        ],
        [
            'lsps7.create_order',
            (store) => store.lsps7CreateOrderCustomMessage({}),
            (store) => store.createExtensionOrderId
        ],
        [
            'lsps7.get_order',
            (store) => store.lsps7GetOrderCustomMessage('order-1', 'aa'),
            (store) => store.getExtensionOrderId
        ]
    ];

    // bLIP-51 puts the readable text in error.data.message, and JSON-RPC
    // 2.0 puts it in error.message and makes data optional
    const ERRORS: Array<[string, any, string]> = [
        [
            'only message',
            { code: 100, message: 'Option mismatch' },
            'Option mismatch'
        ],
        [
            'only data.message',
            { code: 100, data: { message: 'Channel too large' } },
            'Channel too large'
        ],
        [
            'message and data.message',
            {
                code: 100,
                message: 'Option mismatch',
                data: { message: 'Channel too large' }
            },
            'Channel too large'
        ],
        [
            // bLIP-51's get_order Not found, as Olympus sends it
            'message and an empty data',
            { code: 101, message: 'Not found', data: {} },
            'Not found'
        ],
        [
            'message and an empty data.message',
            {
                code: -32602,
                message: 'Invalid params',
                data: { property: 'order_id', message: '' }
            },
            'Invalid params'
        ],
        [
            'message and a data.message that is not a string',
            { code: 100, message: 'Option mismatch', data: { message: 42 } },
            'Option mismatch'
        ],
        [
            // errorToUserFriendly spells out an error code name
            'a data.message that is a code name',
            {
                code: -32602,
                message: 'Invalid params',
                data: {
                    property: 'order_id',
                    message: 'MissingOrderIdInGetOrderStatusRequest'
                }
            },
            'Missing order id in get order status request'
        ]
    ];

    const CASES = REQUESTS.flatMap(([method, send, requestId]) =>
        ERRORS.map(
            ([shape, error, expected]) =>
                [method, shape, send, requestId, error, expected] as const
        )
    );

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        jest.mocked(BackendUtils.sendCustomMessage).mockResolvedValue({});
        jest.mocked(BackendUtils.supportsLSPS1native).mockReturnValue(false);
        jest.mocked(BackendUtils.supportsLSPS7native).mockReturnValue(false);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it.each(CASES)(
        'shows the text of a %s error reply with %s',
        async (method, _shape, send, requestId, error, expected) => {
            const store = makeStore();
            const request = send(store);
            await jest.advanceTimersByTimeAsync(0);

            expect(customReply(store, requestId(store), { error })).toBe(true);
            await request;

            expect(store.error).toBe(true);
            expect(store.error_msg).toBe(expected);
            // loadingLSPS1 starts out true, so only the request's own flag
            // shows that its branch stopped the spinner
            expect(
                method.startsWith('lsps7')
                    ? store.loadingLSPS7
                    : store.loadingLSPS1
            ).toBe(false);
        }
    );

    // only get_info has its own text for an error reply without one
    const FALLBACKS: { [method: string]: string } = {
        'lsps1.get_info': 'stores.LSPStore.getInfoResponseError'
    };

    it.each(REQUESTS)(
        'shows the fallback for a %s error reply without text',
        async (method, send, requestId) => {
            const store = makeStore();
            const request = send(store);
            await jest.advanceTimersByTimeAsync(0);

            expect(
                customReply(store, requestId(store), { error: { code: 100 } })
            ).toBe(true);
            await request;

            expect(store.error).toBe(true);
            expect(store.error_msg).toBe(FALLBACKS[method] ?? '');
        }
    );
});

describe('LSPStore.isOlympus', () => {
    const makeStore = () =>
        new LSPStore(
            { implementation: 'lnd', settings: {} } as any,
            { channels: [] } as any,
            { nodeInfo: {} } as any
        );

    beforeEach(() => {
        jest.mocked(BackendUtils.supportsLSPS1native).mockReturnValue(false);
        jest.mocked(BackendUtils.supportsLSPS1rest).mockReturnValue(false);
    });

    it('is true when the configured peer is the network default', () => {
        mockLspConfig = { lsps1Pubkey: 'aa', defaultPubkey: 'aa' };

        expect(makeStore().isOlympus()).toBe(true);
    });

    it('is false on a network with no LSP, where nothing is configured (#5681)', () => {
        mockLspConfig = {
            lsps1Pubkey: '',
            lsps1Rest: '',
            defaultPubkey: '',
            defaultLsps1Rest: ''
        };
        const store = makeStore();

        expect(store.isOlympus()).toBe(false);
        expect(store.isOlympus('LSPS7' as any)).toBe(false);
        jest.mocked(BackendUtils.supportsLSPS1rest).mockReturnValue(true);
        expect(store.isOlympus()).toBe(false);
    });
});
