jest.mock('../stores/Stores', () => ({ notesStore: {} }));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));

import Invoice from '../models/Invoice';
import Payment from '../models/Payment';
import Transaction from '../models/Transaction';
import {
    ActivityExportLimitError,
    ActivityPager,
    getActivityDedupeKey,
    getActivityItemKey,
    getNextLndIndexCursor,
    getNextLndTransactionCursor,
    getNextOffsetCursor
} from './ActivityPagingUtils';

const item = (id: string, ts: number, extra: Record<string, any> = {}) => ({
    id,
    model: 'Item',
    getTimestamp: ts,
    ...extra
});

const pagedSource = (allItems: any[], pageSize = 2) => {
    const calls: Array<number | string | undefined> = [];
    const fetchPage = jest.fn(async (cursor?: number | string) => {
        calls.push(cursor);
        const offset = typeof cursor === 'number' ? cursor : 0;
        const slice = allItems.slice(offset, offset + pageSize);
        const nextOffset = offset + slice.length;
        return {
            items: slice,
            nextCursor: nextOffset,
            hasMore: nextOffset < allItems.length
        };
    });
    return { fetchPage, calls };
};

describe('cursor helpers', () => {
    describe('getNextLndIndexCursor', () => {
        it('returns first_index_offset when a full page has older items', () => {
            expect(getNextLndIndexCursor('51', 50, 50)).toEqual({
                nextCursor: 51,
                hasMore: true
            });
        });

        it('stops on a short or over-cap page', () => {
            expect(getNextLndIndexCursor('51', 49, 50)).toEqual({
                hasMore: false
            });
            expect(getNextLndIndexCursor('51', 60, 50)).toEqual({
                hasMore: false
            });
        });

        it('stops when first_index_offset reaches 1 or is missing', () => {
            expect(getNextLndIndexCursor('1', 50, 50)).toEqual({
                hasMore: false
            });
            expect(getNextLndIndexCursor('0', 50, 50)).toEqual({
                hasMore: false
            });
            expect(getNextLndIndexCursor(undefined, 50, 50)).toEqual({
                hasMore: false
            });
        });

        it('stops defensively if cursor does not move backwards', () => {
            expect(getNextLndIndexCursor('51', 50, 50, 51)).toEqual({
                hasMore: false
            });
            expect(getNextLndIndexCursor('60', 50, 50, 51)).toEqual({
                hasMore: false
            });
        });
    });

    describe('getNextLndTransactionCursor', () => {
        it('advances to last_index + 1 on a full page', () => {
            expect(getNextLndTransactionCursor('49', 50, 50, 0)).toEqual({
                nextOffset: 50,
                hasMore: true
            });
            expect(getNextLndTransactionCursor('99', 50, 50, 50)).toEqual({
                nextOffset: 100,
                hasMore: true
            });
        });

        it('falls back to prevOffset + rawCount when last_index is absent', () => {
            expect(getNextLndTransactionCursor(undefined, 50, 50, 50)).toEqual({
                nextOffset: 100,
                hasMore: true
            });
        });

        it('stops on short/over-cap pages or non-advancing offsets', () => {
            expect(getNextLndTransactionCursor('29', 30, 50, 0)).toEqual({
                hasMore: false
            });
            expect(getNextLndTransactionCursor('99', 100, 50, 0)).toEqual({
                hasMore: false
            });
            expect(getNextLndTransactionCursor('49', 50, 50, 50)).toEqual({
                hasMore: false
            });
        });
    });

    describe('getNextOffsetCursor', () => {
        it('advances offset on a full page and stops on a short page', () => {
            expect(getNextOffsetCursor(50, 50, 0)).toEqual({
                nextOffset: 50,
                hasMore: true
            });
            expect(getNextOffsetCursor(12, 50, 50)).toEqual({
                hasMore: false
            });
        });
    });
});

describe('getActivityDedupeKey and getActivityItemKey', () => {
    it('gives distinct keys to a self-payment invoice and payment with the same hash', () => {
        const hash = 'ab'.repeat(32);
        const invoice = new Invoice({ payment_hash: hash, creation_date: '1' });
        const payment = new Payment({ payment_hash: hash, creation_date: '1' });

        expect(getActivityDedupeKey(invoice)).not.toEqual(
            getActivityDedupeKey(payment)
        );
        expect(getActivityItemKey(invoice, 0)).not.toEqual(
            getActivityItemKey(payment, 1)
        );
    });

    it('keys on-chain transactions by tx_hash or txid', () => {
        const tx = new Transaction({ tx_hash: 'deadbeef' });
        expect(getActivityDedupeKey(tx)).toBe('tx:deadbeef');
    });

    it('returns null dedupe key for anonymous fixtures without an id', () => {
        expect(getActivityDedupeKey({ getTimestamp: 100 })).toBeNull();
    });
});

describe('ActivityPager', () => {
    it('merges multiple paged sources and local items in strict chronological order', async () => {
        const payments = pagedSource(
            [item('p1', 100), item('p2', 80), item('p3', 70), item('p4', 20)],
            2
        );
        const invoices = pagedSource(
            [item('i1', 90), item('i2', 60), item('i3', 30)],
            2
        );
        const local = [item('l1', 95), item('l2', 40)];

        const pager = new ActivityPager({
            sources: [
                { name: 'payments', fetchPage: payments.fetchPage },
                { name: 'invoices', fetchPage: invoices.fetchPage }
            ],
            localItems: local,
            pageSize: 3
        });

        const page1 = await pager.loadNextPage();
        expect(page1.map((x) => x.id)).toEqual(['p1', 'l1', 'i1']);
        expect(pager.hasMore).toBe(true);
        // Only the initial page was fetched per source
        expect(payments.calls).toEqual([undefined]);
        expect(invoices.calls).toEqual([undefined]);

        const page2 = await pager.loadNextPage();
        expect(page2.map((x) => x.id)).toEqual([
            'p1',
            'l1',
            'i1',
            'p2',
            'p3',
            'i2'
        ]);
        // Only payments ran dry at watermark 80; invoices still held i2(60)
        expect(payments.calls).toEqual([undefined, 2]);
        expect(invoices.calls).toEqual([undefined]);

        const page3 = await pager.loadNextPage();
        expect(page3.map((x) => x.id)).toEqual([
            'p1',
            'l1',
            'i1',
            'p2',
            'p3',
            'i2',
            'l2',
            'i3',
            'p4'
        ]);
        expect(pager.hasMore).toBe(false);
        expect(invoices.calls).toEqual([undefined, 2]);
    });

    it('deduplicates items repeated across pages (for example unconfirmed txs)', async () => {
        const fetchPage = jest
            .fn()
            .mockResolvedValueOnce({
                items: [item('pending', 200), item('tx2', 150)],
                nextCursor: 1,
                hasMore: true
            })
            .mockResolvedValueOnce({
                items: [item('tx1', 100), item('pending', 200)],
                nextCursor: 3,
                hasMore: false
            });

        const pager = new ActivityPager({
            sources: [{ name: 'transactions', fetchPage }],
            pageSize: 5
        });

        const items = await pager.loadNextPage();
        expect(items.map((x) => x.id)).toEqual(['pending', 'tx2', 'tx1']);
        expect(pager.hasMore).toBe(false);
    });

    it('keeps fetching up to maxFetchRounds to fill a client-filtered page', async () => {
        const source = pagedSource(
            [
                item('p1', 100, { match: false }),
                item('p2', 90, { match: false }),
                item('p3', 80, { match: true }),
                item('p4', 70, { match: false }),
                item('p5', 60, { match: true }),
                item('p6', 50, { match: true })
            ],
            2
        );

        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage: source.fetchPage }],
            pageSize: 2,
            maxFetchRounds: 5
        });

        const emitted = await pager.loadNextPage((xs) =>
            xs.filter((x) => x.match)
        );
        expect(emitted.filter((x) => x.match).map((x) => x.id)).toEqual([
            'p3',
            'p5'
        ]);
        expect(source.calls).toEqual([undefined, 2, 4]);
        expect(pager.hasMore).toBe(true);
    });

    it('stops after maxFetchRounds when a client filter matches nothing, leaving hasMore true', async () => {
        const all = Array.from({ length: 20 }, (_, i) =>
            item(`p${i}`, 1000 - i, { match: false })
        );
        const source = pagedSource(all, 2);

        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage: source.fetchPage }],
            pageSize: 5,
            maxFetchRounds: 3
        });

        await pager.loadNextPage((xs) => xs.filter((x) => x.match));
        expect(source.calls).toHaveLength(3);
        expect(pager.hasMore).toBe(true);
    });

    it('stops defensively if a backend repeats the same cursor', async () => {
        const fetchPage = jest.fn(async () => ({
            items: [item('p1', 100)],
            nextCursor: 10,
            hasMore: true
        }));

        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage }],
            pageSize: 5
        });

        await pager.loadNextPage();
        expect(pager.hasMore).toBe(false);
        expect(fetchPage).toHaveBeenCalledTimes(2);
    });

    it('records a retryable error when a source fails and retries on the next load', async () => {
        const fetchPage = jest
            .fn()
            .mockRejectedValueOnce(new Error('network down'))
            .mockResolvedValueOnce({
                items: [item('p1', 100)],
                hasMore: false
            });

        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage }],
            pageSize: 5
        });

        await pager.loadNextPage();
        expect(pager.hasRetryableError).toBe(true);
        expect(pager.hasMore).toBe(true);

        const items = await pager.loadNextPage();
        expect(items.map((x) => x.id)).toEqual(['p1']);
        expect(pager.hasRetryableError).toBe(false);
        expect(pager.hasMore).toBe(false);
    });

    it('drains every page across all sources for CSV export', async () => {
        const payments = pagedSource(
            Array.from({ length: 7 }, (_, i) => item(`p${i}`, 100 - i * 2)),
            2
        );
        const invoices = pagedSource(
            Array.from({ length: 5 }, (_, i) => item(`i${i}`, 99 - i * 2)),
            2
        );

        const pager = new ActivityPager({
            sources: [
                { name: 'payments', fetchPage: payments.fetchPage },
                { name: 'invoices', fetchPage: invoices.fetchPage }
            ],
            pageSize: 2
        });

        const all = await pager.drainAll();
        expect(all).toHaveLength(12);
        expect(pager.hasMore).toBe(false);
        // Verified strictly descending
        for (let i = 1; i < all.length; i++) {
            expect(all[i - 1].getTimestamp).toBeGreaterThanOrEqual(
                all[i].getTimestamp
            );
        }
    });

    it('merges fresh live items without discarding older pages', async () => {
        const payments = pagedSource(
            [item('p2', 80), item('p1', 50), item('p0', 20)],
            2
        );
        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage: payments.fetchPage }],
            pageSize: 2
        });

        await pager.loadNextPage();
        const updated = pager.mergeFreshItems([
            item('p3', 110),
            item('p2', 80, { updated: true })
        ]);

        expect(updated.map((x) => x.id)).toEqual(['p3', 'p2', 'p1']);
        expect(updated[1].updated).toBe(true);
        expect(pager.hasMore).toBe(true);
    });

    it('replaces local items without dropping loaded remote pages', async () => {
        const payments = pagedSource([item('p1', 100), item('p2', 50)], 2);
        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage: payments.fetchPage }],
            localItems: [item('l1', 90)],
            pageSize: 5
        });

        await pager.loadNextPage();
        expect(pager.items.map((x) => x.id)).toEqual(['p1', 'l1', 'p2']);

        const replaced = pager.replaceLocalItems([item('l2', 95)]);
        expect(replaced.map((x) => x.id)).toEqual(['p1', 'l2', 'p2']);
    });

    it('rejects drainAll when a source fails instead of returning partial results', async () => {
        const payments = pagedSource([item('p1', 100), item('p2', 50)], 2);
        const failingInvoices = jest
            .fn()
            .mockRejectedValue(new Error('invoices RPC failed'));

        const pager = new ActivityPager({
            sources: [
                { name: 'payments', fetchPage: payments.fetchPage },
                { name: 'invoices', fetchPage: failingInvoices }
            ],
            pageSize: 2
        });

        await expect(pager.drainAll()).rejects.toThrow('invoices RPC failed');
        expect(pager.hasRetryableError).toBe(true);
    });

    it('rejects drainAll with ActivityExportLimitError when maxPages is reached with more items remaining', async () => {
        const payments = pagedSource(
            Array.from({ length: 5 }, (_, i) => item(`p${i}`, 100 - i)),
            2
        );

        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage: payments.fetchPage }],
            pageSize: 2
        });

        await expect(pager.drainAll(2)).rejects.toThrow(
            ActivityExportLimitError
        );
        expect(pager.hasMore).toBe(true);
    });

    it('supports continue, partial, and cancel actions in drainForExport', async () => {
        const items5 = Array.from({ length: 5 }, (_, i) =>
            item(`p${i}`, 100 - i)
        );

        const pagerContinue = new ActivityPager({
            sources: [
                {
                    name: 'payments',
                    fetchPage: pagedSource(items5, 2).fetchPage
                }
            ],
            pageSize: 2
        });
        const onContinue = jest.fn().mockResolvedValue('continue');
        const fullResult = await pagerContinue.drainForExport({
            maxPagesPerChunk: 2,
            onLimitReached: onContinue
        });
        expect(onContinue).toHaveBeenCalledTimes(1);
        expect(onContinue).toHaveBeenCalledWith(4);
        expect(fullResult.cancelled).toBe(false);
        expect(fullResult.truncated).toBe(false);
        expect(fullResult.items).toHaveLength(5);

        const pagerPartial = new ActivityPager({
            sources: [
                {
                    name: 'payments',
                    fetchPage: pagedSource(items5, 2).fetchPage
                }
            ],
            pageSize: 2
        });
        const onPartial = jest.fn().mockResolvedValue('partial');
        const partialResult = await pagerPartial.drainForExport({
            maxPagesPerChunk: 2,
            onLimitReached: onPartial
        });
        expect(onPartial).toHaveBeenCalledWith(4);
        expect(partialResult.cancelled).toBe(false);
        expect(partialResult.truncated).toBe(true);
        expect(partialResult.items).toHaveLength(4);

        const pagerCancel = new ActivityPager({
            sources: [
                {
                    name: 'payments',
                    fetchPage: pagedSource(items5, 2).fetchPage
                }
            ],
            pageSize: 2
        });
        const onCancel = jest.fn().mockResolvedValue('cancel');
        const cancelResult = await pagerCancel.drainForExport({
            maxPagesPerChunk: 2,
            onLimitReached: onCancel
        });
        expect(onCancel).toHaveBeenCalledWith(4);
        expect(cancelResult).toEqual({
            items: [],
            truncated: true,
            cancelled: true
        });
    });

    it('reconciles buffered items during mergeFreshItems without duplicating them on later pages', async () => {
        const invA = new Invoice({
            payment_hash: 'hash-a',
            creation_date: '100',
            settled: false
        });
        const invBOld = new Invoice({
            payment_hash: 'hash-b',
            creation_date: '50',
            settled: false
        });
        const invBPaid = new Invoice({
            payment_hash: 'hash-b',
            creation_date: '50',
            paid_at: 200,
            settled: true
        });
        const invoices = pagedSource([invA, invBOld], 2);

        const pager = new ActivityPager({
            sources: [{ name: 'invoices', fetchPage: invoices.fetchPage }],
            pageSize: 1
        });

        const page1 = await pager.loadNextPage();
        expect(page1.map((x) => x.payment_hash)).toEqual(['hash-a']);

        const merged = pager.mergeFreshItems([invBPaid]);
        expect(merged.map((x) => x.payment_hash)).toEqual(['hash-b', 'hash-a']);
        expect(merged[0].settled).toBe(true);

        const page2 = await pager.loadNextPage();
        expect(page2.map((x) => x.payment_hash)).toEqual(['hash-b', 'hash-a']);
        expect(pager.hasMore).toBe(false);
    });

    it('updates buffered items in place when refreshed below the emitted cutoff and deduplicates freshItems', async () => {
        const invoices = pagedSource(
            [item('a', 100), item('b', 50, { state: 'old' })],
            2
        );
        const pager = new ActivityPager({
            sources: [{ name: 'invoices', fetchPage: invoices.fetchPage }],
            pageSize: 1
        });

        await pager.loadNextPage();

        // Refresh b with updated state at the same older timestamp, plus a duplicated new item
        const afterMerge = pager.mergeFreshItems([
            item('c', 150, { version: 1 }),
            item('c', 150, { version: 2 }),
            item('b', 50, { state: 'new' })
        ]);
        expect(afterMerge.map((x) => x.id)).toEqual(['c', 'a']);
        expect(afterMerge[0].version).toBe(2);

        const afterNext = await pager.loadNextPage();
        expect(afterNext.map((x) => x.id)).toEqual(['c', 'a', 'b']);
        expect(afterNext[2].state).toBe('new');
    });

    it('merges later batches chronologically when settlement order reverses creation order', async () => {
        const fetchInvoices = jest
            .fn()
            .mockResolvedValueOnce({
                items: [
                    new Invoice({
                        payment_hash: 'inv-2',
                        creation_date: '200',
                        paid_at: 200,
                        status: 'paid'
                    }),
                    new Invoice({
                        payment_hash: 'inv-1',
                        creation_date: '100',
                        paid_at: 100,
                        status: 'paid'
                    })
                ],
                nextCursor: 2,
                hasMore: true
            })
            .mockResolvedValueOnce({
                items: [
                    new Invoice({
                        payment_hash: 'inv-0-settled-late',
                        creation_date: '10',
                        paid_at: 300,
                        status: 'paid'
                    })
                ],
                hasMore: false
            });

        const pager = new ActivityPager({
            sources: [{ name: 'invoices', fetchPage: fetchInvoices }],
            pageSize: 2
        });

        const page1 = await pager.loadNextPage();
        expect(page1.map((x) => Number(x.getTimestamp))).toEqual([200, 100]);

        const page2 = await pager.loadNextPage();
        expect(page2.map((x) => Number(x.getTimestamp))).toEqual([
            300, 200, 100
        ]);
        expect(page2.map((x) => x.payment_hash)).toEqual([
            'inv-0-settled-late',
            'inv-2',
            'inv-1'
        ]);
    });

    // A backend that ignores `offset`: the same full page every time, while
    // the offset keeps advancing.
    const repeatingSource = () =>
        jest.fn(async (cursor?: number | string) => ({
            items: [item('a', 100), item('b', 90)],
            nextCursor: Number(cursor || 0) + 2,
            hasMore: true
        }));

    it('stops a source that keeps returning the same page', async () => {
        const fetchPage = repeatingSource();
        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage }],
            pageSize: 10
        });

        const page = await pager.loadNextPage();

        expect(page.map((x) => x.id)).toEqual(['a', 'b']);
        expect(fetchPage).toHaveBeenCalledTimes(3);
        expect(pager.hasMore).toBe(false);
    });

    it('drains a source that keeps returning the same page', async () => {
        const fetchPage = repeatingSource();
        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage }],
            pageSize: 2
        });

        const all = await pager.drainAll(10);

        expect(all.map((x) => x.id)).toEqual(['a', 'b']);
        expect(fetchPage).toHaveBeenCalledTimes(3);
    });

    it('keeps paging after a single page with nothing new', async () => {
        const fetchPage = jest
            .fn()
            .mockResolvedValueOnce({
                items: [item('a', 100), item('b', 90)],
                nextCursor: 2,
                hasMore: true
            })
            .mockResolvedValueOnce({
                items: [item('a', 100), item('b', 90)],
                nextCursor: 4,
                hasMore: true
            })
            .mockResolvedValueOnce({
                items: [item('c', 80)],
                hasMore: false
            });
        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage }],
            pageSize: 10
        });

        const page = await pager.loadNextPage();

        expect(page.map((x) => x.id)).toEqual(['a', 'b', 'c']);
        expect(fetchPage).toHaveBeenCalledTimes(3);
    });

    it('keeps paging while each page brings at least one new item', async () => {
        // Every page repeats the last item of the page before it.
        const pages = [
            [item('a', 100), item('b', 90)],
            [item('b', 90), item('c', 80)],
            [item('c', 80), item('d', 70)],
            [item('d', 70), item('e', 60)]
        ];
        const fetchPage = jest.fn(async (cursor?: number | string) => {
            const index = Number(cursor || 0);
            return {
                items: pages[index],
                nextCursor: index + 1,
                hasMore: index + 1 < pages.length
            };
        });
        const pager = new ActivityPager({
            sources: [{ name: 'payments', fetchPage }],
            pageSize: 10
        });

        const page = await pager.loadNextPage();

        expect(page.map((x) => x.id)).toEqual(['a', 'b', 'c', 'd', 'e']);
        expect(fetchPage).toHaveBeenCalledTimes(4);
    });

    it('detects overlap via hasSeenAny across both emitted and buffered items', async () => {
        const pay1 = { id: 'p1', getTimestamp: 500 };
        const pay2 = { id: 'p2', getTimestamp: 400 };
        const inv1 = { id: 'i1', getTimestamp: 200 };
        const inv2 = { id: 'i2', getTimestamp: 100 };

        const pager = new ActivityPager({
            sources: [
                {
                    name: 'payments',
                    fetchPage: jest.fn().mockResolvedValueOnce({
                        items: [pay1, pay2],
                        nextCursor: 1,
                        hasMore: true
                    })
                },
                {
                    name: 'invoices',
                    fetchPage: jest.fn().mockResolvedValueOnce({
                        items: [inv1, inv2],
                        nextCursor: 1,
                        hasMore: true
                    })
                }
            ],
            pageSize: 2
        });

        await pager.loadNextPage();
        // Only payments were emitted; invoices are still buffered behind the watermark
        expect(pager.items.map((x) => x.id)).toEqual(['p1', 'p2']);
        expect(pager.hasSeenAny([pay2])).toBe(true);
        expect(pager.hasSeenAny([inv1])).toBe(true);
        expect(pager.hasSeenAny([{ id: 'unseen', getTimestamp: 600 }])).toBe(
            false
        );
    });
});
