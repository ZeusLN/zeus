jest.mock('../stores/Stores', () => ({
    NotesStore: {
        notes: []
    }
}));

import Payment from '../models/Payment';
import Invoice from '../models/Invoice';
import Transaction from '../models/Transaction';
import {
    fetchPaginatedLndActivity,
    formatDestinationPubkey,
    getIntervalBucket,
    isActivitySummaryItem,
    mergeSummariesWithActivity,
    summarizeActivities
} from './ActivitySummaryUtils';

jest.mock('./LocaleUtils', () => ({
    localeString: jest.fn((key: string) => key)
}));

const makePayment = (opts: {
    amount: number;
    fee?: number;
    timestamp: number;
    memo?: string;
    destination?: string;
    failed?: boolean;
    inTransit?: boolean;
}) => {
    const p = Object.create(Payment.prototype);
    Object.defineProperties(p, {
        getAmount: { value: opts.amount },
        getFee: { value: opts.fee ?? 0 },
        getTimestamp: { value: opts.timestamp },
        getKeysendMessageOrMemo: { value: opts.memo },
        getMemo: { value: opts.memo },
        getDestination: { value: opts.destination },
        isFailed: { value: !!opts.failed },
        isInTransit: { value: !!opts.inTransit },
        model: { value: 'Payment' }
    });
    return p as Payment;
};

const makeInvoice = (opts: {
    amount: number;
    timestamp: number;
    memo?: string;
    paid?: boolean;
}) => {
    const inv = Object.create(Invoice.prototype);
    Object.defineProperties(inv, {
        getAmount: { value: opts.amount },
        getTimestamp: { value: opts.timestamp },
        getKeysendMessageOrMemo: { value: opts.memo },
        getMemo: { value: opts.memo },
        isPaid: { value: opts.paid ?? true },
        model: { value: 'Invoice' }
    });
    return inv as Invoice;
};

const makeOnchainTx = (opts: { amount: number; timestamp: number }) => {
    const tx = Object.create(Transaction.prototype);
    Object.defineProperties(tx, {
        getAmount: { value: opts.amount },
        getTimestamp: { value: opts.timestamp },
        model: { value: 'Transaction' }
    });
    return tx as Transaction;
};

const ts = (
    year: number,
    month: number,
    day: number,
    hour = 12,
    minute = 0,
    second = 0
) =>
    Math.floor(
        new Date(year, month - 1, day, hour, minute, second).getTime() / 1000
    );

describe('ActivitySummaryUtils', () => {
    describe('getIntervalBucket', () => {
        it('separates hour, day, month, and year boundaries cleanly', () => {
            const endOfHour = getIntervalBucket(
                ts(2026, 3, 15, 10, 59, 59),
                'hour'
            );
            const nextHour = getIntervalBucket(
                ts(2026, 3, 15, 11, 0, 0),
                'hour'
            );
            expect(endOfHour.key).toBe('2026-03-15 10:00');
            expect(nextHour.key).toBe('2026-03-15 11:00');
            expect(endOfHour.end + 1).toBe(nextHour.start);

            const endOfDay = getIntervalBucket(
                ts(2026, 3, 15, 23, 59, 59),
                'day'
            );
            const nextDay = getIntervalBucket(ts(2026, 3, 16, 0, 0, 0), 'day');
            expect(endOfDay.key).toBe('2026-03-15');
            expect(nextDay.key).toBe('2026-03-16');
            expect(endOfDay.end + 1).toBe(nextDay.start);

            const monthBucket = getIntervalBucket(
                ts(2026, 3, 31, 23, 59, 59),
                'month'
            );
            const nextMonth = getIntervalBucket(
                ts(2026, 4, 1, 0, 0, 0),
                'month'
            );
            expect(monthBucket.key).toBe('2026-03');
            expect(nextMonth.key).toBe('2026-04');
            expect(monthBucket.end + 1).toBe(nextMonth.start);

            const yearBucket = getIntervalBucket(
                ts(2026, 12, 31, 23, 59, 59),
                'year'
            );
            const nextYear = getIntervalBucket(ts(2027, 1, 1, 0, 0, 0), 'year');
            expect(yearBucket.key).toBe('2026');
            expect(nextYear.key).toBe('2027');
            expect(yearBucket.end + 1).toBe(nextYear.start);
        });
    });

    describe('summarizeActivities', () => {
        const destA = '02' + 'a'.repeat(64);
        const destB = '03' + 'b'.repeat(64);

        it('groups small payments by memo within each day and sums amounts and fees', () => {
            const p1 = makePayment({
                amount: 100,
                fee: 1,
                timestamp: ts(2026, 5, 10, 9, 0),
                memo: 'Distributed Charge',
                destination: destA
            });
            const p2 = makePayment({
                amount: 150,
                fee: 2,
                timestamp: ts(2026, 5, 10, 14, 30),
                memo: '  distributed charge  ',
                destination: destB
            });
            const p3 = makePayment({
                amount: 200,
                fee: 1,
                timestamp: ts(2026, 5, 11, 8, 0),
                memo: 'Distributed Charge',
                destination: destA
            });

            const { summaries, summarizedItems } = summarizeActivities(
                [p1, p2, p3],
                {
                    interval: 'day',
                    groupBy: 'memo',
                    maximumAmount: 500
                }
            );

            expect(summarizedItems.size).toBe(3);
            expect(summaries).toHaveLength(2);
            expect(summaries[0].bucketKey).toBe('2026-05-11');
            expect(summaries[0].totalAmountSats).toBe(200);
            expect(summaries[0].signedAmountSats).toBe(-200);
            expect(summaries[0].count).toBe(1);

            expect(summaries[1].bucketKey).toBe('2026-05-10');
            expect(summaries[1].totalAmountSats).toBe(250);
            expect(summaries[1].signedAmountSats).toBe(-250);
            expect(summaries[1].totalFeeSats).toBe(3);
            expect(summaries[1].count).toBe(2);
            expect(summaries[1].items).toEqual([p2, p1]);
            expect(isActivitySummaryItem(summaries[1])).toBe(true);
        });

        it('groups by destination pubkey and by memo + destination separately', () => {
            const p1 = makePayment({
                amount: 50,
                timestamp: ts(2026, 5, 10, 10, 0),
                memo: 'Podcast Boost',
                destination: destA.toUpperCase()
            });
            const p2 = makePayment({
                amount: 75,
                timestamp: ts(2026, 5, 10, 10, 30),
                memo: 'Streaming Sats',
                destination: destA
            });
            const p3 = makePayment({
                amount: 60,
                timestamp: ts(2026, 5, 10, 10, 45),
                memo: 'Podcast Boost',
                destination: destB
            });

            const byDest = summarizeActivities([p1, p2, p3], {
                interval: 'hour',
                groupBy: 'destination'
            });
            expect(byDest.summaries).toHaveLength(2);
            const destAGroup = byDest.summaries.find(
                (s) => s.destination === destA
            );
            expect(destAGroup?.totalAmountSats).toBe(125);
            expect(destAGroup?.count).toBe(2);
            expect(destAGroup?.memo).toBeUndefined();

            const byBoth = summarizeActivities([p1, p2, p3], {
                interval: 'hour',
                groupBy: 'memo_and_destination'
            });
            expect(byBoth.summaries).toHaveLength(3);
        });

        it('never nets sent payments against received invoices with the same memo', () => {
            const sent = makePayment({
                amount: 300,
                timestamp: ts(2026, 5, 10, 12, 0),
                memo: 'EV Charger'
            });
            const received = makeInvoice({
                amount: 300,
                timestamp: ts(2026, 5, 10, 12, 5),
                memo: 'EV Charger',
                paid: true
            });

            const { summaries } = summarizeActivities([sent, received], {
                interval: 'day',
                groupBy: 'memo'
            });

            expect(summaries).toHaveLength(2);
            const recvRow = summaries.find((s) => s.direction === 'received');
            const sentRow = summaries.find((s) => s.direction === 'sent');
            expect(recvRow?.signedAmountSats).toBe(300);
            expect(sentRow?.signedAmountSats).toBe(-300);
        });

        it('excludes failed, in-transit, and unpaid items from summaries', () => {
            const ok = makePayment({
                amount: 100,
                timestamp: ts(2026, 5, 10, 12, 0),
                memo: 'Charge'
            });
            const failed = makePayment({
                amount: 100,
                timestamp: ts(2026, 5, 10, 12, 1),
                memo: 'Charge',
                failed: true
            });
            const inTransit = makePayment({
                amount: 100,
                timestamp: ts(2026, 5, 10, 12, 2),
                memo: 'Charge',
                inTransit: true
            });
            const unpaid = makeInvoice({
                amount: 100,
                timestamp: ts(2026, 5, 10, 12, 3),
                memo: 'Charge',
                paid: false
            });

            const { summaries, summarizedItems } = summarizeActivities(
                [ok, failed, inTransit, unpaid],
                { interval: 'day', groupBy: 'memo' }
            );
            expect(summarizedItems.size).toBe(1);
            expect(summaries).toHaveLength(1);
            expect(summaries[0].totalAmountSats).toBe(100);
        });

        it('respects inclusive minimum and maximum payment size bounds', () => {
            const tiny = makePayment({
                amount: 5,
                timestamp: ts(2026, 5, 10, 10)
            });
            const lowEdge = makePayment({
                amount: 10,
                timestamp: ts(2026, 5, 10, 11)
            });
            const highEdge = makePayment({
                amount: 100,
                timestamp: ts(2026, 5, 10, 12)
            });
            const large = makePayment({
                amount: 101,
                timestamp: ts(2026, 5, 10, 13)
            });

            const { summaries, summarizedItems } = summarizeActivities(
                [tiny, lowEdge, highEdge, large],
                {
                    interval: 'month',
                    groupBy: 'memo',
                    minimumAmount: 10,
                    maximumAmount: 100
                }
            );
            expect(summarizedItems.size).toBe(2);
            expect(summaries).toHaveLength(1);
            expect(summaries[0].totalAmountSats).toBe(110);
        });
    });

    describe('mergeSummariesWithActivity', () => {
        it('interleaves summary rows with normal transactions outside the size range', () => {
            const small1 = makePayment({
                amount: 20,
                timestamp: ts(2026, 5, 10, 9),
                memo: 'Charge'
            });
            const small2 = makePayment({
                amount: 30,
                timestamp: ts(2026, 5, 10, 11),
                memo: 'Charge'
            });
            const normalLarge = makePayment({
                amount: 50000,
                timestamp: ts(2026, 5, 10, 10),
                memo: 'Groceries'
            });
            const onchain = makeOnchainTx({
                amount: 100000,
                timestamp: ts(2026, 5, 10, 12)
            });

            const merged = mergeSummariesWithActivity(
                [small1, small2, normalLarge, onchain],
                {
                    interval: 'day',
                    groupBy: 'memo',
                    maximumAmount: 100,
                    showAlongsideNormal: true
                }
            );

            expect(merged.summarizedCount).toBe(2);
            expect(merged.rows).toHaveLength(3);
            expect(merged.rows[0]).toBe(onchain);
            expect(isActivitySummaryItem(merged.rows[1])).toBe(true);
            expect(merged.rows[2]).toBe(normalLarge);

            const summariesOnly = mergeSummariesWithActivity(
                [small1, small2, normalLarge, onchain],
                {
                    interval: 'day',
                    groupBy: 'memo',
                    maximumAmount: 100,
                    showAlongsideNormal: false
                }
            );
            expect(summariesOnly.rows).toHaveLength(1);
            expect(isActivitySummaryItem(summariesOnly.rows[0])).toBe(true);
        });
    });

    describe('fetchPaginatedLndActivity', () => {
        it('paginates backwards, deduplicates overlapping items, and reports progress', async () => {
            const progressUpdates: number[] = [];
            const fetchPaymentsPage = jest
                .fn()
                .mockResolvedValueOnce({
                    payments: [
                        { payment_hash: 'h3', payment_index: '3' },
                        { payment_hash: 'h2', payment_index: '2' }
                    ],
                    first_index_offset: '2'
                })
                .mockResolvedValueOnce({
                    payments: [
                        { payment_hash: 'h2', payment_index: '2' },
                        { payment_hash: 'h1', payment_index: '1' }
                    ],
                    first_index_offset: '1'
                });

            const fetchInvoicesPage = jest.fn().mockResolvedValueOnce({
                invoices: [{ r_hash: 'inv1', add_index: '1' }],
                first_index_offset: '1'
            });

            const result = await fetchPaginatedLndActivity({
                includePayments: true,
                includeInvoices: true,
                pageSize: 2,
                maxPages: 10,
                fetchPaymentsPage,
                fetchInvoicesPage,
                onProgress: (p) => progressUpdates.push(p.pagesLoaded)
            });

            expect(fetchPaymentsPage).toHaveBeenCalledTimes(2);
            expect(fetchPaymentsPage).toHaveBeenNthCalledWith(
                2,
                expect.objectContaining({
                    indexOffset: 2,
                    reversed: true,
                    maxPayments: 2
                })
            );
            expect(result.payments.map((p) => p.payment_hash)).toEqual([
                'h3',
                'h2',
                'h1'
            ]);
            expect(result.invoices).toHaveLength(1);
            expect(result.isIncomplete).toBe(false);
            expect(progressUpdates).toEqual([1, 2, 3]);
        });

        it('marks result incomplete when cancelled mid-pagination', async () => {
            let calls = 0;
            const result = await fetchPaginatedLndActivity({
                includePayments: true,
                includeInvoices: true,
                pageSize: 2,
                maxPages: 10,
                fetchPaymentsPage: jest.fn().mockImplementation(async () => {
                    calls++;
                    return {
                        payments: [
                            { payment_hash: `a${calls}` },
                            { payment_hash: `b${calls}` }
                        ],
                        first_index_offset: String(100 - calls * 2)
                    };
                }),
                fetchInvoicesPage: jest.fn(),
                isCancelled: () => calls >= 1
            });

            expect(result.isIncomplete).toBe(true);
            expect(result.incompleteReason).toBe('cancelled');
            expect(result.payments).toHaveLength(2);
            expect(result.invoices).toHaveLength(0);
        });

        it('marks result incomplete when maxPages cap is reached', async () => {
            let page = 0;
            const result = await fetchPaginatedLndActivity({
                includePayments: true,
                includeInvoices: false,
                pageSize: 2,
                maxPages: 2,
                fetchPaymentsPage: jest.fn().mockImplementation(async () => {
                    page++;
                    return {
                        payments: [
                            { payment_hash: `p${page}_1` },
                            { payment_hash: `p${page}_2` }
                        ],
                        first_index_offset: String(50 - page * 2)
                    };
                }),
                fetchInvoicesPage: jest.fn()
            });

            expect(result.pagesLoaded).toBe(2);
            expect(result.isIncomplete).toBe(true);
            expect(result.incompleteReason).toBe('page_limit');
        });

        it('stops safely if backend returns a non-advancing cursor', async () => {
            const fetchPaymentsPage = jest
                .fn()
                .mockResolvedValueOnce({
                    payments: [{ payment_hash: 'x1' }, { payment_hash: 'x2' }],
                    first_index_offset: '10'
                })
                .mockResolvedValueOnce({
                    payments: [{ payment_hash: 'x1' }, { payment_hash: 'x2' }],
                    first_index_offset: '10'
                });

            const result = await fetchPaginatedLndActivity({
                includePayments: true,
                includeInvoices: false,
                pageSize: 2,
                maxPages: 10,
                fetchPaymentsPage,
                fetchInvoicesPage: jest.fn()
            });

            expect(fetchPaymentsPage).toHaveBeenCalledTimes(2);
            expect(result.payments).toHaveLength(2);
            expect(result.isIncomplete).toBe(false);
        });
    });

    describe('formatDestinationPubkey', () => {
        it('truncates long pubkeys and leaves short values intact', () => {
            const pubkey = '02' + 'ab'.repeat(32);
            expect(formatDestinationPubkey(pubkey)).toBe('02ababab...ababab');
            expect(formatDestinationPubkey('shortkey')).toBe('shortkey');
            expect(formatDestinationPubkey(undefined)).toBe('');
        });
    });
});
