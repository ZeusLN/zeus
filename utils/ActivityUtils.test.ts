jest.mock('../stores/Stores', () => ({}));
jest.mock('./LocaleUtils', () => ({
    localeString: (s: string) => s
}));

import { LSPOrderState } from '../models/LSP';
import Swap, { SwapState, SwapType } from '../models/Swap';
import Transaction from '../models/Transaction';
import {
    getActivityItemKey,
    getRightTitleTheme,
    getTransactionSubtitle
} from './ActivityUtils';

describe('ActivityUtils', () => {
    describe('getRightTitleTheme', () => {
        it('uses secondaryText for zero amounts regardless of type', () => {
            expect(
                getRightTitleTheme({
                    getAmount: 0,
                    model: 'views.Payment.title'
                })
            ).toBe('secondaryText');
            expect(
                getRightTitleTheme({
                    getAmount: '0',
                    model: 'general.transaction'
                })
            ).toBe('secondaryText');
        });

        it('colors on-chain transactions by sign', () => {
            expect(
                getRightTitleTheme({
                    getAmount: '-1000',
                    model: 'general.transaction'
                })
            ).toBe('warning');
            expect(
                getRightTitleTheme({
                    getAmount: 1000,
                    model: 'general.transaction'
                })
            ).toBe('success');
        });

        it('uses warning for lightning and Cashu payments', () => {
            expect(
                getRightTitleTheme({
                    getAmount: 1000,
                    model: 'views.Payment.title'
                })
            ).toBe('warning');
            expect(
                getRightTitleTheme({
                    getAmount: 1000,
                    model: 'views.Cashu.CashuPayment.title'
                })
            ).toBe('warning');
        });

        it('uses text for swaps', () => {
            expect(
                getRightTitleTheme({
                    getAmount: 1000,
                    model: 'views.Swaps.title'
                })
            ).toBe('text');
        });

        it.each([
            ['LSPS1Order', LSPOrderState.CREATED, 'highlight'],
            ['LSPS1Order', LSPOrderState.COMPLETED, 'success'],
            ['LSPS1Order', LSPOrderState.FAILED, 'warning'],
            ['LSPS1Order', 'UNKNOWN', 'text'],
            ['LSPS7Order', LSPOrderState.CREATED, 'highlight'],
            ['LSPS7Order', LSPOrderState.COMPLETED, 'success'],
            ['LSPS7Order', LSPOrderState.FAILED, 'warning']
        ])('maps %s in state %s to %s', (model, state, expected) => {
            expect(getRightTitleTheme({ getAmount: 1000, model, state })).toBe(
                expected
            );
        });

        it('colors Cashu tokens by sent and spent state', () => {
            const token = { getAmount: 1000, model: 'cashu.token' };
            expect(
                getRightTitleTheme({ ...token, sent: true, spent: true })
            ).toBe('warning');
            expect(
                getRightTitleTheme({ ...token, sent: true, spent: false })
            ).toBe('highlight');
            expect(getRightTitleTheme({ ...token, sent: false })).toBe(
                'success'
            );
        });

        it.each(['views.Invoice.title', 'views.Cashu.CashuInvoice.title'])(
            'colors %s by paid and expired state',
            (model) => {
                const invoice = { getAmount: 1000, model };
                expect(
                    getRightTitleTheme({
                        ...invoice,
                        isPaid: false,
                        isExpired: true
                    })
                ).toBe('text');
                expect(
                    getRightTitleTheme({
                        ...invoice,
                        isPaid: false,
                        isExpired: false
                    })
                ).toBe('highlight');
                expect(
                    getRightTitleTheme({
                        ...invoice,
                        isPaid: true,
                        isExpired: true
                    })
                ).toBe('success');
            }
        );

        it('falls back to success when paid and secondaryText otherwise', () => {
            expect(
                getRightTitleTheme({
                    getAmount: 1000,
                    model: 'other',
                    isPaid: true
                })
            ).toBe('success');
            expect(
                getRightTitleTheme({ getAmount: 1000, model: 'other' })
            ).toBe('secondaryText');
        });
    });
    describe('getTransactionSubtitle', () => {
        it('labels a transaction with 0 confirmations unconfirmed', () => {
            expect(
                getTransactionSubtitle(
                    new Transaction({ amount: '-50000', num_confirmations: 0 })
                )
            ).toBe('general.onchain: general.unconfirmed');
        });

        it('labels an embedded LND transaction with no num_confirmations unconfirmed', () => {
            // embedded LND keeps a 0 num_confirmations on the protobuf
            // prototype, and BaseModel only copies own fields
            expect(
                getTransactionSubtitle(new Transaction({ amount: '-50000' }))
            ).toBe('general.onchain: general.unconfirmed');
        });

        it('labels an LDK Node pending transaction unconfirmed', () => {
            expect(
                getTransactionSubtitle(
                    new Transaction({
                        amount: '-50000',
                        num_confirmations: 0,
                        status: 'pending'
                    })
                )
            ).toBe('general.onchain: general.unconfirmed');
        });

        it('labels a confirmed transaction on-chain only', () => {
            expect(
                getTransactionSubtitle(
                    new Transaction({ amount: '100000', num_confirmations: 3 })
                )
            ).toBe('general.onchain');
            expect(
                getTransactionSubtitle(
                    new Transaction({ amount: '100000', status: 'confirmed' })
                )
            ).toBe('general.onchain');
        });
    });

    describe('getActivityItemKey', () => {
        it('extracts stable domain keys across activity item types', () => {
            expect(
                getActivityItemKey(
                    {
                        model: 'Invoice',
                        r_hash: 'abc123',
                        payment_request: 'lnbc1'
                    },
                    0
                )
            ).toBe('Invoice:abc123');

            expect(
                getActivityItemKey(
                    { model: 'Payment', paymentHash: 'abc123' },
                    1
                )
            ).toBe('Payment:abc123');

            expect(
                getActivityItemKey(
                    { model: 'Transaction', tx_hash: 'deadbeef' },
                    2
                )
            ).toBe('Transaction:deadbeef');

            expect(
                getActivityItemKey(
                    { model: 'CashuInvoice', quote: 'quote-1' },
                    3
                )
            ).toBe('CashuInvoice:quote-1');

            expect(
                getActivityItemKey(
                    {
                        model: 'CashuPayment',
                        cdkTransactionId: 'cdk-tx-9',
                        paymentHash: 'abc123'
                    },
                    4
                )
            ).toBe('CashuPayment:cdk-tx-9');

            expect(
                getActivityItemKey({ model: 'LSPS1Order', id: 'order-42' }, 5)
            ).toBe('LSPS1Order:order-42');
        });

        it('normalizes Uint8Array and serialized Buffer hashes', () => {
            expect(
                getActivityItemKey(
                    { model: 'Invoice', r_hash: new Uint8Array([0x0a, 0xff]) },
                    0
                )
            ).toBe('Invoice:0aff');

            expect(
                getActivityItemKey(
                    {
                        model: 'Invoice',
                        r_hash: { type: 'Buffer', data: [0xde, 0xad] }
                    },
                    1
                )
            ).toBe('Invoice:dead');
        });

        it('avoids collisions between self-payments and self-sent Cashu tokens', () => {
            const invKey = getActivityItemKey(
                { model: 'Invoice', payment_hash: 'samehash' },
                0
            );
            const payKey = getActivityItemKey(
                { model: 'Payment', paymentHash: 'samehash' },
                1
            );
            expect(invKey).not.toBe(payKey);

            const sentTokenKey = getActivityItemKey(
                {
                    model: 'Cashu Token',
                    encodedToken: 'cashuA...',
                    sent: true,
                    received: false
                },
                0
            );
            const recvTokenKey = getActivityItemKey(
                {
                    model: 'Cashu Token',
                    encodedToken: 'cashuA...',
                    sent: false,
                    received: true
                },
                1
            );
            expect(sentTokenKey).not.toBe(recvTokenKey);
        });

        it('does not change keys when list indices shift', () => {
            const item = { model: 'Transaction', tx_hash: 'tx123' };
            expect(getActivityItemKey(item, 0)).toBe(
                getActivityItemKey(item, 7)
            );
        });

        it('falls back to model + index when no unique identifier is present', () => {
            expect(getActivityItemKey({ model: 'Unknown' }, 3)).toBe(
                'Unknown-3'
            );
            expect(getActivityItemKey(null, 2)).toBe('activity-2');
            expect(
                getActivityItemKey({ model: 'Invoice', label: 'shared' }, 0)
            ).toBe('Invoice-0');
            expect(
                getActivityItemKey({ model: 'Invoice', label: 'shared' }, 1)
            ).toBe('Invoice-1');
        });

        it('ignores placeholder id: 0 in favor of paymentHash and disambiguates retried payments', () => {
            const first = getActivityItemKey(
                { model: 'Payment', id: 0, paymentHash: 'hash-a' },
                0
            );
            const second = getActivityItemKey(
                { model: 'Payment', id: 0, paymentHash: 'hash-b' },
                1
            );
            expect(first).toBe('Payment:hash-a');
            expect(second).toBe('Payment:hash-b');

            const failedAttempt = getActivityItemKey(
                {
                    model: 'Payment',
                    paymentHash: 'retry-hash',
                    groupid: 1,
                    created_at: 1700000001
                },
                0
            );
            const succeededAttempt = getActivityItemKey(
                {
                    model: 'Payment',
                    paymentHash: 'retry-hash',
                    groupid: 2,
                    created_at: 1700000005
                },
                1
            );
            expect(failedAttempt).not.toBe(succeededAttempt);
        });

        it('keeps the same key for a Swap before and after a refund txid is assigned', () => {
            const beforeRefund = new Swap({
                id: 'swap-abc123',
                type: SwapType.Submarine,
                status: SwapState.TransactionConfirmed,
                createdAt: 1700000000,
                invoice: 'lnbc100n1...'
            });
            const afterRefund = new Swap({
                id: 'swap-abc123',
                type: SwapType.Submarine,
                status: SwapState.TransactionRefunded,
                createdAt: 1700000000,
                invoice: 'lnbc100n1...',
                txid: 'deadbeef0123456789'
            });

            const keyBefore = getActivityItemKey(beforeRefund, 0);
            const keyAfter = getActivityItemKey(afterRefund, 0);

            expect(keyBefore).toBe('views.Swaps.title:swap-abc123');
            expect(keyAfter).toBe(keyBefore);
        });
    });
});
