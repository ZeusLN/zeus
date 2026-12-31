import BigNumber from 'bignumber.js';

import Payment from '../models/Payment';
import Invoice from '../models/Invoice';
import type { ActivityItem } from '../stores/ActivityStore';
import {
    LndCreationDateRange,
    LndInvoiceListParams,
    LndPaymentListParams
} from './LndUtils';

export type ActivitySummaryInterval = 'hour' | 'day' | 'month' | 'year';

export type ActivitySummaryGroupBy =
    | 'memo'
    | 'destination'
    | 'memo_and_destination';

export type ActivitySummaryDirection = 'sent' | 'received';

export interface ActivitySummaryConfig {
    interval: ActivitySummaryInterval;
    groupBy: ActivitySummaryGroupBy;
    minimumAmount?: number;
    maximumAmount?: number;
    showAlongsideNormal: boolean;
}

export interface ActivitySummaryItem {
    model: 'ActivitySummary';
    id: string;
    direction: ActivitySummaryDirection;
    interval: ActivitySummaryInterval;
    bucketKey: string;
    bucketStart: number;
    bucketEnd: number;
    bucketLabel: string;
    memo?: string;
    destination?: string;
    count: number;
    totalAmountSats: number;
    signedAmountSats: number;
    totalFeeSats: number;
    getTimestamp: number;
    items: ActivityItem[];
}

export type ActivityListRow = ActivityItem | ActivitySummaryItem;

export type ActivitySummaryIncompleteReason =
    | 'cancelled'
    | 'page_limit'
    | 'partial_backend'
    | 'error';

export interface ActivitySummaryProgress {
    pagesLoaded: number;
    paymentsLoaded: number;
    invoicesLoaded: number;
}

export interface PaginatedLndFetchResult<TPayment = any, TInvoice = any> {
    payments: TPayment[];
    invoices: TInvoice[];
    pagesLoaded: number;
    isIncomplete: boolean;
    incompleteReason?: ActivitySummaryIncompleteReason;
}

export const DEFAULT_SUMMARY_PAGE_SIZE = 500;
export const DEFAULT_SUMMARY_MAX_PAGES = 20;

export const isActivitySummaryItem = (
    item: unknown
): item is ActivitySummaryItem =>
    !!item &&
    typeof item === 'object' &&
    (item as ActivitySummaryItem).model === 'ActivitySummary';

const pad2 = (n: number): string => (n < 10 ? `0${n}` : String(n));

const normalizeTimestampSeconds = (
    raw: string | number | undefined
): number | null => {
    if (raw === undefined || raw === null || raw === '') return null;
    const numeric = Number(raw);
    if (!Number.isFinite(numeric) || numeric <= 0) return null;
    // Handle millisecond timestamps if any backend returns them
    return numeric > 1e12 ? Math.floor(numeric / 1000) : Math.floor(numeric);
};

export interface IntervalBucket {
    key: string;
    label: string;
    start: number;
    end: number;
}

export const getIntervalBucket = (
    timestampSec: number,
    interval: ActivitySummaryInterval
): IntervalBucket => {
    const d = new Date(timestampSec * 1000);
    const year = d.getFullYear();
    const month = d.getMonth();
    const day = d.getDate();
    const hour = d.getHours();

    if (interval === 'hour') {
        const startDate = new Date(year, month, day, hour, 0, 0, 0);
        const endDate = new Date(year, month, day, hour + 1, 0, 0, 0);
        const label = `${year}-${pad2(month + 1)}-${pad2(day)} ${pad2(
            hour
        )}:00`;
        return {
            key: label,
            label,
            start: Math.floor(startDate.getTime() / 1000),
            end: Math.floor(endDate.getTime() / 1000) - 1
        };
    }

    if (interval === 'day') {
        const startDate = new Date(year, month, day, 0, 0, 0, 0);
        const endDate = new Date(year, month, day + 1, 0, 0, 0, 0);
        const label = `${year}-${pad2(month + 1)}-${pad2(day)}`;
        return {
            key: label,
            label,
            start: Math.floor(startDate.getTime() / 1000),
            end: Math.floor(endDate.getTime() / 1000) - 1
        };
    }

    if (interval === 'month') {
        const startDate = new Date(year, month, 1, 0, 0, 0, 0);
        const endDate = new Date(year, month + 1, 1, 0, 0, 0, 0);
        const label = `${year}-${pad2(month + 1)}`;
        return {
            key: label,
            label,
            start: Math.floor(startDate.getTime() / 1000),
            end: Math.floor(endDate.getTime() / 1000) - 1
        };
    }

    const startDate = new Date(year, 0, 1, 0, 0, 0, 0);
    const endDate = new Date(year + 1, 0, 1, 0, 0, 0, 0);
    const label = String(year);
    return {
        key: label,
        label,
        start: Math.floor(startDate.getTime() / 1000),
        end: Math.floor(endDate.getTime() / 1000) - 1
    };
};

export const getActivityItemMemo = (item: ActivityItem): string | undefined => {
    const raw =
        (item as Payment | Invoice).getKeysendMessageOrMemo ??
        (item as Payment | Invoice).getMemo;
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim();
    return trimmed.length > 0 ? trimmed : undefined;
};

export const getActivityItemDestination = (
    item: ActivityItem
): string | undefined => {
    if (item instanceof Payment) {
        const dest = item.getDestination;
        if (typeof dest === 'string' && dest.trim().length > 0) {
            return dest.trim().toLowerCase();
        }
    }
    return undefined;
};

export const formatDestinationPubkey = (pubkey?: string): string => {
    if (!pubkey) return '';
    if (pubkey.length <= 16) return pubkey;
    return `${pubkey.slice(0, 8)}...${pubkey.slice(-6)}`;
};

const getItemAmountSats = (item: Payment | Invoice): BigNumber | null => {
    const raw = item.getAmount;
    if (raw === undefined || raw === null || raw === '') return null;
    const bn = new BigNumber(raw);
    if (!bn.isFinite()) return null;
    return bn.abs();
};

const getPaymentFeeSats = (item: Payment): BigNumber => {
    const raw = item.getFee;
    if (raw === undefined || raw === null || raw === '') {
        return new BigNumber(0);
    }
    const bn = new BigNumber(raw);
    return bn.isFinite() && bn.isGreaterThan(0) ? bn : new BigNumber(0);
};

const isEligibleForSummary = (
    item: ActivityItem
):
    | {
          eligible: true;
          direction: ActivitySummaryDirection;
          amount: BigNumber;
          timestamp: number;
      }
    | { eligible: false } => {
    if (item instanceof Payment) {
        if (item.isFailed || item.isInTransit) return { eligible: false };
        const amount = getItemAmountSats(item);
        const timestamp = normalizeTimestampSeconds(item.getTimestamp);
        if (!amount || timestamp === null) return { eligible: false };
        return { eligible: true, direction: 'sent', amount, timestamp };
    }

    if (item instanceof Invoice) {
        if (!item.isPaid) return { eligible: false };
        const amount = getItemAmountSats(item);
        const timestamp = normalizeTimestampSeconds(item.getTimestamp);
        if (!amount || timestamp === null) return { eligible: false };
        return { eligible: true, direction: 'received', amount, timestamp };
    }

    return { eligible: false };
};

const matchesAmountRange = (
    amount: BigNumber,
    minimumAmount?: number,
    maximumAmount?: number
): boolean => {
    if (
        minimumAmount !== undefined &&
        Number.isFinite(minimumAmount) &&
        amount.isLessThan(minimumAmount)
    ) {
        return false;
    }
    if (
        maximumAmount !== undefined &&
        Number.isFinite(maximumAmount) &&
        amount.isGreaterThan(maximumAmount)
    ) {
        return false;
    }
    return true;
};

const buildGroupKey = (
    groupBy: ActivitySummaryGroupBy,
    memo?: string,
    destination?: string
): string => {
    const memoKey = memo ? memo.toLowerCase() : '';
    const destKey = destination || '';
    if (groupBy === 'memo') return `m:${memoKey}`;
    if (groupBy === 'destination') return `d:${destKey}`;
    return `m:${memoKey}|d:${destKey}`;
};

export interface SummarizeActivitiesResult {
    summaries: ActivitySummaryItem[];
    summarizedItems: Set<ActivityItem>;
}

export const summarizeActivities = (
    items: ActivityItem[],
    config: Pick<
        ActivitySummaryConfig,
        'interval' | 'groupBy' | 'minimumAmount' | 'maximumAmount'
    >
): SummarizeActivitiesResult => {
    const groups = new Map<
        string,
        {
            direction: ActivitySummaryDirection;
            bucket: IntervalBucket;
            memo?: string;
            destination?: string;
            totalAmount: BigNumber;
            totalFee: BigNumber;
            latestTimestamp: number;
            items: Array<{ item: ActivityItem; timestamp: number }>;
        }
    >();

    const summarizedItems = new Set<ActivityItem>();

    for (const item of items) {
        const eligibility = isEligibleForSummary(item);
        if (!eligibility.eligible) continue;

        if (
            !matchesAmountRange(
                eligibility.amount,
                config.minimumAmount,
                config.maximumAmount
            )
        ) {
            continue;
        }

        const bucket = getIntervalBucket(
            eligibility.timestamp,
            config.interval
        );
        const memo = getActivityItemMemo(item);
        const destination = getActivityItemDestination(item);
        const groupKey = buildGroupKey(config.groupBy, memo, destination);
        const id = `${eligibility.direction}|${config.interval}|${bucket.key}|${groupKey}`;

        summarizedItems.add(item);

        const fee =
            item instanceof Payment
                ? getPaymentFeeSats(item)
                : new BigNumber(0);

        const existing = groups.get(id);
        if (existing) {
            existing.totalAmount = existing.totalAmount.plus(
                eligibility.amount
            );
            existing.totalFee = existing.totalFee.plus(fee);
            if (eligibility.timestamp > existing.latestTimestamp) {
                existing.latestTimestamp = eligibility.timestamp;
            }
            if (config.groupBy !== 'destination' && !existing.memo && memo) {
                existing.memo = memo;
            }
            if (
                config.groupBy !== 'memo' &&
                !existing.destination &&
                destination
            ) {
                existing.destination = destination;
            }
            existing.items.push({ item, timestamp: eligibility.timestamp });
        } else {
            groups.set(id, {
                direction: eligibility.direction,
                bucket,
                memo: config.groupBy === 'destination' ? undefined : memo,
                destination:
                    config.groupBy === 'memo' ? undefined : destination,
                totalAmount: eligibility.amount,
                totalFee: fee,
                latestTimestamp: eligibility.timestamp,
                items: [{ item, timestamp: eligibility.timestamp }]
            });
        }
    }

    const summaries: ActivitySummaryItem[] = [];
    for (const [id, group] of groups.entries()) {
        group.items.sort((a, b) => b.timestamp - a.timestamp);
        const totalAmountSats = group.totalAmount.toNumber();
        const signedAmountSats =
            group.direction === 'sent' ? -totalAmountSats : totalAmountSats;

        summaries.push({
            model: 'ActivitySummary',
            id,
            direction: group.direction,
            interval: config.interval,
            bucketKey: group.bucket.key,
            bucketStart: group.bucket.start,
            bucketEnd: group.bucket.end,
            bucketLabel: group.bucket.label,
            memo: group.memo,
            destination: group.destination,
            count: group.items.length,
            totalAmountSats,
            signedAmountSats,
            totalFeeSats: group.totalFee.toNumber(),
            getTimestamp: group.latestTimestamp,
            items: group.items.map((entry) => entry.item)
        });
    }

    summaries.sort((a, b) => {
        if (b.getTimestamp !== a.getTimestamp) {
            return b.getTimestamp - a.getTimestamp;
        }
        return a.id.localeCompare(b.id);
    });

    return { summaries, summarizedItems };
};

const getRowTimestamp = (row: ActivityListRow): number => {
    if (isActivitySummaryItem(row)) return row.getTimestamp;
    return normalizeTimestampSeconds((row as any).getTimestamp) ?? 0;
};

export interface MergedActivityResult {
    rows: ActivityListRow[];
    summaries: ActivitySummaryItem[];
    summarizedCount: number;
}

export const mergeSummariesWithActivity = (
    items: ActivityItem[],
    config: ActivitySummaryConfig
): MergedActivityResult => {
    const { summaries, summarizedItems } = summarizeActivities(items, config);

    if (!config.showAlongsideNormal) {
        return {
            rows: summaries,
            summaries,
            summarizedCount: summarizedItems.size
        };
    }

    const remaining = items.filter((item) => !summarizedItems.has(item));
    const rows: ActivityListRow[] = [...summaries, ...remaining].sort(
        (a, b) => getRowTimestamp(b) - getRowTimestamp(a)
    );

    return {
        rows,
        summaries,
        summarizedCount: summarizedItems.size
    };
};

const getRawPaymentKey = (payment: any): string | undefined => {
    if (payment?.payment_hash) return `h:${String(payment.payment_hash)}`;
    if (
        payment?.payment_index !== undefined &&
        payment?.payment_index !== null
    ) {
        return `i:${String(payment.payment_index)}`;
    }
    if (
        payment?.creation_index !== undefined &&
        payment?.creation_index !== null
    ) {
        return `c:${String(payment.creation_index)}`;
    }
    return undefined;
};

const getRawInvoiceKey = (invoice: any): string | undefined => {
    if (typeof invoice?.r_hash === 'string' && invoice.r_hash.length > 0) {
        return `h:${invoice.r_hash}`;
    }
    if (invoice?.payment_hash) return `p:${String(invoice.payment_hash)}`;
    if (invoice?.add_index !== undefined && invoice?.add_index !== null) {
        return `a:${String(invoice.add_index)}`;
    }
    return undefined;
};

const parseOffset = (value: unknown): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const num = Number(value);
    return Number.isFinite(num) && num >= 0 ? num : null;
};

export interface FetchPaginatedLndOptions {
    includePayments: boolean;
    includeInvoices: boolean;
    paymentDateRange?: LndCreationDateRange;
    invoiceDateRange?: LndCreationDateRange;
    pageSize?: number;
    maxPages?: number;
    fetchPaymentsPage: (params: LndPaymentListParams) => Promise<{
        payments?: any[];
        first_index_offset?: string | number;
    }>;
    fetchInvoicesPage: (params: LndInvoiceListParams) => Promise<{
        invoices?: any[];
        first_index_offset?: string | number;
    }>;
    isCancelled?: () => boolean;
    onProgress?: (progress: ActivitySummaryProgress) => void;
}

export const fetchPaginatedLndActivity = async (
    options: FetchPaginatedLndOptions
): Promise<PaginatedLndFetchResult> => {
    const pageSize = options.pageSize ?? DEFAULT_SUMMARY_PAGE_SIZE;
    const maxPages = options.maxPages ?? DEFAULT_SUMMARY_MAX_PAGES;
    const isCancelled = options.isCancelled ?? (() => false);

    const payments: any[] = [];
    const seenPayments = new Set<string>();
    const invoices: any[] = [];
    const seenInvoices = new Set<string>();

    let pagesLoaded = 0;
    let isIncomplete = false;
    let incompleteReason: ActivitySummaryIncompleteReason | undefined;

    const emitProgress = () => {
        options.onProgress?.({
            pagesLoaded,
            paymentsLoaded: payments.length,
            invoicesLoaded: invoices.length
        });
    };

    if (options.includePayments) {
        let nextOffset: number | undefined;
        let paymentPages = 0;

        while (true) {
            if (isCancelled()) {
                isIncomplete = true;
                incompleteReason = 'cancelled';
                break;
            }
            if (paymentPages >= maxPages) {
                isIncomplete = true;
                incompleteReason = 'page_limit';
                break;
            }

            const response = await options.fetchPaymentsPage({
                ...(options.paymentDateRange || {}),
                maxPayments: pageSize,
                reversed: true,
                ...(nextOffset !== undefined ? { indexOffset: nextOffset } : {})
            });

            pagesLoaded++;
            paymentPages++;

            const pageItems = Array.isArray(response?.payments)
                ? response.payments
                : [];
            for (const item of pageItems) {
                const key = getRawPaymentKey(item);
                if (key) {
                    if (seenPayments.has(key)) continue;
                    seenPayments.add(key);
                }
                payments.push(item);
            }

            emitProgress();

            const firstOffset = parseOffset(response?.first_index_offset);
            if (
                pageItems.length < pageSize ||
                firstOffset === null ||
                firstOffset <= 1 ||
                (nextOffset !== undefined && firstOffset >= nextOffset)
            ) {
                break;
            }

            nextOffset = firstOffset;
        }
    }

    if (options.includeInvoices && !isCancelled()) {
        let nextOffset: number | undefined;
        let invoicePages = 0;

        while (true) {
            if (isCancelled()) {
                isIncomplete = true;
                incompleteReason = 'cancelled';
                break;
            }
            if (invoicePages >= maxPages) {
                isIncomplete = true;
                incompleteReason = incompleteReason ?? 'page_limit';
                break;
            }

            const response = await options.fetchInvoicesPage({
                ...(options.invoiceDateRange || {}),
                limit: pageSize,
                reversed: true,
                ...(nextOffset !== undefined ? { indexOffset: nextOffset } : {})
            });

            pagesLoaded++;
            invoicePages++;

            const pageItems = Array.isArray(response?.invoices)
                ? response.invoices
                : [];
            for (const item of pageItems) {
                const key = getRawInvoiceKey(item);
                if (key) {
                    if (seenInvoices.has(key)) continue;
                    seenInvoices.add(key);
                }
                invoices.push(item);
            }

            emitProgress();

            const firstOffset = parseOffset(response?.first_index_offset);
            if (
                pageItems.length < pageSize ||
                firstOffset === null ||
                firstOffset <= 1 ||
                (nextOffset !== undefined && firstOffset >= nextOffset)
            ) {
                break;
            }

            nextOffset = firstOffset;
        }
    } else if (options.includeInvoices && isCancelled()) {
        isIncomplete = true;
        incompleteReason = 'cancelled';
    }

    return {
        payments,
        invoices,
        pagesLoaded,
        isIncomplete,
        incompleteReason
    };
};
