jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ LinearProgress: 'LinearProgress' }));
jest.mock('react-native-blob-util', () => ({ fetch: jest.fn() }));
jest.mock('../../stores/Stores', () => ({
    nodeInfoStore: { nodeInfo: {} },
    unitsStore: { resetUnits: jest.fn() }
}));
jest.mock('../../utils/handleAnything', () => jest.fn());
jest.mock('../../utils/BackendUtils', () => ({
    supportsOnchainReceiving: () => true,
    getMyNodeInfo: jest.fn()
}));
jest.mock('../../utils/UrlUtils', () => ({}));
// the real SwapUtils below touches the filesystem and save dialog for the
// rescue key export; neither is exercised here
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: jest.fn()
}));
// keep the real helpers, so exports added later (e.g. nativeSwapEndpoint
// from #4944) don't turn into undefined functions here
jest.mock('../../utils/SwapUtils', () => ({
    ...jest.requireActual('../../utils/SwapUtils'),
    swapWebSocketUrl: () => 'wss://swap.test'
}));
jest.mock('../../utils/UnitsUtils', () => ({
    numberWithCommas: (s: string) => s
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../utils/SleepUtils', () => ({
    sleep: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../../lndmobile/LndMobileInjection', () => ({
    swaps: {
        createClaimTransaction: jest.fn(),
        buildReverseClaimTransaction: jest.fn()
    }
}));
jest.mock('../../models/ClaimTransaction', () => ({
    ReverseClaimTransaction: {
        build: jest.fn(() => ({ preimageHex: 'test' }))
    },
    SubmarineClaimTransaction: { build: jest.fn() }
}));
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/KeyValue', () => 'KeyValue');
jest.mock('../../components/Amount', () => 'Amount');
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => (
            <Text testID="error">{message}</Text>
        ),
        WarningMessage: ({ message }: any) => (
            <Text testID="notice">{message}</Text>
        )
    };
});
jest.mock('../../components/Text', () => 'Text');
jest.mock('../../assets/images/SVG/Caret Down.svg', () => 'CaretDown');
jest.mock('../../assets/images/SVG/Caret Right.svg', () => 'CaretRight');
jest.mock('../../assets/images/SVG/QR.svg', () => 'QR');

import * as React from 'react';
import { Alert } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { crypto } from 'bitcoinjs-lib';
import SwapDetails from './SwapDetails';
import lndMobile from '../../lndmobile/LndMobileInjection';
import Bolt11Utils from '../../utils/Bolt11Utils';
import handleAnything from '../../utils/handleAnything';
import {
    ReverseClaimTransaction,
    SubmarineClaimTransaction
} from '../../models/ClaimTransaction';
import { SwapType } from '../../models/Swap';
import { nodeInfoStore } from '../../stores/Stores';
import BackendUtils from '../../utils/BackendUtils';

// builds and signs the claim; the app broadcasts it through the store
const nativeClaim = lndMobile.swaps.buildReverseClaimTransaction as jest.Mock;

const originalWebSocket = global.WebSocket;
let socket: any;
let unexpectedErrors: any[][];

beforeEach(() => {
    jest.useFakeTimers();
    nativeClaim.mockReset();
    nativeClaim.mockResolvedValue('claimhex');
    (ReverseClaimTransaction.build as jest.Mock).mockClear();
    (SubmarineClaimTransaction.build as jest.Mock).mockClear();
    socket = { close: jest.fn(), send: jest.fn() };
    global.WebSocket = jest.fn(() => socket) as any;
    jest.spyOn(console, 'log').mockImplementation(() => {});
    // the view logs rejected lockups; anything else, act warnings
    // included, fails the test
    unexpectedErrors = [];
    jest.spyOn(console, 'error').mockImplementation((...args) => {
        if (args[0] !== 'Reverse swap lockup verification failed:') {
            unexpectedErrors.push(args);
        }
    });
});

afterEach(() => {
    expect(unexpectedErrors).toEqual([]);
    global.WebSocket = originalWebSocket;
    jest.useRealTimers();
    jest.restoreAllMocks();
});

// Opens the details of a reverse swap waiting for its lockup. Mounting
// subscribes to the host's updates over the mocked WebSocket.
const renderView = async (
    swapData: any = {},
    params: any = {},
    props: any = {}
) => {
    const store = {
        claimMinerFee: 100,
        getSwapFees: jest.fn(),
        getReverseSwapReceiveAmount: jest.fn(() => 0),
        updateSwapStatus: jest.fn().mockResolvedValue(undefined),
        verifyReverseLockup: jest.fn().mockResolvedValue({ status: 'ok' }),
        resolveClaimAddress: jest.fn(
            async ({ destinationAddress }: any) =>
                destinationAddress || 'bc1qwallet'
        ),
        formatStatus: (status: string) => status,
        statusColor: () => '#000',
        saveClaimTransaction: jest.fn().mockResolvedValue(true),
        saveClaimTxid: jest.fn().mockResolvedValue(true),
        broadcastSwapTransaction: jest.fn().mockResolvedValue('claim-txid'),
        getReverseLockupTransactionHex: jest
            .fn()
            .mockResolvedValue({ status: 'none' }),
        checkStoredClaim: jest.fn().mockResolvedValue({ status: 'ok' })
    };
    const view = await render(
        <SwapDetails
            {...({
                navigation: { navigate: jest.fn() },
                // a stored host keeps its /v2 suffix, as in the app
                route: {
                    params: {
                        swapData: {
                            id: 'swap',
                            type: SwapType.Reverse,
                            destinationAddress: 'destination',
                            ...swapData
                        },
                        endpoint: 'https://provider.test/v2',
                        ...params
                    }
                },
                NodeInfoStore: { nodeInfo: { isTestNet: false } },
                SwapStore: store,
                InvoicesStore: {},
                ...props
            } as any)}
        />
    );
    return { store, unmount: view.unmount };
};

const sendUpdate = (args: any) =>
    act(() =>
        socket.onmessage({
            data: JSON.stringify({ event: 'update', args: [args] })
        })
    );

const sendConfirmedLockup = () =>
    sendUpdate({
        status: 'transaction.confirmed',
        transaction: { hex: 'txhex' }
    });

const sendStatus = (status: string) => sendUpdate({ status });

const FOUND = { status: 'found', hex: 'lockuphex' };

const advance = (ms: number) =>
    act(async () => {
        await jest.advanceTimersByTimeAsync(ms);
    });

const errorShown = () => screen.queryByTestId('error')?.props.children;
const noticeShown = () => screen.queryByTestId('notice')?.props.children;
// the value of the status row, the swap's last known status
const statusShown = () =>
    screen.container.queryAll(
        (node) =>
            node.type === 'KeyValue' && node.props.keyValue === 'general.status'
    )[0]?.props.value;

const claimedTo = () =>
    (ReverseClaimTransaction.build as jest.Mock).mock.calls[0][0].swap
        .destinationAddress;

describe('SwapDetails reverse claim', () => {
    it('subscribes to the swap on mount', async () => {
        await renderView();
        expect(global.WebSocket).toHaveBeenCalledWith('wss://swap.test');
        socket.onopen();
        expect(JSON.parse(socket.send.mock.calls[0][0])).toEqual({
            op: 'subscribe',
            channel: 'swap.update',
            args: ['swap']
        });
    });

    it.each([
        ['invalid', 'views.SwapDetails.lockupVerificationFailed', undefined],
        [
            'unconfirmed',
            undefined,
            'views.SwapDetails.waitingForLockupConfirmation'
        ],
        [
            'unavailable',
            undefined,
            'views.SwapDetails.lockupVerificationUnavailable'
        ]
    ])(
        'does not hand the preimage to native code when verification is %s',
        async (status, error, notice) => {
            const { store } = await renderView();
            store.verifyReverseLockup.mockResolvedValue({ status });

            await sendConfirmedLockup();

            expect(nativeClaim).not.toHaveBeenCalled();
            expect(errorShown()).toBe(error);
            expect(noticeShown()).toBe(notice);
        }
    );

    it('checks after a delayed address lookup, immediately before the native claim', async () => {
        let resolveAddress!: (address: string) => void;
        const address = new Promise<string>((resolve) => {
            resolveAddress = resolve;
        });
        const { store } = await renderView({ imported: true });
        store.resolveClaimAddress.mockReturnValue(address);

        // the update handler waits on the address lookup, so it is not
        // awaited until the lookup is released
        let update!: Promise<void>;
        await act(async () => {
            update = socket.onmessage({
                data: JSON.stringify({
                    event: 'update',
                    args: [
                        {
                            status: 'transaction.confirmed',
                            transaction: { hex: 'txhex' }
                        }
                    ]
                })
            });
        });
        expect(store.resolveClaimAddress).toHaveBeenCalled();
        expect(store.verifyReverseLockup).not.toHaveBeenCalled();

        store.verifyReverseLockup.mockResolvedValue({
            status: 'invalid',
            reason: 'refund-deadline'
        });
        await act(async () => {
            resolveAddress('bc1qwallet');
            await update;
        });

        expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
        expect(nativeClaim).not.toHaveBeenCalled();
        expect(errorShown()).toBe('views.SwapDetails.lockupVerificationFailed');
    });

    it('rechecks after a failed native attempt and stops if the output has been spent', async () => {
        const { store } = await renderView();
        store.verifyReverseLockup
            .mockResolvedValueOnce({ status: 'ok' })
            .mockResolvedValue({ status: 'invalid', reason: 'lockup-spent' });
        nativeClaim.mockRejectedValue(new Error('broadcast response lost'));

        await sendConfirmedLockup();

        expect(store.verifyReverseLockup).toHaveBeenCalledTimes(2);
        expect(nativeClaim).toHaveBeenCalledTimes(1);
        expect(errorShown()).toBe('views.SwapDetails.lockupVerificationFailed');
    });

    it.each([undefined, true])(
        'claims a rescued swap to a wallet address despite stored marker %s',
        async (claimAddressFromWallet) => {
            const { store } = await renderView({
                imported: true,
                claimAddressFromWallet,
                destinationAddress: 'bc1qhost'
            });
            nativeClaim.mockResolvedValue(undefined);

            await sendConfirmedLockup();

            expect(claimedTo()).toBe('bc1qwallet');
            expect(store.resolveClaimAddress).toHaveBeenCalledWith(
                expect.objectContaining({ destinationAddress: undefined })
            );
            expect(nativeClaim).toHaveBeenCalledTimes(1);
        }
    );

    it('keeps one wallet address for a rescued swap across lockup rechecks', async () => {
        const { store } = await renderView({ imported: true });
        let next = 0;
        store.resolveClaimAddress.mockImplementation(
            async () => `bc1qwallet${next++}`
        );
        store.verifyReverseLockup
            .mockResolvedValueOnce({ status: 'unconfirmed' })
            .mockResolvedValueOnce({ status: 'unconfirmed' })
            .mockResolvedValueOnce({ status: 'unconfirmed' })
            .mockResolvedValue({ status: 'ok' });
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();
        await advance(3 * 60000);

        expect(store.verifyReverseLockup).toHaveBeenCalledTimes(4);
        expect(store.resolveClaimAddress).toHaveBeenCalledTimes(1);
        expect(claimedTo()).toBe('bc1qwallet0');
    });

    it('builds the claim without the host endpoint', async () => {
        await renderView();
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();

        // with the host's endpoint the native claim would post the
        // preimage there before broadcasting
        expect(
            (ReverseClaimTransaction.build as jest.Mock).mock.calls[0][0]
        ).not.toHaveProperty('endpoint');
        expect(nativeClaim).toHaveBeenCalledTimes(1);
    });

    it('claims a swap created on this device to the address picked for it', async () => {
        await renderView({ destinationAddress: 'bc1qpicked' });
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();

        expect(claimedTo()).toBe('bc1qpicked');
    });
});

describe('SwapDetails submarine claim', () => {
    it('builds the cooperative claim for the host without its /v2 suffix', async () => {
        const preimage = '11'.repeat(32);
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
            json: () => ({
                preimage,
                transactionHash: 'hash',
                pubNonce: 'nonce'
            })
        });
        jest.spyOn(Bolt11Utils, 'decode').mockReturnValue({
            payment_hash: crypto
                .sha256(Buffer.from(preimage, 'hex'))
                .toString('hex')
        } as any);
        await renderView({ type: SwapType.Submarine });

        await sendStatus('transaction.claim.pending');

        // the host's own claim details still come from the full API path
        expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledWith(
            'GET',
            'https://provider.test/v2/swap/submarine/swap/claim',
            expect.anything()
        );
        expect(SubmarineClaimTransaction.build).toHaveBeenCalledWith(
            expect.objectContaining({ endpoint: 'https://provider.test' })
        );
    });
});

describe('SwapDetails reverse claim fee', () => {
    const claimedFee = () =>
        (ReverseClaimTransaction.build as jest.Mock).mock.calls[0][0].minerFee;

    const claim = async (swapData: any, params: any = {}) => {
        const view = await renderView(swapData, params);
        nativeClaim.mockResolvedValue(undefined);
        await sendConfirmedLockup();
        return view;
    };

    it('raises a 1 sat claim fee to the rate on the largest claim', async () => {
        // a swap stored before the fee was decided at creation
        await claim({ claimMinerFee: 1 }, { fee: '25' });

        expect(claimedFee()).toBe(25 * 152);
        expect(nativeClaim).toHaveBeenCalledTimes(1);
    });

    it('pays the fee decided at creation', async () => {
        await claim({ claimMinerFee: 4000, claimFeeRate: 25 }, { fee: '25' });

        expect(claimedFee()).toBe(4000);
    });

    it('uses the rate stored with a swap reopened from the list', async () => {
        // reopened from the list or Activity: no rate in the route
        await claim({ claimMinerFee: 1, claimFeeRate: 25 });

        expect(claimedFee()).toBe(25 * 152);
    });

    it('claims a swap with no stored fee at the rate, not the current quote', async () => {
        const { store } = await renderView({}, { fee: '10' });
        store.claimMinerFee = 99999;
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();

        expect(claimedFee()).toBe(10 * 152);
        expect(store.getSwapFees).not.toHaveBeenCalled();
    });

    it('uses the current mempool rate for a swap with no stored rate', async () => {
        const FeeStore = {
            getOnchainFeesviaMempool: jest
                .fn()
                .mockResolvedValue({ fastestFee: 30 })
        };
        await renderView({ claimMinerFee: 1 }, {}, { FeeStore });
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();

        expect(claimedFee()).toBe(30 * 152);
    });

    it('does not look up a rate for a swap that has one stored', async () => {
        const FeeStore = { getOnchainFeesviaMempool: jest.fn() };
        await renderView(
            { claimMinerFee: 3800, claimFeeRate: 25 },
            {},
            { FeeStore }
        );
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();

        expect(claimedFee()).toBe(3800);
        expect(FeeStore.getOnchainFeesviaMempool).not.toHaveBeenCalled();
    });

    it('falls back to 2 sat/vB when no rate is stored or available', async () => {
        const FeeStore = {
            getOnchainFeesviaMempool: jest
                .fn()
                .mockRejectedValue(new Error('offline'))
        };
        await renderView({ claimMinerFee: 1 }, {}, { FeeStore });
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();

        expect(claimedFee()).toBe(2 * 152);
    });

    it('looks the rate up again at claim time when the lookup on open failed', async () => {
        const FeeStore = {
            getOnchainFeesviaMempool: jest
                .fn()
                .mockRejectedValueOnce(new Error('offline'))
                .mockResolvedValue({ fastestFee: 30 })
        };
        const { store } = await renderView(
            { claimMinerFee: 1, onchainAmount: 99100 },
            {},
            { FeeStore }
        );
        expect(store.getReverseSwapReceiveAmount).toHaveBeenLastCalledWith(
            99100,
            2 * 152
        );

        nativeClaim.mockResolvedValue(undefined);
        await sendConfirmedLockup();

        expect(FeeStore.getOnchainFeesviaMempool).toHaveBeenCalledTimes(2);
        expect(claimedFee()).toBe(30 * 152);
        // the amount shown follows the rate the claim paid
        expect(store.getReverseSwapReceiveAmount).toHaveBeenLastCalledWith(
            99100,
            30 * 152
        );
    });

    it('ignores the fee and rate stored on a rescued swap', async () => {
        // a legacy rescue copied these from the host
        const FeeStore = {
            getOnchainFeesviaMempool: jest
                .fn()
                .mockResolvedValue({ fastestFee: 30 })
        };
        await renderView(
            { imported: true, claimMinerFee: 300000, claimFeeRate: 2000 },
            {},
            { FeeStore }
        );
        nativeClaim.mockResolvedValue(undefined);

        await sendConfirmedLockup();

        expect(FeeStore.getOnchainFeesviaMempool).toHaveBeenCalled();
        expect(claimedFee()).toBe(30 * 152);
        expect(nativeClaim).toHaveBeenCalledTimes(1);
    });

    it.each([
        [false, true],
        [true, false]
    ])(
        'with imported %s, shows the on-chain amount row: %s',
        async (imported, shown) => {
            await renderView({ imported, onchainAmount: 99100 });

            const rows = screen.root!.queryAll(
                (node: any) =>
                    node.props.keyValue === 'views.SwapDetails.onchainAmount'
            );
            expect(rows.length > 0).toBe(shown);
        }
    );

    it('does not claim with a stored fee above the maximum', async () => {
        await claim({ claimMinerFee: 2000 * 152 + 1, claimFeeRate: 25 });

        expect(nativeClaim).not.toHaveBeenCalled();
        expect(errorShown()).toBe('views.SwapDetails.claimFailed');
    });

    it('shows and claims the fee at the current mempool rate, looked up once', async () => {
        const FeeStore = {
            getOnchainFeesviaMempool: jest
                .fn()
                .mockResolvedValue({ fastestFee: 30 })
        };
        const { store } = await renderView(
            { claimMinerFee: 1, onchainAmount: 99100 },
            {},
            { FeeStore }
        );

        // the amount shown already uses the rate the claim will pay
        expect(store.getReverseSwapReceiveAmount).toHaveBeenLastCalledWith(
            99100,
            30 * 152
        );

        nativeClaim.mockResolvedValue(undefined);
        await sendConfirmedLockup();

        expect(claimedFee()).toBe(30 * 152);
        expect(FeeStore.getOnchainFeesviaMempool).toHaveBeenCalledTimes(1);
    });

    it.each([
        ['fails', jest.fn().mockRejectedValue(new Error('offline'))],
        [
            'returns no usable rate',
            jest.fn().mockResolvedValue({ fastestFee: 0 })
        ]
    ])(
        'shows and claims the 2 sat/vB floor when the rate lookup %s',
        async (_, getOnchainFeesviaMempool) => {
            const { store } = await renderView(
                { claimMinerFee: 1, onchainAmount: 99100 },
                {},
                { FeeStore: { getOnchainFeesviaMempool } }
            );

            expect(store.getReverseSwapReceiveAmount).toHaveBeenLastCalledWith(
                99100,
                2 * 152
            );

            nativeClaim.mockResolvedValue(undefined);
            await sendConfirmedLockup();

            expect(claimedFee()).toBe(2 * 152);
            expect(nativeClaim).toHaveBeenCalledTimes(1);
        }
    );

    it('shows the amount the claim pays out', async () => {
        const { store } = await renderView({
            claimMinerFee: 1,
            claimFeeRate: 25,
            onchainAmount: 99100
        });

        expect(store.getReverseSwapReceiveAmount).toHaveBeenCalledWith(
            99100,
            25 * 152
        );
    });
});

describe('SwapDetails lockup verification retry wiring', () => {
    it.each(['unavailable', 'unconfirmed'])(
        'rechecks a %s lockup and claims once it verifies, clearing the notice',
        async (status) => {
            const { store } = await renderView();
            store.verifyReverseLockup
                .mockResolvedValueOnce({ status })
                .mockResolvedValue({ status: 'ok' });
            nativeClaim.mockResolvedValue(undefined);

            await sendConfirmedLockup();
            expect(nativeClaim).not.toHaveBeenCalled();
            expect(noticeShown()).toBeDefined();

            await advance(60000);

            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(noticeShown()).toBeUndefined();
            expect(errorShown()).toBeUndefined();
        }
    );

    it.each(['unavailable', 'ok'])(
        'neither rechecks nor claims when a lookup in flight at unmount comes back %s',
        async (status) => {
            const { store, unmount } = await renderView();
            let resolveLookup!: (value: any) => void;
            store.verifyReverseLockup.mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveLookup = resolve;
                })
            );

            // keep the handler's promise out of act so it stays
            // pending until after unmount
            let update!: Promise<void>;
            await act(() => {
                update = socket.onmessage({
                    data: JSON.stringify({
                        event: 'update',
                        args: [
                            {
                                status: 'transaction.confirmed',
                                transaction: { hex: 'txhex' }
                            }
                        ]
                    })
                });
            });
            await advance(0);
            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);

            await unmount();
            expect(socket.close).toHaveBeenCalled();
            resolveLookup({ status });
            await update;
            await jest.advanceTimersByTimeAsync(120000);

            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
            expect(nativeClaim).not.toHaveBeenCalled();
        }
    );

    it.each([
        'swap.expired',
        'invoice.expired',
        'transaction.failed',
        'transaction.refunded',
        'invoice.settled'
    ])('cancels a scheduled recheck on %s', async (status) => {
        const { store } = await renderView();
        store.verifyReverseLockup.mockResolvedValue({ status: 'unavailable' });
        await sendConfirmedLockup();
        expect(noticeShown()).toBeDefined();

        await sendStatus(status);
        await advance(120000);

        expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
        expect(nativeClaim).not.toHaveBeenCalled();
        expect(socket.close).toHaveBeenCalled();
    });

    it('cancels a scheduled recheck when the host reports an error', async () => {
        const { store } = await renderView();
        store.verifyReverseLockup.mockResolvedValue({ status: 'unavailable' });
        await sendConfirmedLockup();

        await sendUpdate({ error: 'Operation timeout' });
        await advance(120000);

        expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
        expect(errorShown()).toBe('The operation timed out.');
    });

    describe('the signed claim', () => {
        it('stores the claim before broadcasting it, then records its txid', async () => {
            const { store } = await renderView();

            await sendConfirmedLockup();

            expect(store.saveClaimTransaction).toHaveBeenCalledWith(
                'swap',
                'claimhex'
            );
            expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                'claimhex',
                'https://provider.test/v2'
            );
            expect(
                store.saveClaimTransaction.mock.invocationCallOrder[0]
            ).toBeLessThan(
                store.broadcastSwapTransaction.mock.invocationCallOrder[0]
            );
            expect(store.saveClaimTxid).toHaveBeenCalledWith(
                'swap',
                'claim-txid'
            );
        });

        it.each([
            [{ isTestNet: false }, 'mainnet'],
            [{ isTestNet: true }, 'testnet'],
            [{ isSigNet: true }, 'testnet'],
            [{ isRegTest: true }, 'regtest']
        ])('builds the claim for %j as %s', async (nodeInfo, network) => {
            await renderView({}, {}, { NodeInfoStore: { nodeInfo } });

            await sendConfirmedLockup();

            expect(nativeClaim).toHaveBeenCalledWith(
                expect.objectContaining({ network })
            );
        });

        it('resends the same claim when a broadcast fails, without rebuilding or rechecking', async () => {
            const { store } = await renderView();
            store.broadcastSwapTransaction
                .mockRejectedValueOnce(new Error('mempool down'))
                .mockResolvedValueOnce('claim-txid');

            await sendConfirmedLockup();

            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(2);
            expect(store.broadcastSwapTransaction).toHaveBeenLastCalledWith(
                'claimhex',
                'https://provider.test/v2'
            );
            expect(store.saveClaimTxid).toHaveBeenCalledWith(
                'swap',
                'claim-txid'
            );
        });

        it('keeps the claim and reports it when every broadcast fails', async () => {
            const { store } = await renderView();
            store.broadcastSwapTransaction.mockRejectedValue(
                new Error('mempool down')
            );

            await sendConfirmedLockup();

            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(store.saveClaimTransaction).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(11);
            expect(store.saveClaimTxid).not.toHaveBeenCalled();
            expect(errorShown()).toBe('views.SwapDetails.claimBroadcastFailed');
        });

        it('sends the stored claim again a minute after every broadcast fails', async () => {
            const { store } = await renderView();
            store.broadcastSwapTransaction.mockRejectedValue(
                new Error('mempool down')
            );

            await sendConfirmedLockup();
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(11);

            store.broadcastSwapTransaction.mockReset();
            store.broadcastSwapTransaction.mockResolvedValue('claim-txid');
            await advance(59000);
            expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();

            await advance(2000);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                'claimhex',
                'https://provider.test/v2'
            );
            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(store.saveClaimTxid).toHaveBeenCalledWith(
                'swap',
                'claim-txid'
            );
            expect(errorShown()).toBeUndefined();

            await advance(120000);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(1);
        });

        it('keeps sending a claim stored on an earlier visit', async () => {
            const { store } = await renderView({
                claimTransactionHex: 'storedhex'
            });
            store.broadcastSwapTransaction.mockRejectedValue(
                new Error('mempool down')
            );

            await sendStatus('invoice.settled');
            await advance(60000);
            await advance(60000);

            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(33);
            expect(store.getReverseLockupTransactionHex).not.toHaveBeenCalled();
            expect(nativeClaim).not.toHaveBeenCalled();
            expect(errorShown()).toBe('views.SwapDetails.claimBroadcastFailed');
        });

        it('stops sending the stored claim once the screen is closed', async () => {
            const { store, unmount } = await renderView();
            store.broadcastSwapTransaction.mockRejectedValue(
                new Error('mempool down')
            );

            await sendConfirmedLockup();
            await unmount();
            await jest.advanceTimersByTimeAsync(180000);

            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(11);
        });

        it('does not schedule another send when the screen closes during a broadcast', async () => {
            const { store, unmount } = await renderView({
                claimTransactionHex: 'storedhex'
            });
            let fail!: (error: Error) => void;
            store.broadcastSwapTransaction
                .mockReturnValueOnce(
                    new Promise((_resolve, reject) => {
                        fail = reject;
                    })
                )
                .mockRejectedValue(new Error('mempool down'));

            let settled!: Promise<void>;
            await act(async () => {
                settled = socket.onmessage({
                    data: JSON.stringify({
                        event: 'update',
                        args: [{ status: 'invoice.settled' }]
                    })
                });
            });
            await unmount();
            const timers = jest.getTimerCount();
            fail(new Error('mempool down'));
            await settled;

            // a claim that may have reached the host is still sent in full
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(11);
            expect(jest.getTimerCount()).toBe(timers);
        });

        it('does not retry when no claim could be built', async () => {
            const { store } = await renderView();
            nativeClaim.mockRejectedValue(new Error('build failed'));

            await sendConfirmedLockup();
            const builds = nativeClaim.mock.calls.length;
            await advance(180000);

            expect(nativeClaim).toHaveBeenCalledTimes(builds);
            expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
            expect(errorShown()).toBe('views.SwapDetails.claimBroadcastFailed');
        });

        it('resends a claim stored on an earlier visit without rechecking or rebuilding', async () => {
            const { store } = await renderView({
                claimTransactionHex: 'storedhex'
            });

            await sendConfirmedLockup();

            expect(store.verifyReverseLockup).not.toHaveBeenCalled();
            expect(nativeClaim).not.toHaveBeenCalled();
            expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                'storedhex',
                'https://provider.test/v2'
            );
        });

        it('leaves a swap alone once its claim has been broadcast', async () => {
            const { store } = await renderView({
                claimTransactionHex: 'storedhex',
                claimTxid: 'claim-txid'
            });

            await sendConfirmedLockup();
            await sendStatus('invoice.settled');

            expect(store.verifyReverseLockup).not.toHaveBeenCalled();
            expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
        });
    });

    describe('invoice.settled before the claim was broadcast', () => {
        it('resends a stored claim', async () => {
            const { store } = await renderView({
                claimTransactionHex: 'storedhex'
            });

            await sendStatus('invoice.settled');

            expect(store.getReverseLockupTransactionHex).not.toHaveBeenCalled();
            expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                'storedhex',
                'https://provider.test/v2'
            );
            expect(store.saveClaimTxid).toHaveBeenCalled();
        });

        // #5288 review: after the timeout the host can refund, and the
        // stored claim can then never confirm
        describe('checks the lockup before resending a stored claim', () => {
            const spent = (spentBy?: string) => ({
                status: 'invalid',
                reason: 'lockup-spent',
                spendingTxid: 'spender',
                spentBy
            });

            it('looks up the lockup the stored claim spends', async () => {
                const { store } = await renderView({
                    claimTransactionHex: 'storedhex',
                    preimage: 'preimage'
                });

                await sendStatus('invoice.settled');

                expect(store.checkStoredClaim).toHaveBeenCalledWith(
                    'storedhex',
                    'preimage'
                );
            });

            it("stops and reports the host's refund", async () => {
                const { store } = await renderView({
                    claimTransactionHex: 'storedhex'
                });
                store.checkStoredClaim.mockResolvedValue(spent('refund'));

                await sendStatus('invoice.settled');
                await advance(180000);

                expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
                expect(store.checkStoredClaim).toHaveBeenCalledTimes(1);
                expect(errorShown()).toBe(
                    'views.SwapDetails.lockupSpentElsewhere'
                );
            });

            it('stops once the retry finds the lockup refunded', async () => {
                const { store } = await renderView({
                    claimTransactionHex: 'storedhex'
                });
                store.broadcastSwapTransaction.mockRejectedValue(
                    new Error('missing inputs')
                );

                await sendStatus('invoice.settled');
                expect(errorShown()).toBe(
                    'views.SwapDetails.claimBroadcastFailed'
                );

                store.checkStoredClaim.mockResolvedValue(spent('refund'));
                await advance(61000);
                await advance(180000);

                expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(
                    11
                );
                expect(store.checkStoredClaim).toHaveBeenCalledTimes(2);
                expect(errorShown()).toBe(
                    'views.SwapDetails.lockupSpentElsewhere'
                );
            });

            it('stops without an error when another claim spent it', async () => {
                const { store } = await renderView({
                    claimTransactionHex: 'storedhex'
                });
                store.checkStoredClaim.mockResolvedValue(spent('claim'));

                await sendStatus('invoice.settled');
                await advance(180000);

                expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
                expect(errorShown()).toBeUndefined();
                expect(noticeShown()).toBeUndefined();
            });

            it('checks again later, without sending, when the spender is unknown', async () => {
                const { store } = await renderView({
                    claimTransactionHex: 'storedhex'
                });
                store.checkStoredClaim.mockResolvedValue(spent(undefined));

                await sendStatus('invoice.settled');
                expect(noticeShown()).toBe(
                    'views.SwapDetails.lockupVerificationUnavailable'
                );

                store.checkStoredClaim.mockResolvedValue(spent('refund'));
                await advance(61000);

                expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
                expect(errorShown()).toBe(
                    'views.SwapDetails.lockupSpentElsewhere'
                );
            });

            it('still sends the claim when the lockup cannot be looked up', async () => {
                const { store } = await renderView({
                    claimTransactionHex: 'storedhex'
                });
                store.checkStoredClaim.mockResolvedValue({
                    status: 'unavailable'
                });

                await sendStatus('invoice.settled');

                expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                    'storedhex',
                    'https://provider.test/v2'
                );
                expect(store.saveClaimTxid).toHaveBeenCalled();
            });
        });

        it('fetches the lockup and claims it through the usual checks', async () => {
            const { store } = await renderView();
            store.getReverseLockupTransactionHex.mockResolvedValue(FOUND);

            await sendStatus('invoice.settled');
            await advance(2000);

            expect(store.getReverseLockupTransactionHex).toHaveBeenCalledWith(
                'swap',
                'https://provider.test/v2'
            );
            expect(store.verifyReverseLockup).toHaveBeenCalledWith(
                expect.anything(),
                'lockuphex',
                expect.anything()
            );
            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                'claimhex',
                'https://provider.test/v2'
            );
        });

        const SPENT = {
            status: 'invalid',
            reason: 'lockup-spent',
            spendingTxid: 'spender',
            spentBy: 'claim'
        };
        const REFUNDED = { ...SPENT, spentBy: 'refund' };

        it('treats a lockup spent by our claim as done, not as an error', async () => {
            const { store } = await renderView();
            store.getReverseLockupTransactionHex.mockResolvedValue(FOUND);
            store.verifyReverseLockup.mockResolvedValue(SPENT);

            await sendStatus('invoice.settled');
            await advance(120000);

            expect(nativeClaim).not.toHaveBeenCalled();
            expect(errorShown()).toBeUndefined();
            expect(noticeShown()).toBeUndefined();
            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
        });

        // #5288 review: the original device's claim pays an address this
        // device never had, and must not read as a refund
        it('treats a rescued swap claimed on another device as done', async () => {
            const { store } = await renderView({
                imported: true,
                destinationAddress: undefined
            });
            store.getReverseLockupTransactionHex.mockResolvedValue(FOUND);
            store.verifyReverseLockup.mockResolvedValue(SPENT);

            await sendStatus('invoice.settled');
            await advance(120000);

            expect(nativeClaim).not.toHaveBeenCalled();
            expect(errorShown()).toBeUndefined();
            expect(noticeShown()).toBeUndefined();
        });

        it("reports a lockup spent by the host's refund", async () => {
            const { store } = await renderView();
            store.getReverseLockupTransactionHex.mockResolvedValue(FOUND);
            store.verifyReverseLockup.mockResolvedValue(REFUNDED);

            await sendStatus('invoice.settled');
            await advance(120000);

            expect(nativeClaim).not.toHaveBeenCalled();
            expect(errorShown()).toBe('views.SwapDetails.lockupSpentElsewhere');
            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
        });

        it.each([
            [
                'the spender cannot be looked up',
                { ...SPENT, spentBy: undefined }
            ],
            [
                'the mempool instance does not name the spender',
                { status: 'invalid', reason: 'lockup-spent' }
            ]
        ])('checks again later when %s', async (_case, spent) => {
            const { store } = await renderView();
            store.getReverseLockupTransactionHex.mockResolvedValue(FOUND);
            store.verifyReverseLockup.mockResolvedValue(spent);

            await sendStatus('invoice.settled');
            await advance(2000);

            expect(errorShown()).toBeUndefined();
            expect(noticeShown()).toBe(
                'views.SwapDetails.lockupVerificationUnavailable'
            );

            store.verifyReverseLockup.mockResolvedValue(SPENT);
            await advance(60000);
            await advance(2000);

            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(2);
            expect(noticeShown()).toBeUndefined();
            expect(errorShown()).toBeUndefined();
        });

        it('stops checking the spender once the screen is closed', async () => {
            const { store, unmount } = await renderView();
            store.getReverseLockupTransactionHex.mockResolvedValue(FOUND);
            store.verifyReverseLockup.mockResolvedValue({
                ...SPENT,
                spentBy: undefined
            });

            await sendStatus('invoice.settled');
            await advance(2000);
            await unmount();
            await jest.advanceTimersByTimeAsync(180000);

            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
        });

        it('still reports any other failed check', async () => {
            const { store } = await renderView();
            store.getReverseLockupTransactionHex.mockResolvedValue(FOUND);
            store.verifyReverseLockup.mockResolvedValue({
                status: 'invalid',
                reason: 'refund-deadline'
            });

            await sendStatus('invoice.settled');
            await advance(2000);

            expect(nativeClaim).not.toHaveBeenCalled();
            expect(errorShown()).toBe(
                'views.SwapDetails.lockupVerificationFailed'
            );
        });

        it('does nothing more when the host has no lockup to give', async () => {
            const { store } = await renderView();

            await sendStatus('invoice.settled');
            await advance(120000);

            expect(store.getReverseLockupTransactionHex).toHaveBeenCalledTimes(
                1
            );
            expect(store.verifyReverseLockup).not.toHaveBeenCalled();
            expect(nativeClaim).not.toHaveBeenCalled();
            expect(noticeShown()).toBeUndefined();
        });

        it('asks the host again when it cannot be reached, and says so', async () => {
            const { store } = await renderView();
            store.getReverseLockupTransactionHex
                .mockResolvedValueOnce({ status: 'unavailable' })
                .mockResolvedValueOnce({ status: 'unavailable' })
                .mockResolvedValue(FOUND);

            await sendStatus('invoice.settled');

            expect(noticeShown()).toBe(
                'views.SwapDetails.lockupVerificationUnavailable'
            );
            expect(store.verifyReverseLockup).not.toHaveBeenCalled();

            await advance(60000);
            expect(store.getReverseLockupTransactionHex).toHaveBeenCalledTimes(
                2
            );
            expect(store.verifyReverseLockup).not.toHaveBeenCalled();

            await advance(60000);
            await advance(2000);
            expect(store.getReverseLockupTransactionHex).toHaveBeenCalledTimes(
                3
            );
            expect(store.verifyReverseLockup).toHaveBeenCalledWith(
                expect.anything(),
                'lockuphex',
                expect.anything()
            );
            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(store.saveClaimTxid).toHaveBeenCalledWith(
                'swap',
                'claim-txid'
            );
            expect(noticeShown()).toBeUndefined();
        });

        it('stops asking the host once the screen is closed', async () => {
            const { store, unmount } = await renderView();
            store.getReverseLockupTransactionHex.mockResolvedValue({
                status: 'unavailable'
            });

            await sendStatus('invoice.settled');
            await unmount();
            await jest.advanceTimersByTimeAsync(180000);

            expect(store.getReverseLockupTransactionHex).toHaveBeenCalledTimes(
                1
            );
        });

        it('does not schedule another try when the screen closes during the request', async () => {
            const { store, unmount } = await renderView();
            let answer!: (value: any) => void;
            store.getReverseLockupTransactionHex.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );

            let settled!: Promise<void>;
            await act(async () => {
                settled = socket.onmessage({
                    data: JSON.stringify({
                        event: 'update',
                        args: [{ status: 'invoice.settled' }]
                    })
                });
            });
            await unmount();
            const timers = jest.getTimerCount();
            answer({ status: 'unavailable' });
            await settled;

            expect(jest.getTimerCount()).toBe(timers);
            await jest.advanceTimersByTimeAsync(180000);

            expect(store.getReverseLockupTransactionHex).toHaveBeenCalledTimes(
                1
            );
        });

        it('leaves a claim still being built to finish', async () => {
            // the host settles as soon as the cooperative request inside the
            // native build gives it the preimage, before the build returns
            let resolveBuild!: (hex: string) => void;
            nativeClaim.mockReturnValueOnce(
                new Promise((resolve) => {
                    resolveBuild = resolve;
                })
            );
            const { store } = await renderView();

            // the update handler waits on the build, so it is not awaited
            // until the build is released
            let confirmed!: Promise<void>;
            await act(async () => {
                confirmed = socket.onmessage({
                    data: JSON.stringify({
                        event: 'update',
                        args: [
                            {
                                status: 'transaction.confirmed',
                                transaction: { hex: 'txhex' }
                            }
                        ]
                    })
                });
            });
            await advance(1000);
            expect(nativeClaim).toHaveBeenCalledTimes(1);

            await sendStatus('invoice.settled');
            await act(async () => {
                resolveBuild('claimhex');
                await confirmed;
            });

            expect(store.getReverseLockupTransactionHex).not.toHaveBeenCalled();
            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(1);
            expect(store.saveClaimTxid).toHaveBeenCalledWith(
                'swap',
                'claim-txid'
            );
        });

        it('does not claim again after a claim broadcast on this screen', async () => {
            const { store } = await renderView();

            await sendConfirmedLockup();
            await sendStatus('invoice.settled');

            expect(store.getReverseLockupTransactionHex).not.toHaveBeenCalled();
            expect(nativeClaim).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(1);
        });
    });

    // The claim sent the preimage to the host while it was built, so an
    // expired or failed status does not end it
    describe('a failed status with a stored claim not yet broadcast', () => {
        const FAILED = [
            'swap.expired',
            'invoice.expired',
            'transaction.failed'
        ];

        it.each(FAILED)(
            'sends the stored claim when a swap stored as %s is opened',
            async (status) => {
                const { store } = await renderView({
                    status,
                    claimTransactionHex: 'storedhex'
                });
                expect(global.WebSocket).toHaveBeenCalled();

                await sendStatus(status);

                expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                    'storedhex',
                    'https://provider.test/v2'
                );
                expect(store.saveClaimTxid).toHaveBeenCalledWith(
                    'swap',
                    'claim-txid'
                );
                expect(nativeClaim).not.toHaveBeenCalled();
            }
        );

        it.each(FAILED)(
            'sends the claim again on %s after every broadcast failed',
            async (status) => {
                const { store } = await renderView();
                store.broadcastSwapTransaction.mockRejectedValue(
                    new Error('mempool down')
                );
                await sendConfirmedLockup();
                expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(
                    11
                );

                store.broadcastSwapTransaction.mockReset();
                store.broadcastSwapTransaction.mockResolvedValue('claim-txid');
                await sendStatus(status);

                expect(socket.close).toHaveBeenCalled();
                expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                    'claimhex',
                    'https://provider.test/v2'
                );
                expect(store.saveClaimTxid).toHaveBeenCalledWith(
                    'swap',
                    'claim-txid'
                );
                expect(nativeClaim).toHaveBeenCalledTimes(1);
                expect(errorShown()).toBeUndefined();
            }
        );

        it('keeps sending it a minute apart while broadcasts fail', async () => {
            const { store } = await renderView({
                status: 'swap.expired',
                claimTransactionHex: 'storedhex'
            });
            store.broadcastSwapTransaction.mockRejectedValue(
                new Error('mempool down')
            );

            await sendStatus('swap.expired');
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(11);

            store.broadcastSwapTransaction.mockResolvedValue('claim-txid');
            await advance(61000);

            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(12);
            expect(store.saveClaimTxid).toHaveBeenCalled();
        });

        it("stops and reports the host's refund once it spends the lockup", async () => {
            const { store } = await renderView({
                status: 'swap.expired',
                claimTransactionHex: 'storedhex'
            });
            store.checkStoredClaim.mockResolvedValue({
                status: 'invalid',
                reason: 'lockup-spent',
                spendingTxid: 'refund',
                spentBy: 'refund'
            });

            await sendStatus('swap.expired');
            await advance(180000);

            expect(store.checkStoredClaim).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
            expect(errorShown()).toBe('views.SwapDetails.lockupSpentElsewhere');
        });

        it.each([
            ['no claim is stored', {}],
            [
                'the stored claim was broadcast',
                { claimTransactionHex: 'storedhex', claimTxid: 'claim-txid' }
            ]
        ])(
            'does not subscribe to an expired swap when %s',
            async (_, swapData) => {
                const { store } = await renderView({
                    status: 'swap.expired',
                    ...swapData
                });

                expect(global.WebSocket).not.toHaveBeenCalled();
                expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
            }
        );

        describe('the host reports transaction.refunded for an expired swap', () => {
            it('checks the lockup and reports the refund once it spent it', async () => {
                const { store } = await renderView({
                    status: 'swap.expired',
                    claimTransactionHex: 'storedhex'
                });
                store.checkStoredClaim.mockResolvedValue({
                    status: 'invalid',
                    reason: 'lockup-spent',
                    spendingTxid: 'refund',
                    spentBy: 'refund'
                });

                await sendStatus('transaction.refunded');
                await advance(180000);

                expect(socket.close).toHaveBeenCalled();
                expect(store.checkStoredClaim).toHaveBeenCalledTimes(1);
                expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
                expect(statusShown()).toBe('transaction.refunded');
                expect(errorShown()).toBe(
                    'views.SwapDetails.lockupSpentElsewhere'
                );
            });

            it('sends the stored claim while the lockup is unspent', async () => {
                const { store } = await renderView({
                    status: 'swap.expired',
                    claimTransactionHex: 'storedhex'
                });

                await sendStatus('transaction.refunded');

                expect(socket.close).toHaveBeenCalled();
                expect(store.checkStoredClaim).toHaveBeenCalledTimes(1);
                expect(store.checkStoredClaim.mock.calls[0][0]).toBe(
                    'storedhex'
                );
                expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                    'storedhex',
                    'https://provider.test/v2'
                );
                expect(store.saveClaimTxid).toHaveBeenCalledWith(
                    'swap',
                    'claim-txid'
                );
            });
        });

        // transaction.refunded is the host's word, stored before the lockup
        // was checked, so an unsent claim is still sent after a reopen
        it('sends the stored claim when a swap stored as refunded is opened', async () => {
            const { store } = await renderView({
                status: 'transaction.refunded',
                claimTransactionHex: 'storedhex'
            });

            // shown before the host answers
            expect(statusShown()).toBe('transaction.refunded');
            expect(global.WebSocket).toHaveBeenCalled();

            await sendStatus('transaction.refunded');

            expect(store.checkStoredClaim).toHaveBeenCalledTimes(1);
            expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                'storedhex',
                'https://provider.test/v2'
            );
            expect(store.saveClaimTxid).toHaveBeenCalledWith(
                'swap',
                'claim-txid'
            );
        });

        it.each([
            ['no claim is stored', {}],
            [
                'the stored claim was broadcast',
                { claimTransactionHex: 'storedhex', claimTxid: 'claim-txid' }
            ]
        ])(
            'shows a swap stored as refunded without subscribing when %s',
            async (_, swapData) => {
                const { store } = await renderView({
                    status: 'transaction.refunded',
                    ...swapData
                });

                expect(global.WebSocket).not.toHaveBeenCalled();
                expect(statusShown()).toBe('transaction.refunded');
                expect(store.broadcastSwapTransaction).not.toHaveBeenCalled();
                expect(store.checkStoredClaim).not.toHaveBeenCalled();
            }
        );

        // The host gets the preimage inside the native build, before the
        // claim is stored, and can send a failed status before it answers
        it.each([...FAILED, 'transaction.refunded'])(
            'keeps sending a claim that was still being built on %s',
            async (status) => {
                const { store } = await renderView();
                store.broadcastSwapTransaction.mockRejectedValue(
                    new Error('mempool down')
                );
                let finishBuild: (hex: string) => void = () => {};
                nativeClaim.mockReturnValue(
                    new Promise((resolve) => (finishBuild = resolve))
                );
                await act(async () => {
                    socket.onmessage({
                        data: JSON.stringify({
                            event: 'update',
                            args: [
                                {
                                    status: 'transaction.confirmed',
                                    transaction: { hex: 'txhex' }
                                }
                            ]
                        })
                    });
                });
                expect(nativeClaim).toHaveBeenCalledTimes(1);

                await sendStatus(status);
                await act(async () => finishBuild('claimhex'));
                await advance(0);
                expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(
                    11
                );

                store.broadcastSwapTransaction.mockResolvedValue('claim-txid');
                await advance(61000);

                expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(
                    12
                );
                expect(store.saveClaimTxid).toHaveBeenCalledWith(
                    'swap',
                    'claim-txid'
                );
                expect(nativeClaim).toHaveBeenCalledTimes(1);
            }
        );

        it.each([['boom'], ['Operation timeout'], [{ code: 1 }]])(
            'sends the stored claim when the host answers with the error %p',
            async (error) => {
                const { store } = await renderView({
                    status: 'swap.expired',
                    claimTransactionHex: 'storedhex'
                });

                await sendUpdate({ error });

                expect(socket.close).toHaveBeenCalled();
                expect(store.broadcastSwapTransaction).toHaveBeenCalledWith(
                    'storedhex',
                    'https://provider.test/v2'
                );
                expect(store.saveClaimTxid).toHaveBeenCalledWith(
                    'swap',
                    'claim-txid'
                );
            }
        );

        it('stops on an error once the claim was broadcast', async () => {
            const { store } = await renderView();
            await sendConfirmedLockup();
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(1);

            await sendUpdate({ error: 'boom' });
            await advance(180000);

            expect(errorShown()).toBe('boom');
            expect(store.broadcastSwapTransaction).toHaveBeenCalledTimes(1);
            expect(store.checkStoredClaim).not.toHaveBeenCalled();
        });
    });

    describe('a lockup amount nothing in the wallet vouches for', () => {
        const alertButtons = (alert: jest.SpyInstance) =>
            alert.mock.calls[alert.mock.calls.length - 1][2];

        it('asks before claiming and claims once the user confirms', async () => {
            const alert = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => {});
            const { store } = await renderView();
            store.verifyReverseLockup
                .mockResolvedValueOnce({
                    status: 'confirm-amount',
                    amount: 1000
                })
                .mockResolvedValue({ status: 'ok' });
            nativeClaim.mockResolvedValue(undefined);

            await sendConfirmedLockup();
            expect(nativeClaim).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledTimes(1);
            expect(alert.mock.calls[0][1]).toBe(
                'views.SwapDetails.confirmLockupAmount.message'
            );

            // another update while the prompt is up doesn't ask again
            await sendConfirmedLockup();
            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
            expect(alert).toHaveBeenCalledTimes(1);

            await act(async () => alertButtons(alert)[1].onPress());
            await advance(2000);

            expect(store.verifyReverseLockup).toHaveBeenLastCalledWith(
                expect.anything(),
                'txhex',
                { confirmedLockupAmount: 1000 }
            );
            expect(nativeClaim).toHaveBeenCalledTimes(1);
        });

        it('shows what the user paid when the lockup falls short of it', async () => {
            const alert = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => {});
            const { store } = await renderView();
            store.verifyReverseLockup.mockResolvedValue({
                status: 'confirm-amount',
                amount: 1000,
                paidAmount: 10000
            });

            await sendConfirmedLockup();

            expect(alert.mock.calls[0][1]).toBe(
                'views.SwapDetails.confirmLockupAmount.shortfall'
            );
            expect(nativeClaim).not.toHaveBeenCalled();
        });

        it('does not claim or ask again once the user declines', async () => {
            const alert = jest
                .spyOn(Alert, 'alert')
                .mockImplementation(() => {});
            const { store } = await renderView();
            store.verifyReverseLockup.mockResolvedValue({
                status: 'confirm-amount',
                amount: 1000
            });

            await sendConfirmedLockup();
            await act(async () => alertButtons(alert)[0].onPress());
            expect(errorShown()).toBe('views.SwapDetails.lockupAmountDeclined');

            await sendConfirmedLockup();
            await advance(120000);

            expect(alert).toHaveBeenCalledTimes(1);
            expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
            expect(nativeClaim).not.toHaveBeenCalled();
        });
    });

    it('shows a fatal verification error without scheduling another claim', async () => {
        const { store } = await renderView();
        store.verifyReverseLockup.mockResolvedValue({
            status: 'invalid',
            reason: 'refund-deadline'
        });

        await sendConfirmedLockup();
        await advance(120000);

        expect(errorShown()).toBe('views.SwapDetails.lockupVerificationFailed');
        expect(store.verifyReverseLockup).toHaveBeenCalledTimes(1);
        expect(nativeClaim).not.toHaveBeenCalled();
    });
});

describe('SwapDetails submarine pay button', () => {
    const payButtons = () => {
        const found: any[] = [];
        const walk = (node: any) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) return node.forEach(walk);
            if (
                node.type === 'Button' &&
                node.props?.title === 'views.PaymentRequest.payInvoice'
            ) {
                found.push(node);
            }
            walk(node.children);
        };
        walk(screen.toJSON());
        return found;
    };

    it.each([
        ['created on this device', true, false],
        ['rescued with /swap/restore', false, true]
    ])(
        'for an unfunded swap %s, shows the pay button: %s',
        async (_, shown, imported) => {
            await renderView({
                type: SwapType.Submarine,
                imported,
                bip21: 'bitcoin:bc1pswap?amount=0.00000424',
                lockupAddress: 'bc1pswap'
            });
            await sendStatus('invoice.set');

            expect(payButtons()).toHaveLength(shown ? 1 : 0);
        }
    );

    it('shows the pay button for a swap created on this device without bip21', async () => {
        await renderView({
            type: SwapType.Submarine,
            imported: false,
            lockupAddress: 'bc1pswap'
        });
        await sendStatus('invoice.set');

        expect(payButtons()).toHaveLength(1);
    });

    describe('when pressed', () => {
        const BIP21 = 'bitcoin:bc1pswap?amount=0.00000424';
        let alert: jest.SpyInstance;

        beforeEach(() => {
            alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        });

        afterEach(() => {
            (handleAnything as jest.Mock).mockReset();
        });

        // presses Pay and waits for handleAnything's result to be used
        const pay = async () => {
            const navigation = { navigate: jest.fn() };
            await renderView(
                {
                    type: SwapType.Submarine,
                    imported: false,
                    bip21: BIP21,
                    lockupAddress: 'bc1pswap'
                },
                {},
                { navigation }
            );
            await sendStatus('invoice.set');

            const payButton = screen.root!.queryAll(
                (node: any) =>
                    node.type === 'Button' &&
                    node.props.title === 'views.PaymentRequest.payInvoice'
            )[0];
            await act(async () => payButton.props.onPress());
            await advance(0);

            expect(handleAnything).toHaveBeenCalledWith(BIP21);
            return navigation.navigate;
        };

        it('opens the route for the swap', async () => {
            (handleAnything as jest.Mock).mockResolvedValue(['Send', {}]);

            const navigate = await pay();

            expect(navigate).toHaveBeenCalledWith('Send', {});
            expect(alert).not.toHaveBeenCalled();
        });

        // handleAnything has alerted already, or the user declined
        it.each([undefined, false])(
            'does nothing more when the swap cannot be routed (%s)',
            async (result) => {
                (handleAnything as jest.Mock).mockResolvedValue(result);

                const navigate = await pay();

                expect(navigate).not.toHaveBeenCalled();
                expect(alert).not.toHaveBeenCalled();
            }
        );

        it('shows the error when the swap cannot be handled', async () => {
            (handleAnything as jest.Mock).mockRejectedValue(
                new Error('not valid')
            );

            const navigate = await pay();

            expect(navigate).not.toHaveBeenCalled();
            expect(alert).toHaveBeenCalledWith(
                'general.error',
                'not valid',
                expect.any(Array),
                { cancelable: false }
            );
        });
    });
});

describe('SwapDetails swap without an ID', () => {
    it.each([
        [SwapType.Submarine, { refundPrivateKey: 'refund-secret' }],
        [SwapType.Reverse, { preimage: 'preimage-secret' }]
    ])(
        'shows an error for a %s swap without logging the swap',
        async (type, secret) => {
            await renderView({ id: undefined, type, ...secret });

            expect(errorShown()).toBe('Invalid response received.');
            expect(unexpectedErrors).toEqual([
                ['Invalid response: swap has no ID']
            ]);
            unexpectedErrors = [];
            expect(global.WebSocket).not.toHaveBeenCalled();
        }
    );
});

describe('SwapDetails host update text', () => {
    // titles of the (mocked) Buttons on screen
    const buttonTitles = () => {
        const titles: string[] = [];
        const walk = (node: any) => {
            if (!node || typeof node !== 'object') return;
            if (Array.isArray(node)) return node.forEach(walk);
            if (node.type === 'Button') titles.push(node.props.title);
            walk(node.children);
        };
        walk(screen.toJSON());
        return titles;
    };

    // a submarine swap with its lockup known, so the refund button can
    // show without the view looking the lockup up
    const renderSubmarine = () =>
        renderView({
            type: SwapType.Submarine,
            lockupTransaction: { hex: 'lockuphex' }
        });

    it('shows a failure reason the host sends as text', async () => {
        const { store } = await renderSubmarine();

        await sendUpdate({
            status: 'transaction.lockupFailed',
            failureReason: 'locked 1000 sats instead of 2000'
        });

        expect(errorShown()).toBe('locked 1000 sats instead of 2000');
        expect(store.updateSwapStatus).toHaveBeenCalledWith(
            'swap',
            'transaction.lockupFailed',
            true,
            'locked 1000 sats instead of 2000'
        );
        expect(buttonTitles()).toContain('views.Swaps.refundSwap');
    });

    it.each([
        ['an object without a callable toString', { toString: 1 }],
        ['an object with a message', { message: 'not text' }],
        ['a number', 7]
    ])(
        'still offers the refund for a failure reason that is %s',
        async (_, failureReason) => {
            const { store } = await renderSubmarine();

            await sendUpdate({
                status: 'transaction.lockupFailed',
                failureReason
            });

            expect(errorShown()).toBeUndefined();
            expect(store.updateSwapStatus).toHaveBeenCalledWith(
                'swap',
                'transaction.lockupFailed',
                true,
                undefined
            );
            expect(buttonTitles()).toContain('views.Swaps.refundSwap');
        }
    );

    it('ignores a failure reason that is not text on a reverse swap', async () => {
        await renderView();

        await sendUpdate({
            status: 'invoice.expired',
            failureReason: { toString: 1 }
        });

        expect(errorShown()).toBeUndefined();
        expect(socket.close).toHaveBeenCalled();
    });

    it.each([
        [SwapType.Submarine, { toString: 1 }],
        [SwapType.Submarine, { message: { toString: 1 } }],
        [SwapType.Reverse, { toString: 1 }],
        [SwapType.Reverse, { message: { toString: 1 } }]
    ])(
        'shows a fixed error for a %s swap error that is not text: %j',
        async (type, error) => {
            await renderView({ type });

            await sendUpdate({ error });

            expect(errorShown()).toBe('general.unknownError');
            expect(socket.close).toHaveBeenCalled();
        }
    );

    it('shows an error the host sends as text', async () => {
        await renderView({ type: SwapType.Submarine });

        await sendUpdate({ error: 'swap not found' });

        expect(errorShown()).toBe('swap not found');
    });
});

describe('SwapDetails submarine refund after the timeout', () => {
    const TIMEOUT = 900000;
    // how long the view waits for the host's first update
    const HOST_QUIET_MS = 10000;

    const getMyNodeInfo = BackendUtils.getMyNodeInfo as jest.Mock;

    beforeEach(() => {
        // the tip fetched on open; unknown unless a test sets one
        getMyNodeInfo.mockReset();
        getMyNodeInfo.mockResolvedValue({});
    });

    const SUBMARINE = {
        type: SwapType.Submarine,
        address: 'bc1pswap',
        timeoutBlockHeight: TIMEOUT
    };

    afterEach(() => {
        delete nodeInfoStore.nodeInfo.currentBlockHeight;
    });

    const refundOffered = () =>
        screen.container
            .queryAll((n: any) => n.type === 'Button')
            .some((b: any) => b.props.title === 'views.Swaps.refundSwap');

    const openAt = async (tip: number | undefined, swap: any = {}) => {
        nodeInfoStore.nodeInfo.currentBlockHeight = tip;
        const view = await renderView({ ...SUBMARINE, ...swap });
        // let the tip fetch settle
        await advance(0);
        return view;
    };

    const hostSilent = () => advance(HOST_QUIET_MS);

    it('is offered while the host reports the lockup as confirmed', async () => {
        await openAt(TIMEOUT + 10);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(true);
    });

    it('is offered when the host says nothing', async () => {
        await openAt(TIMEOUT + 10, { status: 'transaction.confirmed' });
        await hostSilent();

        expect(refundOffered()).toBe(true);
    });

    it('is offered for a stored lockup when the host says nothing', async () => {
        await openAt(TIMEOUT + 10, {
            status: 'invoice.set',
            lockupTransaction: { hex: 'lockuphex' }
        });
        await hostSilent();

        expect(refundOffered()).toBe(true);
    });

    it('is not offered for a swap that was never funded', async () => {
        await openAt(TIMEOUT + 10, { status: 'invoice.set' });
        await hostSilent();

        expect(refundOffered()).toBe(false);
    });

    it.each([
        ['invoice.pending'],
        ['invoice.paid'],
        ['transaction.claim.pending']
    ])('is not offered while the host reports %s', async (status) => {
        // transaction.claim.pending also has the view sign the host's claim
        const preimage = '11'.repeat(32);
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
            json: () => ({ preimage })
        });
        jest.spyOn(Bolt11Utils, 'decode').mockReturnValue({
            payment_hash: crypto
                .sha256(Buffer.from(preimage, 'hex'))
                .toString('hex')
        } as any);
        await openAt(TIMEOUT + 10, { status: 'transaction.confirmed' });
        await sendStatus(status);

        expect(refundOffered()).toBe(false);
    });

    it.each([['invoice.paid'], ['transaction.claim.pending']])(
        'is not offered for a swap stored as %s',
        async (status) => {
            await openAt(TIMEOUT + 10, {
                status,
                lockupTransaction: { hex: 'lockuphex' }
            });
            await hostSilent();

            expect(refundOffered()).toBe(false);
        }
    );

    it('is offered for a swap stored as invoice.pending when the host says nothing', async () => {
        await openAt(TIMEOUT + 10, { status: 'invoice.pending' });
        await hostSilent();

        expect(refundOffered()).toBe(true);
    });

    it('waits for the host before trusting a stored status', async () => {
        await openAt(TIMEOUT + 10, { status: 'invoice.pending' });
        expect(refundOffered()).toBe(false);

        await advance(HOST_QUIET_MS - 1);
        expect(refundOffered()).toBe(false);

        await advance(1);
        expect(refundOffered()).toBe(true);
    });

    it('is hidden when the host answers within the wait', async () => {
        await openAt(TIMEOUT + 10, { status: 'transaction.confirmed' });
        await advance(HOST_QUIET_MS - 1);
        await sendStatus('invoice.pending');
        await advance(1);

        expect(refundOffered()).toBe(false);
    });

    it('stops waiting when the host socket closes', async () => {
        await openAt(TIMEOUT + 10, { status: 'transaction.confirmed' });
        await act(() => socket.onclose());

        expect(refundOffered()).toBe(true);
    });

    it('stops waiting when the host socket fails', async () => {
        await openAt(TIMEOUT + 10, { status: 'transaction.confirmed' });
        await act(() => socket.onerror({}));
        unexpectedErrors = unexpectedErrors.filter(
            (args) => args[0] !== 'WebSocket error:'
        );

        expect(refundOffered()).toBe(true);
    });

    it('clears the wait on unmount', async () => {
        const setTimer = jest.spyOn(global, 'setTimeout');
        const { unmount } = await openAt(TIMEOUT + 10, {
            status: 'transaction.confirmed'
        });
        const wait =
            setTimer.mock.results[
                setTimer.mock.calls.findIndex(([, ms]) => ms === HOST_QUIET_MS)
            ].value;
        const clearTimer = jest.spyOn(global, 'clearTimeout');
        await unmount();

        expect(clearTimer).toHaveBeenCalledWith(wait);
    });

    it('uses a tip fetched on open over stale node info', async () => {
        getMyNodeInfo.mockResolvedValue({ block_height: TIMEOUT + 1 });
        await openAt(TIMEOUT - 5);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(true);
    });

    it('is offered on a fetched tip when node info has none', async () => {
        getMyNodeInfo.mockResolvedValue({ block_height: TIMEOUT });
        await openAt(undefined);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(true);
    });

    it('keeps the node info tip when the fetched one is older', async () => {
        getMyNodeInfo.mockResolvedValue({ block_height: TIMEOUT - 3 });
        await openAt(TIMEOUT);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(true);
    });

    it('keeps the node info tip when the fetch fails', async () => {
        getMyNodeInfo.mockRejectedValue(new Error('offline'));
        await openAt(TIMEOUT + 10);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(true);
    });

    it('is not offered when the fetched tip is short of the timeout', async () => {
        getMyNodeInfo.mockResolvedValue({ block_height: TIMEOUT - 1 });
        await openAt(TIMEOUT - 5);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(false);
    });

    it('is offered at the timeout block itself', async () => {
        await openAt(TIMEOUT);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(true);
    });

    it('is not offered before the timeout', async () => {
        await openAt(TIMEOUT - 1);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(false);
    });

    it('is not offered while the tip is unknown', async () => {
        await openAt(undefined);
        await sendStatus('transaction.confirmed');

        expect(refundOffered()).toBe(false);
    });

    it.each([['transaction.claimed'], ['transaction.refunded']])(
        'is not offered for a swap stored as %s',
        async (status) => {
            await openAt(TIMEOUT + 10, { status });
            await hostSilent();

            expect(refundOffered()).toBe(false);
        }
    );

    it('is not offered for a reverse swap', async () => {
        await openAt(TIMEOUT + 10, { type: SwapType.Reverse });
        await sendStatus('swap.created');

        expect(refundOffered()).toBe(false);
    });
});
