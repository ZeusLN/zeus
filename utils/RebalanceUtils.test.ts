jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));

import Channel from '../models/Channel';
import {
    REBALANCE_CONSTANTS,
    buildClnChannelDisableDirs,
    buildClnCompleteRoute,
    buildClnRouteParams,
    buildLndPaymentParams,
    buildRebalanceResult,
    calculateCapacity,
    calculateChannelCapacities,
    calculateProjectedBalance,
    calculateProjectedBalances,
    createBalanceDisplayData,
    formatBalanceDisplay,
    getAvailableRebalanceChannels,
    getBackendRebalanceErrorMessage,
    getMaxRebalanceAmount,
    getRebalanceErrorMessage,
    sanitizePreciseAmountInput
} from './RebalanceUtils';

const makeChannel = (overrides: Partial<Channel> = {}): Channel =>
    ({
        channelId: '123456',
        short_channel_id: '800000x1x0',
        remotePubkey: '02' + 'aa'.repeat(32),
        displayName: 'Peer A',
        isActive: true,
        pendingOpen: false,
        pendingClose: false,
        closing: false,
        localBalance: '500000',
        remoteBalance: '300000',
        sendingCapacity: '490000',
        receivingCapacity: '290000',
        localReserveBalance: '10000',
        remoteReserveBalance: '10000',
        ...overrides
    } as unknown as Channel);

describe('RebalanceUtils', () => {
    describe('balance and capacity math', () => {
        it('calculates projected balances for source and destination', () => {
            expect(calculateProjectedBalance(500000, 125000, true)).toBe(
                375000
            );
            expect(calculateProjectedBalance(100000, 250000, true)).toBe(0);
            expect(calculateProjectedBalance(300000, 125000, false)).toBe(
                425000
            );
        });

        it('formats balance display to configured precision', () => {
            expect(formatBalanceDisplay(123.45678)).toBe(123.457);
            expect(formatBalanceDisplay(1000)).toBe(1000);
        });

        it('clamps capacity at 0 when balance is below reserve', () => {
            expect(calculateCapacity(50000, 10000)).toBe(40000);
            expect(calculateCapacity(5000, 10000)).toBe(0);
            expect(
                calculateChannelCapacities(50000, 8000, 10000, 10000)
            ).toEqual({
                sendingCapacity: 40000,
                receivingCapacity: 0
            });
        });

        it('computes projected local and remote balances conserving channel total', () => {
            const channel = makeChannel({
                localBalance: '500000',
                remoteBalance: '300000'
            });
            expect(calculateProjectedBalances(channel, 350000)).toEqual({
                displayLocalBalance: 350000,
                displayRemoteBalance: 450000
            });
            expect(calculateProjectedBalances(channel, -50)).toEqual({
                displayLocalBalance: 0,
                displayRemoteBalance: 800000
            });
        });
    });

    describe('channel filtering and max rebalance amount', () => {
        it('filters to active, non-pending, non-closing channels', () => {
            const active = makeChannel({ channelId: '1' });
            const inactive = makeChannel({ channelId: '2', isActive: false });
            const pendingOpen = makeChannel({
                channelId: '3',
                pendingOpen: true
            });
            const pendingClose = makeChannel({
                channelId: '4',
                pendingClose: true
            });
            const closing = makeChannel({ channelId: '5', closing: true });

            expect(
                getAvailableRebalanceChannels([
                    active,
                    inactive,
                    pendingOpen,
                    pendingClose,
                    closing
                ])
            ).toEqual([active]);
        });

        it('computes max rebalance amount from min(source sending, dest receiving)', () => {
            const src = makeChannel({ sendingCapacity: '400000' });
            const dst = makeChannel({ receivingCapacity: '250000' });

            expect(getMaxRebalanceAmount(null, dst)).toBe(0);
            expect(getMaxRebalanceAmount(src, null)).toBe(0);
            expect(getMaxRebalanceAmount(src, dst)).toBe(250000);
        });
    });

    describe('sanitizePreciseAmountInput', () => {
        it('treats empty and leading-dot zero strings as empty', () => {
            expect(sanitizePreciseAmountInput('', 100000)).toEqual({
                isEmpty: true,
                displayValue: '',
                validatedAmount: 0
            });
            expect(sanitizePreciseAmountInput('.', 100000)).toEqual({
                isEmpty: true,
                displayValue: '0.',
                validatedAmount: 0
            });
        });

        it('strips non-numeric characters and clamps above maxAmount', () => {
            expect(sanitizePreciseAmountInput('12,345abc', 50000)).toEqual({
                isEmpty: false,
                displayValue: '12345',
                validatedAmount: 12345
            });
            expect(sanitizePreciseAmountInput('999999', 50000)).toEqual({
                isEmpty: false,
                displayValue: '50000',
                validatedAmount: 50000
            });
        });
    });

    describe('createBalanceDisplayData', () => {
        it('returns unprojected balances when rebalanceAmount is 0', () => {
            const channel = makeChannel();
            expect(
                createBalanceDisplayData(channel, 'source', 400000, 400000, 0)
            ).toEqual({
                displayLocalBalance: 500000,
                displayRemoteBalance: 300000,
                displaySendingCapacity: 490000,
                displayReceivingCapacity: 290000
            });
        });

        it('projects source and destination capacities when rebalanceAmount > 0', () => {
            const channel = makeChannel({
                localBalance: '500000',
                remoteBalance: '300000',
                localReserveBalance: '10000',
                remoteReserveBalance: '10000'
            });
            expect(
                createBalanceDisplayData(
                    channel,
                    'source',
                    400000,
                    600000,
                    100000
                )
            ).toEqual({
                displayLocalBalance: 400000,
                displayRemoteBalance: 400000,
                displaySendingCapacity: 390000,
                displayReceivingCapacity: 390000
            });
        });
    });

    describe('CLN route and layer builders', () => {
        it('disables both directions on all channels except the destination channel', () => {
            const ownPubkey = '02' + '55'.repeat(32);
            const channels = [
                makeChannel({
                    short_channel_id: '100x1x0',
                    remotePubkey: '02' + '99'.repeat(32) // own < remote -> out=0, in=1
                }),
                makeChannel({
                    short_channel_id: '200x2x0',
                    remotePubkey: '02' + '11'.repeat(32) // own > remote -> out=1, in=0
                }),
                makeChannel({
                    short_channel_id: '300x3x0',
                    remotePubkey: '02' + '77'.repeat(32)
                })
            ];

            expect(
                buildClnChannelDisableDirs(channels, '300x3x0', ownPubkey)
            ).toEqual(['100x1x0/0', '100x1x0/1', '200x2x0/1', '200x2x0/0']);
        });

        it('builds CLN getRoutes parameters in millisatoshis with default CLTV fallback', () => {
            expect(
                buildClnRouteParams({
                    sourceRemotePubkey: '02src',
                    ownNodePubkey: '02own',
                    rebalanceAmount: 50000,
                    feeLimit: '250'
                })
            ).toEqual({
                source: '02src',
                destination: '02own',
                amount_msat: 50000000,
                maxfee_msat: 250000,
                layers: [REBALANCE_CONSTANTS.CIRCULAR_LAYER_NAME],
                final_cltv: REBALANCE_CONSTANTS.DEFAULT_CLN_CLTV_EXPIRY
            });
        });

        it('prepends the outgoing source channel hop to form a complete circular CLN route', () => {
            const sourceChannel = makeChannel({
                remotePubkey: '02peerA',
                short_channel_id: '100x1x0'
            });
            const completeRoute = buildClnCompleteRoute(
                {
                    amount_msat: 50000000,
                    final_cltv: 18,
                    path: [
                        {
                            amount_msat: 50005000,
                            delay: 98,
                            next_node_id: '02peerB',
                            short_channel_id_dir: '200x2x0/1'
                        },
                        {
                            amount_msat: 50001000,
                            delay: 58,
                            next_node_id: '02own',
                            short_channel_id_dir: '300x3x0/0'
                        }
                    ]
                },
                sourceChannel
            );

            expect(completeRoute).toEqual([
                {
                    amount_msat: 50005000,
                    delay: 98,
                    id: '02peerA',
                    channel: '100x1x0'
                },
                {
                    amount_msat: 50001000,
                    delay: 58,
                    id: '02peerB',
                    channel: '200x2x0'
                },
                {
                    amount_msat: 50000000,
                    delay: 18,
                    id: '02own',
                    channel: '300x3x0'
                }
            ]);
        });
    });

    describe('buildLndPaymentParams', () => {
        it('encodes destination pubkey as base64 and sets allow_self_payment', () => {
            const destHex = '02' + 'ab'.repeat(32);
            expect(
                buildLndPaymentParams({
                    paymentRequest: 'lnbc1...',
                    sourceChannelId: '987654321',
                    destinationRemotePubkey: destHex,
                    feeLimit: '150',
                    timeoutSeconds: '90'
                })
            ).toEqual({
                payment_request: 'lnbc1...',
                outgoing_chan_ids: ['987654321'],
                last_hop_pubkey: Buffer.from(destHex, 'hex').toString('base64'),
                fee_limit_sat: 150,
                allow_self_payment: true,
                timeout_seconds: 90,
                max_parts: REBALANCE_CONSTANTS.MAX_PAYMENT_PARTS
            });
        });
    });

    describe('error classification and result building', () => {
        it('classifies backend validation and generic execution errors', () => {
            expect(
                getBackendRebalanceErrorMessage(
                    new Error('timeout_seconds must be specified')
                )
            ).toBe('views.Rebalance.error.invalidTimeout');
            expect(
                getBackendRebalanceErrorMessage(
                    new Error('fee_limit must be positive')
                )
            ).toBe('fee_limit must be positive');
            expect(
                getBackendRebalanceErrorMessage(new Error('transport reset'))
            ).toBe('views.Rebalance.error.paymentExecution');
        });

        it('classifies no-route, insufficient-balance, and fee-limit errors', () => {
            expect(
                getRebalanceErrorMessage(new Error('FAILURE_REASON_NO_ROUTE'))
            ).toBe('views.Rebalance.error.noRoute');
            expect(
                getRebalanceErrorMessage(
                    new Error('INSUFFICIENT_BALANCE on channel')
                )
            ).toBe('views.Rebalance.error.insufficientBalance');
            expect(
                getRebalanceErrorMessage(new Error('exceeded fee limit'))
            ).toBe('views.Rebalance.error.feeLimit: exceeded fee limit');
            expect(getRebalanceErrorMessage({})).toBe(
                'views.Rebalance.error.generic'
            );
        });

        it('builds LND and CLN rebalance results with normalized route and fee', () => {
            const src = makeChannel({ channelId: 'src' });
            const dst = makeChannel({ channelId: 'dst' });

            const lndResult = buildRebalanceResult({
                success: true,
                sourceChannel: src,
                destinationChannel: dst,
                rebalanceAmount: 50000,
                implementation: 'lnd',
                paymentData: {
                    fee_sat: 12,
                    payment_preimage: 'deadbeef',
                    payment_hash: 'cafebabe',
                    attempts: [{ status: 'SUCCEEDED' }]
                }
            });
            expect(lndResult.fee).toBe(12);
            expect(lndResult.paymentRoute).toEqual([{ status: 'SUCCEEDED' }]);
            expect(lndResult.route).toEqual(lndResult.paymentRoute);
            expect(lndResult.paymentPreimage).toBe('deadbeef');

            const clnResult = buildRebalanceResult({
                success: true,
                sourceChannel: src,
                destinationChannel: dst,
                rebalanceAmount: 50000,
                implementation: 'cln-rest',
                paymentData: {
                    amount_sent_msat: 50005900,
                    amount_msat: 50000000,
                    preimage: '001122',
                    payment_hash: '334455',
                    route: [{ hop: 1 }]
                }
            });
            expect(clnResult.fee).toBe(5);
            expect(clnResult.paymentRoute).toBeNull();
            expect(clnResult.paymentPreimage).toBe('001122');
        });
    });
});
