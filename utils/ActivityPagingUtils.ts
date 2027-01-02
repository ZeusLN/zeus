import Invoice from '../models/Invoice';
import Payment from '../models/Payment';
import Transaction from '../models/Transaction';
import CashuInvoice from '../models/CashuInvoice';
import CashuPayment from '../models/CashuPayment';
import CashuToken from '../models/CashuToken';
import Swap from '../models/Swap';
import Splice from '../models/Splice';

export const ACTIVITY_PAGE_SIZE = 50;
export const MAX_FILTER_FETCH_ROUNDS = 5;
export const MAX_DRAIN_PAGES = 200;
// One page with nothing new is expected when a full page of new items arrives
// mid-scroll on an offset-based source, so a source is only stopped after two.
export const MAX_CONSECUTIVE_DUPLICATE_PAGES = 2;

export type ActivityExportLimitAction = 'continue' | 'partial' | 'cancel';

export interface ActivityExportResult<T = any> {
    items: T[];
    truncated: boolean;
    cancelled: boolean;
}

export type OnActivityExportLimitReached = (
    fetchedCount: number
) => Promise<ActivityExportLimitAction>;

export class ActivityExportLimitError extends Error {
    public readonly maxPages: number;

    constructor(maxPages: number) {
        super(
            `Activity export reached the maximum page limit (${maxPages}) with more records remaining`
        );
        this.name = 'ActivityExportLimitError';
        this.maxPages = maxPages;
        Object.setPrototypeOf(this, ActivityExportLimitError.prototype);
    }
}

export type PagedSourceName = 'payments' | 'invoices' | 'transactions';

export interface ActivityPageResult<T = any> {
    items: T[];
    nextCursor?: number | string;
    hasMore: boolean;
}

export type FetchSourcePage<T = any> = (
    cursor?: number | string
) => Promise<ActivityPageResult<T>>;

export interface PagedSourceConfig<T = any> {
    name: PagedSourceName;
    fetchPage: FetchSourcePage<T>;
}

interface SourceState {
    name: PagedSourceName;
    fetchPage: FetchSourcePage;
    buffer: any[];
    cursor?: number | string;
    hasMore: boolean;
    duplicatePages: number;
    failed: boolean;
    lastError?: unknown;
}

export const getActivityTimestamp = (item: any): number =>
    Number(item?.getTimestamp) || 0;

/**
 * Stable unique identity for deduplicating items across pages and keying
 * Activity FlatList rows. Returns null when an item carries no stable ID
 * (such as minimal test fixtures), so dedupe does not drop distinct items.
 */
export const getActivityDedupeKey = (item: any): string | null => {
    if (!item || typeof item !== 'object') return null;

    if (item instanceof Invoice) {
        const id =
            item.getFormattedRhash ||
            item.r_hash ||
            item.payment_hash ||
            item.add_index ||
            item.payment_request ||
            item.bolt11 ||
            item.bolt12;
        return id ? `inv:${id}` : null;
    }

    if (item instanceof Payment) {
        const raw = item as any;
        const hash =
            item.paymentHash ||
            item.payment_request ||
            item.bolt ||
            item.bolt11 ||
            raw.bolt12;
        const suffix =
            raw.groupid !== undefined
                ? `:${raw.groupid}`
                : raw.payment_index !== undefined
                ? `:${raw.payment_index}`
                : '';
        return hash
            ? `pay:${hash}${suffix}`
            : raw.payment_index !== undefined
            ? `pay:${raw.payment_index}`
            : null;
    }

    if (item instanceof Transaction) {
        const id = item.tx_hash || item.txid;
        return id ? `tx:${id}` : null;
    }

    if (item instanceof Splice) {
        const id = item.txid || item.channelId || item.userChannelId;
        return id ? `splice:${id}` : null;
    }

    if (item instanceof Swap) {
        return item.id ? `swap:${item.id}` : null;
    }

    if (item instanceof CashuInvoice) {
        const id = item.quote || item.cdkQuoteId || item.request;
        return id ? `cinv:${id}` : null;
    }

    if (item instanceof CashuPayment) {
        const id =
            item.cdkTransactionId ||
            item.cdkQuoteId ||
            item.meltResponse?.quote ||
            item.getNoteKey;
        return id ? `cpay:${id}` : null;
    }

    if (item instanceof CashuToken) {
        const id = item.encodedToken || item.proofs?.[0]?.secret;
        return id ? `ctok:${id}` : null;
    }

    if (item.model === 'LSPS1Order' || item.model === 'LSPS7Order') {
        return item.id ? `${item.model}:${item.id}` : null;
    }

    // Duck-typed fallback for plain objects
    if (item.tx_hash) return `tx:${item.tx_hash}`;
    if (item.txid) return `tx:${item.txid}`;
    if (item.r_hash) return `inv:${item.r_hash}`;
    if (item.payment_hash) {
        const suffix =
            item.groupid !== undefined
                ? `:${item.groupid}`
                : item.payment_index !== undefined
                ? `:${item.payment_index}`
                : '';
        return `${item.model || 'ln'}:${item.payment_hash}${suffix}`;
    }
    if (item.id !== undefined) return `${item.model || 'item'}:${item.id}`;
    return null;
};

export const getActivityItemKey = (item: any, fallbackIndex: number): string =>
    getActivityDedupeKey(item) ??
    `${item?.model || 'item'}-${getActivityTimestamp(item)}-${fallbackIndex}`;

/**
 * Computes the next cursor for LND reversed ListInvoices / ListPayments.
 * `index_offset` is exclusive in LND, so `first_index_offset` is passed back
 * as the next cursor. Stops on a short or over-cap page, at index <= 1, or if
 * the cursor fails to move backwards (defensive guard against older nodes).
 */
export const getNextLndIndexCursor = (
    firstIndexOffset: string | number | undefined,
    rawCount: number,
    limit: number,
    prevCursor?: number | string
): { nextCursor?: number; hasMore: boolean } => {
    if (limit <= 0 || rawCount !== limit) {
        return { hasMore: false };
    }
    const cursor = Number(firstIndexOffset);
    if (!Number.isFinite(cursor) || cursor <= 1) {
        return { hasMore: false };
    }
    if (prevCursor !== undefined && cursor >= Number(prevCursor)) {
        return { hasMore: false };
    }
    return { nextCursor: cursor, hasMore: true };
};

/**
 * Computes the next offset for LND GetTransactions (v0.19+).
 * `index_offset` is 0-based inclusive and `last_index` is inclusive, so the
 * next page starts at `last_index + 1` (or `prevOffset + rawCount`).
 */
export const getNextLndTransactionCursor = (
    lastIndex: string | number | undefined,
    rawCount: number,
    limit: number,
    prevOffset: number
): { nextOffset?: number; hasMore: boolean } => {
    if (limit <= 0 || rawCount !== limit) {
        return { hasMore: false };
    }
    const parsedLast =
        lastIndex !== undefined && lastIndex !== '' ? Number(lastIndex) : NaN;
    const nextOffset = Number.isFinite(parsedLast)
        ? parsedLast + 1
        : prevOffset + rawCount;
    if (nextOffset <= prevOffset) {
        return { hasMore: false };
    }
    return { nextOffset, hasMore: true };
};

/**
 * Computes the next numeric offset for OFFSET-based backends (CLN SQL, NWC).
 */
export const getNextOffsetCursor = (
    rawCount: number,
    limit: number,
    prevOffset: number
): { nextOffset?: number; hasMore: boolean } => {
    if (limit <= 0 || rawCount !== limit) {
        return { hasMore: false };
    }
    return { nextOffset: prevOffset + rawCount, hasMore: true };
};

const sortNewestFirst = (items: any[]): any[] =>
    items
        .slice()
        .sort((a, b) => getActivityTimestamp(b) - getActivityTimestamp(a));

const mergeNewestFirst = (existing: any[], incoming: any[]): any[] => {
    if (incoming.length === 0) return existing;
    if (existing.length === 0) return incoming.slice();
    if (
        getActivityTimestamp(existing[existing.length - 1]) >=
        getActivityTimestamp(incoming[0])
    ) {
        return existing.concat(incoming);
    }

    const merged: any[] = [];
    let i = 0;
    let j = 0;
    while (i < existing.length && j < incoming.length) {
        if (
            getActivityTimestamp(existing[i]) >=
            getActivityTimestamp(incoming[j])
        ) {
            merged.push(existing[i++]);
        } else {
            merged.push(incoming[j++]);
        }
    }
    while (i < existing.length) merged.push(existing[i++]);
    while (j < incoming.length) merged.push(incoming[j++]);
    return merged;
};

const REMOVED_BUFFER_ITEM = Symbol('removedBufferItem');

/**
 * Watermark-based k-way merge pager over heterogeneous Activity sources.
 *
 * Each remote source produces newest-first pages. At any moment, items with
 * timestamp >= watermark (the maximum of the oldest buffered timestamps across
 * non-exhausted remote sources) are guaranteed to be in final chronological
 * order without fetching further pages. Whenever draining reaches the
 * watermark, the blocking source's buffer is empty and only that source is
 * refetched.
 */
export class ActivityPager {
    private sources: SourceState[];
    private localBuffer: any[];
    private emitted: any[] = [];
    private emittedLocalKeys = new Set<any>();
    private seenKeys = new Set<string>();
    private readonly pageSize: number;
    private readonly maxFetchRounds: number;

    constructor({
        sources,
        localItems = [],
        pageSize = ACTIVITY_PAGE_SIZE,
        maxFetchRounds = MAX_FILTER_FETCH_ROUNDS
    }: {
        sources: PagedSourceConfig[];
        localItems?: any[];
        pageSize?: number;
        maxFetchRounds?: number;
    }) {
        this.sources = sources.map((source) => ({
            name: source.name,
            fetchPage: source.fetchPage,
            buffer: [],
            cursor: undefined,
            hasMore: true,
            duplicatePages: 0,
            failed: false
        }));
        this.localBuffer = sortNewestFirst(localItems);
        this.pageSize = pageSize;
        this.maxFetchRounds = maxFetchRounds;
    }

    public get items(): any[] {
        return this.emitted;
    }

    public get hasMore(): boolean {
        if (this.localBuffer.length > 0) return true;
        return this.sources.some(
            (source) => source.buffer.length > 0 || source.hasMore
        );
    }

    public get hasRetryableError(): boolean {
        return this.sources.some((source) => source.failed && source.hasMore);
    }

    private ingestItems(items: any[]): any[] {
        const sorted = sortNewestFirst(items);
        const accepted: any[] = [];
        for (const item of sorted) {
            const key = getActivityDedupeKey(item);
            if (key) {
                if (this.seenKeys.has(key)) continue;
                this.seenKeys.add(key);
            }
            accepted.push(item);
        }
        return accepted;
    }

    private async fetchEmptySources(): Promise<boolean> {
        const toFetch = this.sources.filter(
            (source) =>
                source.hasMore && !source.failed && source.buffer.length === 0
        );
        if (toFetch.length === 0) return false;

        await Promise.all(
            toFetch.map(async (source) => {
                const prevCursor = source.cursor;
                try {
                    const page = await source.fetchPage(prevCursor);
                    const items = page.items || [];
                    const accepted = this.ingestItems(items);
                    source.buffer.push(...accepted);

                    // Offset cursors keep advancing even when the backend
                    // ignores them and returns the same page again.
                    source.duplicatePages =
                        items.length > 0 && accepted.length === 0
                            ? source.duplicatePages + 1
                            : 0;
                    const repeating =
                        source.duplicatePages >=
                        MAX_CONSECUTIVE_DUPLICATE_PAGES;

                    const cursorStalled =
                        page.hasMore &&
                        prevCursor !== undefined &&
                        page.nextCursor === prevCursor;
                    if (cursorStalled || repeating || !page.hasMore) {
                        source.hasMore = false;
                        source.cursor = undefined;
                    } else {
                        source.hasMore = true;
                        source.cursor = page.nextCursor;
                    }
                    source.failed = false;
                    source.lastError = undefined;
                } catch (err) {
                    source.failed = true;
                    source.lastError = err;
                }
            })
        );

        return true;
    }

    private getWatermark(): number {
        let watermark = -Infinity;
        for (const source of this.sources) {
            if (source.hasMore && !source.failed && source.buffer.length > 0) {
                const oldest = getActivityTimestamp(
                    source.buffer[source.buffer.length - 1]
                );
                if (oldest > watermark) {
                    watermark = oldest;
                }
            }
        }
        return watermark;
    }

    private popNewestAbove(watermark: number): {
        item: any;
        isLocal: boolean;
    } | null {
        let bestTs = -Infinity;
        let bestSource: SourceState | 'local' | null = null;

        if (this.localBuffer.length > 0) {
            const ts = getActivityTimestamp(this.localBuffer[0]);
            if (ts >= watermark && ts > bestTs) {
                bestTs = ts;
                bestSource = 'local';
            }
        }

        for (const source of this.sources) {
            if (source.buffer.length === 0) continue;
            const ts = getActivityTimestamp(source.buffer[0]);
            if (ts >= watermark && ts > bestTs) {
                bestTs = ts;
                bestSource = source;
            }
        }

        if (bestSource === null) return null;
        if (bestSource === 'local') {
            return { item: this.localBuffer.shift(), isLocal: true };
        }
        return { item: bestSource.buffer.shift(), isLocal: false };
    }

    /**
     * Loads and emits the next page of merged activity items.
     * When `filterFn` is provided, counts only items passing the filter toward
     * `targetCount` and refills empty sources up to `maxFetchRounds` times.
     */
    public async loadNextPage(
        filterFn?: (items: any[]) => any[],
        targetCount = this.pageSize
    ): Promise<any[]> {
        // Retry any sources that failed on an earlier scroll attempt.
        for (const source of this.sources) {
            source.failed = false;
            source.lastError = undefined;
        }

        let emittedMatching = 0;
        let fetchRounds = 0;

        while (emittedMatching < targetCount) {
            const fetched = await this.fetchEmptySources();
            if (fetched) {
                fetchRounds++;
            }

            const watermark = this.getWatermark();
            const batch: any[] = [];

            while (emittedMatching < targetCount) {
                const popped = this.popNewestAbove(watermark);
                if (!popped) break;
                batch.push(popped.item);
                if (popped.isLocal) {
                    this.emittedLocalKeys.add(popped.item);
                }
                if (!filterFn) {
                    emittedMatching++;
                } else if (filterFn([popped.item]).length > 0) {
                    emittedMatching++;
                }
            }

            if (batch.length > 0) {
                this.emitted = mergeNewestFirst(this.emitted, batch);
            }

            const hasRefillableSource = this.sources.some(
                (source) =>
                    source.hasMore &&
                    !source.failed &&
                    source.buffer.length === 0
            );
            if (!hasRefillableSource || fetchRounds >= this.maxFetchRounds) {
                break;
            }
        }

        return this.emitted;
    }

    /**
     * Drains all remaining pages in chunks of `maxPagesPerChunk` (used for CSV
     * export). Rejects if any source fails. When a chunk finishes with more
     * records remaining, invokes `onLimitReached(fetchedCount)` so the caller
     * can continue loading, save a partial export, or cancel. If no callback
     * is provided, throws `ActivityExportLimitError`.
     */
    public async drainForExport({
        maxPagesPerChunk = MAX_DRAIN_PAGES,
        onLimitReached
    }: {
        maxPagesPerChunk?: number;
        onLimitReached?: OnActivityExportLimitReached;
    } = {}): Promise<ActivityExportResult> {
        const chunkLimit = Math.max(1, maxPagesPerChunk);
        while (true) {
            let pages = 0;
            while (
                this.hasMore &&
                !this.hasRetryableError &&
                pages < chunkLimit
            ) {
                const before = this.emitted.length;
                await this.loadNextPage(undefined, this.pageSize);
                pages++;
                if (this.hasRetryableError) {
                    break;
                }
                if (this.emitted.length === before && !this.hasMore) {
                    break;
                }
            }
            if (this.hasRetryableError) {
                const failedSource = this.sources.find(
                    (source) => source.failed && source.hasMore
                );
                const cause = failedSource?.lastError;
                if (cause instanceof Error) {
                    throw cause;
                }
                throw new Error(
                    `Failed to fetch ${failedSource?.name || 'activity'} page`
                );
            }
            if (!this.hasMore) {
                return {
                    items: this.emitted,
                    truncated: false,
                    cancelled: false
                };
            }
            if (!onLimitReached) {
                throw new ActivityExportLimitError(chunkLimit);
            }
            const action = await onLimitReached(this.emitted.length);
            if (action === 'continue') {
                continue;
            }
            if (action === 'partial') {
                return {
                    items: this.emitted,
                    truncated: true,
                    cancelled: false
                };
            }
            return {
                items: [],
                truncated: true,
                cancelled: true
            };
        }
    }

    /**
     * Drains all remaining pages across all sources (used for CSV export).
     * Rejects if any source fails or if the defensive page limit is reached
     * while more records remain, so exports never silently truncate.
     */
    public async drainAll(maxPages = MAX_DRAIN_PAGES): Promise<any[]> {
        const result = await this.drainForExport({
            maxPagesPerChunk: maxPages
        });
        return result.items;
    }

    /**
     * Returns true if any item in `items` has a dedupe key already recorded by
     * this pager (whether emitted or still buffered in a source).
     */
    public hasSeenAny(items: any[]): boolean {
        for (const item of items) {
            const key = getActivityDedupeKey(item);
            if (key && this.seenKeys.has(key)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Merges fresh head items (for example from a live LNC subscription) into
     * the emitted list without discarding older loaded pages or cursors, while
     * reconciling any matching entries still waiting in source buffers.
     */
    public mergeFreshItems(freshItems: any[]): any[] {
        const emittedByKey = new Map<string, number>();
        this.emitted.forEach((item, index) => {
            const key = getActivityDedupeKey(item);
            if (key) emittedByKey.set(key, index);
        });

        const bufferedByKey = new Map<
            string,
            { source: SourceState; index: number }
        >();
        for (const source of this.sources) {
            source.buffer.forEach((item, index) => {
                const key = getActivityDedupeKey(item);
                if (key && !bufferedByKey.has(key)) {
                    bufferedByKey.set(key, { source, index });
                }
            });
        }

        const watermark = this.getWatermark();
        const emittedCutoff =
            this.emitted.length > 0
                ? Math.max(
                      watermark,
                      getActivityTimestamp(
                          this.emitted[this.emitted.length - 1]
                      )
                  )
                : watermark;
        const touchedSources = new Set<SourceState>();

        const updated = this.emitted.slice();
        for (const item of freshItems) {
            const key = getActivityDedupeKey(item);
            if (key && emittedByKey.has(key)) {
                updated[emittedByKey.get(key)!] = item;
                if (bufferedByKey.has(key)) {
                    const entry = bufferedByKey.get(key)!;
                    entry.source.buffer[entry.index] = REMOVED_BUFFER_ITEM;
                    touchedSources.add(entry.source);
                    bufferedByKey.delete(key);
                }
            } else if (key && bufferedByKey.has(key)) {
                const entry = bufferedByKey.get(key)!;
                touchedSources.add(entry.source);
                if (getActivityTimestamp(item) >= emittedCutoff) {
                    entry.source.buffer[entry.index] = REMOVED_BUFFER_ITEM;
                    bufferedByKey.delete(key);
                    emittedByKey.set(key, updated.length);
                    updated.push(item);
                } else {
                    entry.source.buffer[entry.index] = item;
                }
            } else {
                if (key) {
                    this.seenKeys.add(key);
                    emittedByKey.set(key, updated.length);
                }
                updated.push(item);
            }
        }

        for (const source of touchedSources) {
            source.buffer = sortNewestFirst(
                source.buffer.filter((entry) => entry !== REMOVED_BUFFER_ITEM)
            );
        }

        this.emitted = sortNewestFirst(updated);
        return this.emitted;
    }

    /**
     * Replaces local items (swaps, splices, Cashu, LSP orders) while keeping
     * all already-loaded remote items and cursors intact.
     */
    public replaceLocalItems(newLocalItems: any[]): any[] {
        const remoteEmitted = this.emitted.filter(
            (item) => !this.emittedLocalKeys.has(item)
        );
        this.emittedLocalKeys.clear();

        const sortedLocal = sortNewestFirst(newLocalItems);
        const watermark = this.getWatermark();
        const emittedLocal: any[] = [];
        const bufferedLocal: any[] = [];

        for (const item of sortedLocal) {
            if (
                !this.hasMore ||
                getActivityTimestamp(item) >= watermark ||
                remoteEmitted.length === 0
            ) {
                emittedLocal.push(item);
                this.emittedLocalKeys.add(item);
            } else {
                bufferedLocal.push(item);
            }
        }

        this.localBuffer = bufferedLocal;
        this.emitted = sortNewestFirst(remoteEmitted.concat(emittedLocal));
        return this.emitted;
    }
}
