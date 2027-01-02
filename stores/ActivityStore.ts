import { action, computed, observable, reaction, runInAction } from 'mobx';
import isEqual from 'lodash/isEqual';

// LN
import Payment from './../models/Payment';
import Invoice from './../models/Invoice';

import Swap, { SwapState } from './../models/Swap';

//on-chain
import Transaction from './../models/Transaction';
import Splice from './../models/Splice';

// ecash
import CashuInvoice from './../models/CashuInvoice';
import CashuPayment from './../models/CashuPayment';
import CashuToken from './../models/CashuToken';

import { LSPActivity, LSPOrderState } from './../models/LSP';

import SettingsStore from './SettingsStore';
import PaymentsStore from './PaymentsStore';
import InvoicesStore from './InvoicesStore';
import TransactionsStore from './TransactionsStore';
import CashuStore from './CashuStore';
import SwapStore from './SwapStore';
import SpliceStore from './SpliceStore';
import NodeInfoStore from './NodeInfoStore';

import BackendUtils from './../utils/BackendUtils';
import {
    getSupportedActivityFilters,
    neutralizeUnsupportedFilters
} from '../utils/ActivityFilterSupportUtils';
import ActivityFilterUtils from '../utils/ActivityFilterUtils';
import {
    ACTIVITY_PAGE_SIZE,
    ActivityExportResult,
    ActivityPager,
    getNextLndIndexCursor,
    getNextLndTransactionCursor,
    getNextOffsetCursor,
    OnActivityExportLimitReached,
    PagedSourceConfig
} from '../utils/ActivityPagingUtils';
import DateTimeUtils from '../utils/DateTimeUtils';
import {
    getLndCreationDateRange,
    getLndInvoiceCreationDateRange
} from '../utils/LndUtils';
import {
    NEWEST_CONFIRMED,
    UNCONFIRMED
} from '../utils/OnchainTransactionUtils';

import Storage from '../storage';

import { LSPS_ORDERS_KEY } from './LSPStore';

export const LEGACY_ACTIVITY_FILTERS_KEY = 'zeus-activity-filters';
export const ACTIVITY_FILTERS_KEY = 'zeus-activity-filters-v2';

// items shown by activity previews such as the home view
export const RECENT_ACTIVITY_COUNT = 4;
// newest items fetched per source for a preview; the headroom covers
// items hidden from the preview, such as failed payments and expired
// requests
export const RECENT_ACTIVITY_FETCH_LIMIT = 50;

export const SERVICES_CONFIG = {
    swaps: 'swapFilter',
    lsps1: 'lsps1State',
    lsps7: 'lsps7State'
};

const createSwapStateRecord = (
    initialValue: boolean
): Record<SwapState, boolean> => {
    return Object.values(SwapState).reduce((acc, state) => {
        acc[state] = initialValue;
        return acc;
    }, {} as Record<SwapState, boolean>);
};

type RemoteActivitySource = 'payments' | 'invoices' | 'transactions';

const MAX_PAGER_RELOAD_ATTEMPTS = 3;

type ActivityItem =
    | Invoice
    | Payment
    | Transaction
    | CashuInvoice
    | CashuPayment
    | CashuToken
    | Swap
    | Splice
    | LSPActivity;

const hasPastExpiresAt = (expiresAt: unknown): boolean => {
    if (expiresAt === null || expiresAt === undefined || expiresAt === '') {
        return false;
    }
    const seconds = Number(expiresAt);
    return (
        Number.isFinite(seconds) && seconds > 0 && seconds * 1000 <= Date.now()
    );
};

const isExpiredRequest = (item: ActivityItem): boolean => {
    if (item instanceof Invoice) {
        if (item.isPaid) return false;
        if (item.isExpiredNow()) return true;
        if (
            (typeof item.status === 'string' &&
                item.status.toLowerCase() === 'expired') ||
            (typeof item.state === 'string' &&
                item.state.toLowerCase() === 'expired')
        ) {
            return true;
        }
        return hasPastExpiresAt(item.expires_at);
    }
    if (item instanceof CashuInvoice) {
        return !item.isPaid && item.isExpired;
    }
    return false;
};

export interface Filter {
    [index: string]: any;
    lightning: boolean;
    onChain: boolean;
    cashu: boolean;
    splices: boolean;
    sent: boolean;
    swaps: boolean;
    submarine: boolean;
    reverse: boolean;
    lsps1: boolean;
    lsps7: boolean;
    received: boolean;
    unpaid: boolean;
    inTransit: boolean;
    isFailed: boolean;
    unconfirmed: boolean;
    zeusPay: boolean;
    keysend: boolean;
    circularRebalance: boolean;
    minimumAmount: number;
    maximumAmount?: number;
    startDate?: Date;
    endDate?: Date;
    memo: string;
    swapFilter: {
        submarine: Record<SwapState, boolean>;
        reverse: Record<SwapState, boolean>;
    };
    lsps1State: Record<LSPOrderState, boolean>;
    lsps7State: Record<LSPOrderState, boolean>;
}

export const DEFAULT_FILTERS = {
    lightning: true,
    onChain: true,
    cashu: true,
    splices: true,
    sent: true,
    swaps: true,
    submarine: true,
    reverse: true,
    lsps1: true,
    lsps7: true,
    received: true,
    unpaid: true,
    inTransit: false,
    isFailed: false,
    unconfirmed: true,
    standardInvoices: true,
    ampInvoices: true,
    zeusPay: true,
    keysend: true,
    circularRebalance: true,
    minimumAmount: 0,
    maximumAmount: undefined,
    startDate: undefined,
    endDate: undefined,
    memo: '',
    swapFilter: {
        submarine: createSwapStateRecord(true),
        reverse: createSwapStateRecord(true)
    },
    lsps1State: {
        [LSPOrderState.CREATED]: true,
        [LSPOrderState.COMPLETED]: true,
        [LSPOrderState.FAILED]: true
    },
    lsps7State: {
        [LSPOrderState.CREATED]: true,
        [LSPOrderState.COMPLETED]: true,
        [LSPOrderState.FAILED]: true
    }
};

export default class ActivityStore {
    @observable public error = false;
    @observable public activity: Array<ActivityItem> = [];
    @observable public filteredActivity: Array<ActivityItem> = [];
    @observable public loadingMore = false;
    @observable public hasMore = false;
    @observable public loadMoreError = false;
    @observable public recentActivity: Array<ActivityItem> = [];
    @observable public recentActivityLoading = false;
    @observable public recentActivityError = false;
    private recentActivityRequest = 0;

    // The filtered activity as listed: a splice's row stands in for its own on-chain transaction.
    // Exports take `filteredActivity`, which keeps the transaction and its fee.
    @computed public get displayedActivity(): Array<ActivityItem> {
        return ActivityFilterUtils.hideTransactionsShownAsSplices(
            this.filteredActivity
        );
    }
    @observable public filters: Filter = DEFAULT_FILTERS;
    settingsStore: SettingsStore;
    paymentsStore: PaymentsStore;
    invoicesStore: InvoicesStore;
    transactionsStore: TransactionsStore;
    cashuStore: CashuStore;
    swapStore: SwapStore;
    spliceStore: SpliceStore;
    nodeInfoStore: NodeInfoStore;
    private activityPayments?: Array<Payment | any>;
    private activityInvoices?: Array<Invoice>;
    private pager?: ActivityPager;
    private activeSessionId = 0;
    private headRefreshSeq = 0;
    private pagerReloadSeq = 0;
    private sourceRefreshSeq: Record<RemoteActivitySource, number> = {
        payments: 0,
        invoices: 0,
        transactions: 0
    };
    private loadedFilters?: Filter;

    private loadsInFlight = 0;
    private spliceRebuildSeq = 0;
    private spliceRebuildSkipped = false;

    constructor(
        settingsStore: SettingsStore,
        paymentsStore: PaymentsStore,
        invoicesStore: InvoicesStore,
        transactionsStore: TransactionsStore,
        cashuStore: CashuStore,
        swapStore: SwapStore,
        spliceStore: SpliceStore,
        nodeInfoStore: NodeInfoStore
    ) {
        this.settingsStore = settingsStore;
        this.paymentsStore = paymentsStore;
        this.transactionsStore = transactionsStore;
        this.invoicesStore = invoicesStore;
        this.cashuStore = cashuStore;
        this.swapStore = swapStore;
        this.spliceStore = spliceStore;
        this.nodeInfoStore = nodeInfoStore;

        // A splice the peer starts, and every lock, change the list while
        // Activity may be open
        reaction(
            () => this.spliceStore.splices,
            () => this.rebuildForSplices()
        );
    }

    private rebuildForSplices = async () => {
        // a load in flight lists the splices as they are when it finishes
        if (this.loadsInFlight > 0) {
            this.spliceRebuildSkipped = true;
            return;
        }
        const seq = ++this.spliceRebuildSeq;
        const activity = this.pager
            ? this.pager.replaceLocalItems(
                  ActivityFilterUtils.filterActivities(
                      await this.getLocalActivityItems(),
                      this.loadedFilters || this.getEffectiveFilters()
                  )
              )
            : await this.getSortedActivity();
        if (seq !== this.spliceRebuildSeq || this.loadsInFlight > 0) return;
        runInAction(() => {
            this.activity = activity;
        });
        await this.setFilters(
            this.filters,
            this.settingsStore.settings?.locale
        );
    };

    public resetFilters = async () => {
        this.filters = DEFAULT_FILTERS;
        await Storage.setItem(ACTIVITY_FILTERS_KEY, this.filters);
        this.setFilters(this.filters);
    };

    public setFiltersPos = async () => {
        this.filters = {
            lightning: true,
            onChain: true,
            cashu: true,
            splices: true,
            swaps: true,
            submarine: true,
            reverse: true,
            lsps1: true,
            lsps7: true,
            sent: false,
            received: true,
            unpaid: false,
            inTransit: false,
            isFailed: false,
            unconfirmed: true,
            zeusPay: true,
            keysend: true,
            circularRebalance: true,
            minimumAmount: 0,
            maximumAmount: undefined,
            startDate: undefined,
            endDate: undefined,
            memo: '',
            swapFilter: { ...DEFAULT_FILTERS.swapFilter },
            lsps1State: { ...DEFAULT_FILTERS.lsps1State },
            lsps7State: { ...DEFAULT_FILTERS.lsps7State }
        };
        await Storage.setItem(ACTIVITY_FILTERS_KEY, this.filters);
    };

    @action
    public setAmountFilter = (filter: any) => {
        this.filters.minimumAmount = filter;
        this.setFilters(this.filters);
    };

    @action
    public setKeysendFilter = (filter: any) => {
        this.filters.keysend = filter;
        this.setFilters(this.filters);
    };

    @action
    public setMaximumAmountFilter = (filter: any) => {
        this.filters.maximumAmount = filter;
        this.setFilters(this.filters);
    };

    @action
    public setStartDateFilter = (filter: any) => {
        this.filters.startDate = filter;
        this.setFilters(this.filters);
    };

    @action
    public setEndDateFilter = (filter: any) => {
        this.filters.endDate = filter;
        this.setFilters(this.filters);
    };

    @action
    public clearStartDateFilter = () => {
        this.filters.startDate = undefined;
        this.setFilters(this.filters);
    };

    @action
    public clearEndDateFilter = () => {
        this.filters.endDate = undefined;
        this.setFilters(this.filters);
    };

    @action
    public setMemoFilter = (filter: any) => {
        this.filters.memo = filter;
        this.setFilters(this.filters);
    };

    private async getLSPOrders(): Promise<any[]> {
        try {
            const responseArrayString = await Storage.getItem(LSPS_ORDERS_KEY);
            if (!responseArrayString) return [];

            const responseArray = JSON.parse(responseArrayString);
            const decodedResponses = responseArray.map((res: string) =>
                JSON.parse(res)
            );

            const currentNodeId = this.nodeInfoStore.nodeInfo.nodeId;
            const selectedOrders = decodedResponses.filter(
                (res: any) => res.clientPubkey === currentNodeId
            );

            return selectedOrders.map((res: any) => {
                const orderData = res?.order?.result || res?.order;
                const createdAt = orderData?.created_at;
                const timestamp = createdAt
                    ? new Date(createdAt).getTime() / 1000
                    : 0;

                if (res.service === 'LSPS7') {
                    const payment = orderData?.payment;
                    const fee =
                        payment?.bolt11?.order_total_sat ||
                        payment?.fee_total_sat ||
                        0;
                    return {
                        model: 'LSPS7Order',
                        id: orderData?.order_id,
                        state: orderData?.order_state,
                        getAmount: Number(fee),
                        getTimestamp: timestamp,
                        getDate: new Date(createdAt),
                        getDisplayTimeShort:
                            DateTimeUtils.listFormattedDateShort(timestamp)
                    };
                }

                return {
                    model: 'LSPS1Order',
                    id: orderData?.order_id,
                    state: orderData?.order_state,
                    getAmount: Number(orderData?.lsp_balance_sat) || 0,
                    getTimestamp: timestamp,
                    getDate: new Date(createdAt),
                    getDisplayTimeShort:
                        DateTimeUtils.listFormattedDateShort(timestamp)
                };
            });
        } catch (error) {
            console.error(
                'Error fetching LSP Orders for activity list:',
                error
            );
            return [];
        }
    }

    @action
    public resetRecentActivity = () => {
        this.recentActivityRequest++;
        this.recentActivity = [];
        this.recentActivityLoading = false;
        this.recentActivityError = false;
    };

    private getLocalActivityItems = async (): Promise<any[]> => {
        const swaps = this.swapStore?.swaps || [];
        const lspOrders = await this.getLSPOrders();
        const splices = (this.spliceStore?.splices || []).map(
            (splice) => new Splice(splice)
        );

        let local: any[] = [...swaps, ...lspOrders, ...splices];

        if (
            BackendUtils.supportsCashuWallet() &&
            this.settingsStore.settings?.ecash?.enableCashu
        ) {
            // CDK transaction history (completed, pending and failed receives)
            local = local.concat(this.cashuStore.cdkInvoices || []);
            local = local.concat(this.cashuStore.payments || []);
            // CDK-recorded melts (settled or in flight) missing from local storage
            local = local.concat(this.cashuStore.cdkPayments || []);

            // Include pending/unpaid Cashu invoices (from local storage)
            const pendingCashuInvoices = this.cashuStore.invoices?.filter(
                (invoice) => !invoice.isPaid
            );
            if (pendingCashuInvoices) {
                local = local.concat(pendingCashuInvoices);
            }

            // Include sent Cashu tokens (received tokens are tracked
            // via CDK transaction history in cdkInvoices above)
            if (this.cashuStore.sentTokens) {
                local = local.concat(this.cashuStore.sentTokens);
            }
            if (this.cashuStore.offlinePendingTokens) {
                local = local.concat(this.cashuStore.offlinePendingTokens);
            }
        }

        return local;
    };

    getSortedActivity = async () =>
        await this.sortActivity({
            payments: this.activityPayments ?? this.paymentsStore.payments,
            invoices: this.activityInvoices ?? this.invoicesStore.invoices,
            transactions: this.transactionsStore.transactions
        });

    private sortActivity = async ({
        payments,
        invoices,
        transactions
    }: {
        payments: any[];
        invoices: any[];
        transactions: any[];
    }) => {
        const activity: any[] = [];
        const local = await this.getLocalActivityItems();

        let additions = payments.concat(invoices).concat(local);

        if (BackendUtils.supportsOnchainSends()) {
            additions = additions.concat(transactions);
        }

        // push payments, txs, invoices to one array
        activity.push.apply(activity, additions);
        // sort activity by timestamp
        const resolvedTuples = await Promise.all(
            activity.map(async (item: any) => {
                let timestamp = item.getTimestamp;
                return [item, timestamp] as const;
            })
        );

        const sortedActivity = resolvedTuples
            .sort((a, b) => b[1] - a[1])
            .map(([item]) => item);

        return sortedActivity;
    };

    // Newest activity across all sources, for previews such as the home
    // view. Fetches a short page per source instead of the full lists and
    // leaves the Activity view's lists and filters untouched.
    public getRecentActivity = async (
        locale?: string,
        count: number = RECENT_ACTIVITY_COUNT
    ) => {
        const request = ++this.recentActivityRequest;
        runInAction(() => {
            this.recentActivityLoading = true;
        });

        try {
            let failed = false;
            const fetchList = async <T>(
                fetch: () => Promise<T[]>
            ): Promise<T[]> => {
                try {
                    return await fetch();
                } catch (e) {
                    failed = true;
                    return [];
                }
            };

            const limit = RECENT_ACTIVITY_FETCH_LIMIT;
            const cashuEnabled =
                Boolean(BackendUtils.supportsCashuWallet()) &&
                Boolean(this.settingsStore.settings?.ecash?.enableCashu);

            const [payments, invoices, transactions] = await Promise.all([
                fetchList(() =>
                    this.paymentsStore.fetchPayments({ maxPayments: limit })
                ),
                fetchList(async () => {
                    const { invoices } = await this.invoicesStore.fetchInvoices(
                        {
                            limit
                        }
                    );
                    return invoices;
                }),
                BackendUtils.supportsOnchainSends()
                    ? fetchList(async () => {
                          const data = await BackendUtils.getTransactions({
                              max_transactions: limit
                          });
                          return (data?.transactions || []).map(
                              (tx: any) => new Transaction(tx)
                          );
                      })
                    : Promise.resolve([]),
                cashuEnabled
                    ? this.cashuStore.loadTransactions().catch(() => {})
                    : Promise.resolve()
            ]);

            const sorted = await this.sortActivity({
                payments,
                invoices,
                transactions
            });
            const filtered = ActivityFilterUtils.filterActivities(
                sorted,
                DEFAULT_FILTERS
            );
            const visible = ActivityFilterUtils.hideTransactionsShownAsSplices(
                filtered
            ).filter((item) => !isExpiredRequest(item));
            const recent = visible.slice(0, count);
            recent.forEach((item) => {
                if (item instanceof Invoice) {
                    item.determineFormattedRemainingTimeUntilExpiry(locale);
                }
            });

            // a newer call has started; its result wins
            if (request !== this.recentActivityRequest) return recent;

            runInAction(() => {
                this.recentActivity = recent;
                this.recentActivityError = failed;
                this.recentActivityLoading = false;
            });
            return recent;
        } catch {
            if (request === this.recentActivityRequest) {
                runInAction(() => {
                    this.recentActivityError = true;
                    this.recentActivityLoading = false;
                });
            }
            return this.recentActivity;
        }
    };

    private canUseActivityPaging = (): boolean =>
        Boolean(BackendUtils.supportsActivityPaging?.()) &&
        typeof this.paymentsStore?.fetchPaymentsPage === 'function' &&
        typeof this.invoicesStore?.fetchInvoices === 'function';

    private getEffectiveFiltersFor = (filters: Filter): Filter =>
        neutralizeUnsupportedFilters(
            filters,
            DEFAULT_FILTERS as Filter,
            getSupportedActivityFilters({
                testnet: !!this.nodeInfoStore.testnet,
                lightningAddressEnabled:
                    !!this.settingsStore.settings?.lightningAddress?.enabled,
                cashuEnabled: !!this.settingsStore.settings?.ecash?.enableCashu
            })
        );

    private createPagerForFilters = async (
        filters: Filter
    ): Promise<ActivityPager> => {
        const effectiveFilters = this.getEffectiveFiltersFor(filters);
        const supportsDateFilter = Boolean(
            BackendUtils.supportsActivityDateFilter?.()
        );
        const isLnd = Boolean(BackendUtils.isLNDBased());
        const paymentDateRange = supportsDateFilter
            ? getLndCreationDateRange(
                  effectiveFilters.startDate,
                  effectiveFilters.endDate
              )
            : undefined;
        // Paid invoices are displayed and filtered by settlement time. A
        // creation-date lower bound would exclude invoices created earlier
        // but settled inside the selected range. The upper bound is safe:
        // an invoice cannot settle before it is created.
        const invoiceDateRange = supportsDateFilter
            ? getLndInvoiceCreationDateRange(effectiveFilters.endDate)
            : undefined;

        const sources: PagedSourceConfig[] = [];

        if (effectiveFilters.lightning && effectiveFilters.sent) {
            sources.push({
                name: 'payments',
                fetchPage: async (cursor) => {
                    if (isLnd) {
                        const page = await this.paymentsStore.fetchPaymentsPage(
                            {
                                ...paymentDateRange,
                                maxPayments: ACTIVITY_PAGE_SIZE,
                                reversed: true,
                                ...(cursor !== undefined && {
                                    indexOffset: cursor
                                })
                            }
                        );
                        const next = getNextLndIndexCursor(
                            page.firstIndexOffset,
                            page.rawCount,
                            ACTIVITY_PAGE_SIZE,
                            cursor
                        );
                        return {
                            items: page.payments,
                            nextCursor: next.nextCursor,
                            hasMore: next.hasMore
                        };
                    }

                    const offset = typeof cursor === 'number' ? cursor : 0;
                    const page = await this.paymentsStore.fetchPaymentsPage({
                        ...paymentDateRange,
                        maxPayments: ACTIVITY_PAGE_SIZE,
                        ...(offset > 0 && { offset })
                    });
                    const next = getNextOffsetCursor(
                        page.rawCount,
                        ACTIVITY_PAGE_SIZE,
                        offset
                    );
                    return {
                        items: page.payments,
                        nextCursor: next.nextOffset,
                        hasMore: next.hasMore
                    };
                }
            });
        }

        if (
            effectiveFilters.lightning &&
            (effectiveFilters.received || effectiveFilters.unpaid)
        ) {
            sources.push({
                name: 'invoices',
                fetchPage: async (cursor) => {
                    if (isLnd) {
                        const page = await this.invoicesStore.fetchInvoices({
                            ...invoiceDateRange,
                            limit: ACTIVITY_PAGE_SIZE,
                            reversed: true,
                            ...(cursor !== undefined && {
                                indexOffset: cursor
                            })
                        });
                        const next = getNextLndIndexCursor(
                            page.firstIndexOffset,
                            page.rawCount,
                            ACTIVITY_PAGE_SIZE,
                            cursor
                        );
                        return {
                            items: page.invoices,
                            nextCursor: next.nextCursor,
                            hasMore: next.hasMore
                        };
                    }

                    const offset = typeof cursor === 'number' ? cursor : 0;
                    const page = await this.invoicesStore.fetchInvoices({
                        ...invoiceDateRange,
                        limit: ACTIVITY_PAGE_SIZE,
                        ...(offset > 0 && { offset })
                    });
                    const next = getNextOffsetCursor(
                        page.rawCount,
                        ACTIVITY_PAGE_SIZE,
                        offset
                    );
                    return {
                        items: page.invoices,
                        nextCursor: next.nextOffset,
                        hasMore: next.hasMore
                    };
                }
            });
        }

        if (
            BackendUtils.supportsOnchainSends() &&
            effectiveFilters.onChain &&
            (effectiveFilters.sent || effectiveFilters.received) &&
            typeof this.transactionsStore?.fetchTransactionsPage === 'function'
        ) {
            sources.push({
                name: 'transactions',
                fetchPage: async (cursor) => {
                    if (isLnd) {
                        const offset = typeof cursor === 'number' ? cursor : 0;
                        const confirmedPage =
                            await this.transactionsStore.fetchTransactionsPage({
                                ...NEWEST_CONFIRMED,
                                index_offset: offset,
                                max_transactions: ACTIVITY_PAGE_SIZE
                            });
                        const next = getNextLndTransactionCursor(
                            confirmedPage.lastIndex,
                            confirmedPage.rawCount,
                            ACTIVITY_PAGE_SIZE,
                            offset
                        );
                        let items = confirmedPage.transactions;
                        if (offset === 0 && next.hasMore) {
                            const unconfirmedPage =
                                await this.transactionsStore.fetchTransactionsPage(
                                    UNCONFIRMED
                                );
                            items = unconfirmedPage.transactions.concat(items);
                        }
                        return {
                            items,
                            nextCursor: next.nextOffset,
                            hasMore: next.hasMore
                        };
                    }

                    const page =
                        await this.transactionsStore.fetchTransactionsPage();
                    return {
                        items: page.transactions,
                        hasMore: false
                    };
                }
            });
        }

        if (
            effectiveFilters.cashu &&
            BackendUtils.supportsCashuWallet() &&
            this.settingsStore.settings?.ecash?.enableCashu
        ) {
            await this.cashuStore.loadTransactions();
        }

        if (effectiveFilters.swaps) {
            await this.swapStore.fetchAndUpdateSwaps();
        }
        const localItems = ActivityFilterUtils.filterActivities(
            await this.getLocalActivityItems(),
            effectiveFilters
        );

        return new ActivityPager({
            sources,
            localItems,
            pageSize: ACTIVITY_PAGE_SIZE
        });
    };

    private bumpAllSourceRefreshSeqs = () => {
        this.sourceRefreshSeq.payments++;
        this.sourceRefreshSeq.invoices++;
        this.sourceRefreshSeq.transactions++;
    };

    private getActivity = async (filters: Filter) => {
        const sessionId = ++this.activeSessionId;
        this.headRefreshSeq++;
        this.pagerReloadSeq++;
        this.bumpAllSourceRefreshSeqs();
        this.loadsInFlight++;
        // a splice rebuild still running would land older data over this load
        this.spliceRebuildSeq++;
        try {
            runInAction(() => {
                this.activity = [];
                this.loadingMore = false;
                this.hasMore = false;
                this.loadMoreError = false;
            });
            this.activityPayments = undefined;
            this.activityInvoices = undefined;
            this.pager = undefined;

            const effectiveFilters = this.getEffectiveFiltersFor(filters);

            if (this.canUseActivityPaging()) {
                const pager = await this.createPagerForFilters(filters);
                await pager.loadNextPage((items) =>
                    ActivityFilterUtils.filterActivities(
                        items,
                        effectiveFilters
                    )
                );
                if (sessionId !== this.activeSessionId) return;

                this.pager = pager;
                this.loadedFilters = effectiveFilters;
                runInAction(() => {
                    this.activity = pager.items;
                    this.filteredActivity = this.activity;
                    this.hasMore = pager.hasMore;
                    this.loadMoreError = pager.hasRetryableError;
                });
                return;
            }

            const paymentDateRange = BackendUtils.isLNDBased()
                ? getLndCreationDateRange(filters.startDate, filters.endDate)
                : undefined;
            // Paid invoices are displayed and filtered by settlement time. A
            // creation-date lower bound would exclude invoices created earlier
            // but settled inside the selected range. The upper bound is safe:
            // an invoice cannot settle before it is created.
            const invoiceDateRange = BackendUtils.isLNDBased()
                ? getLndInvoiceCreationDateRange(filters.endDate)
                : undefined;

            if (paymentDateRange) {
                const [activityPayments] = await Promise.all([
                    this.paymentsStore.fetchPayments(paymentDateRange),
                    this.paymentsStore.getPayments()
                ]);
                this.activityPayments = activityPayments;
            } else {
                await this.paymentsStore.getPayments();
            }
            if (BackendUtils.supportsOnchainSends())
                await this.transactionsStore.getTransactions();
            if (invoiceDateRange) {
                const canonicalRefresh = this.invoicesStore.getInvoices();
                try {
                    const { invoices } = await this.invoicesStore.fetchInvoices(
                        invoiceDateRange
                    );
                    this.activityInvoices = invoices;
                } catch {
                    this.activityInvoices = [];
                }
                await canonicalRefresh;
            } else {
                await this.invoicesStore.getInvoices();
            }

            if (
                BackendUtils.supportsCashuWallet() &&
                this.settingsStore.settings?.ecash?.enableCashu
            ) {
                // refresh CDK transaction history so activity reflects
                // records written since the last explicit sync
                await this.cashuStore.loadTransactions();
            }

            await this.swapStore.fetchAndUpdateSwaps();
            const sortedActivity = await this.getSortedActivity();
            if (sessionId !== this.activeSessionId) return;

            this.loadedFilters = effectiveFilters;
            runInAction(() => {
                this.activity = sortedActivity;
                this.filteredActivity = this.activity;
                this.hasMore = false;
                this.loadMoreError = false;
            });
        } finally {
            this.loadsInFlight--;
        }
        if (this.loadsInFlight === 0 && this.spliceRebuildSkipped) {
            this.spliceRebuildSkipped = false;
            this.rebuildForSplices();
        }
    };

    public hasLoadedForFilters = (filters: Filter): boolean => {
        if (!this.loadedFilters) return false;
        return isEqual(
            this.getEffectiveFiltersFor(filters),
            this.loadedFilters
        );
    };

    public loadMoreActivity = async (locale?: string) => {
        if (
            !this.pager ||
            !this.hasMore ||
            this.loadingMore ||
            this.loadsInFlight > 0
        ) {
            return;
        }
        const sessionId = this.activeSessionId;
        runInAction(() => {
            this.loadingMore = true;
            this.loadMoreError = false;
        });

        try {
            const effectiveFilters = this.getEffectiveFilters();
            await this.pager.loadNextPage((items) =>
                ActivityFilterUtils.filterActivities(items, effectiveFilters)
            );
            if (sessionId !== this.activeSessionId || !this.pager) return;

            const filtered = ActivityFilterUtils.filterActivities(
                this.pager.items,
                effectiveFilters
            );
            filtered.forEach((activity) => {
                if (activity instanceof Invoice) {
                    activity.determineFormattedRemainingTimeUntilExpiry(locale);
                }
            });

            runInAction(() => {
                this.activity = this.pager!.items;
                this.filteredActivity = filtered;
                this.hasMore = this.pager!.hasMore;
                this.loadMoreError = this.pager!.hasRetryableError;
                this.loadingMore = false;
            });
        } catch {
            if (sessionId !== this.activeSessionId) return;
            runInAction(() => {
                this.loadMoreError = true;
                this.loadingMore = false;
            });
        }
    };

    private reloadPagedActivityInPlace = async (
        effectiveFilters: Filter,
        sessionId: number,
        expectedPager: ActivityPager,
        locale?: string,
        expectedHeadRefreshSeq?: number
    ) => {
        const reloadSeq = ++this.pagerReloadSeq;
        const isSuperseded = () =>
            sessionId !== this.activeSessionId ||
            reloadSeq !== this.pagerReloadSeq ||
            (expectedHeadRefreshSeq !== undefined &&
                expectedHeadRefreshSeq !== this.headRefreshSeq) ||
            this.pager !== expectedPager ||
            this.loadsInFlight > 0 ||
            this.loadingMore;

        for (let attempt = 0; attempt < MAX_PAGER_RELOAD_ATTEMPTS; attempt++) {
            const freshPager = await this.createPagerForFilters(
                effectiveFilters
            );
            if (isSuperseded()) {
                return;
            }
            const sourceSeqSnapshot: Record<RemoteActivitySource, number> = {
                ...this.sourceRefreshSeq
            };
            await freshPager.loadNextPage((items) =>
                ActivityFilterUtils.filterActivities(items, effectiveFilters)
            );
            if (freshPager.hasRetryableError || isSuperseded()) {
                return;
            }
            const hasStaleSource = (
                Object.keys(sourceSeqSnapshot) as RemoteActivitySource[]
            ).some(
                (source) =>
                    sourceSeqSnapshot[source] !== this.sourceRefreshSeq[source]
            );
            if (hasStaleSource) {
                continue;
            }
            const filtered = ActivityFilterUtils.filterActivities(
                freshPager.items,
                effectiveFilters
            );
            filtered.forEach((activity) => {
                if (activity instanceof Invoice) {
                    activity.determineFormattedRemainingTimeUntilExpiry(locale);
                }
            });
            this.pager = freshPager;
            this.loadedFilters = effectiveFilters;
            runInAction(() => {
                this.activity = freshPager.items;
                this.filteredActivity = filtered;
                this.hasMore = freshPager.hasMore;
                this.loadMoreError = false;
            });
            return;
        }
    };

    /**
     * Refreshes the head of the currently loaded Activity list without
     * discarding older loaded pages or resetting scroll position (used when
     * returning to Activity on focus with unchanged filters). If any remote
     * source returns a full page with more records behind it and no overlap
     * with previously loaded items, reloads from page 1 so intermediate items
     * are not silently skipped.
     */
    public refreshActivityHead = async (locale?: string) => {
        if (this.loadsInFlight > 0 || this.loadingMore) {
            return;
        }
        const sessionId = this.activeSessionId;
        const refreshSeq = ++this.headRefreshSeq;
        const effectiveFilters =
            this.loadedFilters || this.getEffectiveFilters();

        if (this.pager) {
            const originalPager = this.pager;
            const supportsDateFilter = Boolean(
                BackendUtils.supportsActivityDateFilter?.()
            );
            const isLnd = Boolean(BackendUtils.isLNDBased());
            const paymentDateRange = supportsDateFilter
                ? getLndCreationDateRange(
                      effectiveFilters.startDate,
                      effectiveFilters.endDate
                  )
                : undefined;
            const invoiceDateRange = supportsDateFilter
                ? getLndInvoiceCreationDateRange(effectiveFilters.endDate)
                : undefined;

            type RemoteHeadPage = {
                source: RemoteActivitySource;
                seq: number;
                items: any[];
                pagedItems: any[];
                hasMore: boolean;
            };
            const makeEmptyHeadPage = (
                source: RemoteActivitySource,
                seq: number
            ): RemoteHeadPage => ({
                source,
                seq,
                items: [],
                pagedItems: [],
                hasMore: false
            });

            const remoteFetches: Array<Promise<RemoteHeadPage>> = [];

            if (effectiveFilters.lightning && effectiveFilters.sent) {
                const paymentSeq = ++this.sourceRefreshSeq.payments;
                remoteFetches.push(
                    this.paymentsStore
                        .fetchPaymentsPage(
                            isLnd
                                ? {
                                      ...paymentDateRange,
                                      maxPayments: ACTIVITY_PAGE_SIZE,
                                      reversed: true
                                  }
                                : {
                                      ...paymentDateRange,
                                      maxPayments: ACTIVITY_PAGE_SIZE
                                  }
                        )
                        .then((page): RemoteHeadPage => {
                            const items = page.payments || [];
                            const rawCount =
                                typeof page.rawCount === 'number'
                                    ? page.rawCount
                                    : items.length;
                            const next = isLnd
                                ? getNextLndIndexCursor(
                                      page.firstIndexOffset,
                                      rawCount,
                                      ACTIVITY_PAGE_SIZE
                                  )
                                : getNextOffsetCursor(
                                      rawCount,
                                      ACTIVITY_PAGE_SIZE,
                                      0
                                  );
                            return {
                                source: 'payments',
                                seq: paymentSeq,
                                items,
                                pagedItems: items,
                                hasMore: next.hasMore
                            };
                        })
                        .catch(() => makeEmptyHeadPage('payments', paymentSeq))
                );
            }

            if (
                effectiveFilters.lightning &&
                (effectiveFilters.received || effectiveFilters.unpaid)
            ) {
                const invoiceSeq = ++this.sourceRefreshSeq.invoices;
                remoteFetches.push(
                    this.invoicesStore
                        .fetchInvoices(
                            isLnd
                                ? {
                                      ...invoiceDateRange,
                                      limit: ACTIVITY_PAGE_SIZE,
                                      reversed: true
                                  }
                                : {
                                      ...invoiceDateRange,
                                      limit: ACTIVITY_PAGE_SIZE
                                  }
                        )
                        .then((page): RemoteHeadPage => {
                            const items = page.invoices || [];
                            const rawCount =
                                typeof page.rawCount === 'number'
                                    ? page.rawCount
                                    : items.length;
                            const next = isLnd
                                ? getNextLndIndexCursor(
                                      page.firstIndexOffset,
                                      rawCount,
                                      ACTIVITY_PAGE_SIZE
                                  )
                                : getNextOffsetCursor(
                                      rawCount,
                                      ACTIVITY_PAGE_SIZE,
                                      0
                                  );
                            return {
                                source: 'invoices',
                                seq: invoiceSeq,
                                items,
                                pagedItems: items,
                                hasMore: next.hasMore
                            };
                        })
                        .catch(() => makeEmptyHeadPage('invoices', invoiceSeq))
                );
            }

            if (
                BackendUtils.supportsOnchainSends() &&
                effectiveFilters.onChain &&
                (effectiveFilters.sent || effectiveFilters.received) &&
                typeof this.transactionsStore?.fetchTransactionsPage ===
                    'function'
            ) {
                const txSeq = ++this.sourceRefreshSeq.transactions;
                remoteFetches.push(
                    isLnd
                        ? Promise.all([
                              this.transactionsStore
                                  .fetchTransactionsPage(UNCONFIRMED)
                                  .then((page) => page.transactions || [])
                                  .catch(() => []),
                              this.transactionsStore
                                  .fetchTransactionsPage({
                                      ...NEWEST_CONFIRMED,
                                      index_offset: 0,
                                      max_transactions: ACTIVITY_PAGE_SIZE
                                  })
                                  .then((page) => {
                                      const confirmed = page.transactions || [];
                                      const rawCount =
                                          typeof page.rawCount === 'number'
                                              ? page.rawCount
                                              : confirmed.length;
                                      const next = getNextLndTransactionCursor(
                                          page.lastIndex,
                                          rawCount,
                                          ACTIVITY_PAGE_SIZE,
                                          0
                                      );
                                      return {
                                          confirmed,
                                          hasMore: next.hasMore
                                      };
                                  })
                                  .catch(() => ({
                                      confirmed: [],
                                      hasMore: false
                                  }))
                          ]).then(
                              ([unconf, conf]): RemoteHeadPage => ({
                                  source: 'transactions',
                                  seq: txSeq,
                                  items: unconf.concat(conf.confirmed),
                                  pagedItems: conf.confirmed,
                                  hasMore: conf.hasMore
                              })
                          )
                        : this.transactionsStore
                              .fetchTransactionsPage()
                              .then(
                                  (page): RemoteHeadPage => ({
                                      source: 'transactions',
                                      seq: txSeq,
                                      items: page.transactions || [],
                                      pagedItems: [],
                                      hasMore: false
                                  })
                              )
                              .catch(() =>
                                  makeEmptyHeadPage('transactions', txSeq)
                              )
                );
            }

            const localRefresh = async () => {
                if (
                    effectiveFilters.cashu &&
                    BackendUtils.supportsCashuWallet() &&
                    this.settingsStore.settings?.ecash?.enableCashu
                ) {
                    this.cashuStore.checkPendingItems?.();
                    try {
                        await this.cashuStore.loadTransactions?.();
                    } catch {
                        // keep existing local items on transient refresh error
                    }
                }
                if (effectiveFilters.swaps) {
                    try {
                        await this.swapStore.fetchAndUpdateSwaps?.();
                    } catch {
                        // keep existing local items on transient refresh error
                    }
                }
                return ActivityFilterUtils.filterActivities(
                    await this.getLocalActivityItems(),
                    effectiveFilters
                );
            };

            const [remotePages, localItems] = await Promise.all([
                Promise.all(remoteFetches),
                localRefresh()
            ]);

            if (
                sessionId !== this.activeSessionId ||
                refreshSeq !== this.headRefreshSeq ||
                this.pager !== originalPager ||
                this.loadsInFlight > 0 ||
                this.loadingMore
            ) {
                return;
            }

            const currentRemotePages = remotePages.filter(
                (page) => page.seq === this.sourceRefreshSeq[page.source]
            );

            const hasGap = currentRemotePages.some(
                (page) =>
                    page.hasMore &&
                    page.pagedItems.length > 0 &&
                    !this.pager!.hasSeenAny(page.pagedItems)
            );
            if (hasGap) {
                try {
                    await this.reloadPagedActivityInPlace(
                        effectiveFilters,
                        sessionId,
                        originalPager,
                        locale,
                        refreshSeq
                    );
                } catch {
                    // keep existing items on transient focus-refresh error
                }
                return;
            }

            const freshRemote = currentRemotePages.flatMap(
                (page) => page.items
            );
            if (freshRemote.length > 0) {
                this.pager.mergeFreshItems(freshRemote);
            }
            const updated = this.pager.replaceLocalItems(localItems);
            const filtered = ActivityFilterUtils.filterActivities(
                updated,
                effectiveFilters
            );
            filtered.forEach((activity) => {
                if (activity instanceof Invoice) {
                    activity.determineFormattedRemainingTimeUntilExpiry(locale);
                }
            });

            runInAction(() => {
                this.activity = updated;
                this.filteredActivity = filtered;
                this.hasMore = this.pager!.hasMore;
            });
            return;
        }

        if (!this.loadedFilters) {
            return;
        }

        try {
            await this.paymentsStore.getPayments?.();
            if (BackendUtils.supportsOnchainSends()) {
                await this.transactionsStore.getTransactions?.();
            }
            await this.invoicesStore.getInvoices?.();
            if (
                BackendUtils.supportsCashuWallet() &&
                this.settingsStore.settings?.ecash?.enableCashu
            ) {
                this.cashuStore.checkPendingItems?.();
                await this.cashuStore.loadTransactions?.();
            }
            await this.swapStore.fetchAndUpdateSwaps?.();
            const sortedActivity = await this.getSortedActivity();
            if (
                sessionId !== this.activeSessionId ||
                refreshSeq !== this.headRefreshSeq ||
                this.loadsInFlight > 0
            ) {
                return;
            }
            const filtered = ActivityFilterUtils.filterActivities(
                sortedActivity,
                effectiveFilters
            );
            filtered.forEach((activity) => {
                if (activity instanceof Invoice) {
                    activity.determineFormattedRemainingTimeUntilExpiry(locale);
                }
            });
            runInAction(() => {
                this.activity = sortedActivity;
                this.filteredActivity = filtered;
            });
        } catch {
            // keep existing items on transient focus-refresh error
        }
    };

    /**
     * Returns the filtered activity list for CSV export by draining all pages
     * on a dedicated pager so the visible Activity list and scroll position
     * are not affected. When `onLimitReached` is provided, pauses at each
     * chunk boundary so the caller can continue loading, save a partial
     * export, or cancel.
     */
    public fetchAllFilteredActivityForExport = async (
        overrideFilters?: Partial<Filter>,
        options?: {
            onLimitReached?: OnActivityExportLimitReached;
            maxPagesPerChunk?: number;
        }
    ): Promise<ActivityExportResult<ActivityItem>> => {
        const exportFilters: Filter = overrideFilters
            ? { ...DEFAULT_FILTERS, ...overrideFilters }
            : this.filters;
        const effectiveFilters = this.getEffectiveFiltersFor(exportFilters);

        if (this.canUseActivityPaging()) {
            const exportPager = await this.createPagerForFilters(exportFilters);
            const result = await exportPager.drainForExport({
                maxPagesPerChunk: options?.maxPagesPerChunk,
                onLimitReached: options?.onLimitReached
            });
            if (result.cancelled) {
                return {
                    items: [],
                    truncated: true,
                    cancelled: true
                };
            }
            return {
                items: ActivityFilterUtils.filterActivities(
                    result.items,
                    effectiveFilters
                ),
                truncated: result.truncated,
                cancelled: false
            };
        }

        if (!overrideFilters && this.loadedFilters) {
            return {
                items: this.filteredActivity,
                truncated: false,
                cancelled: false
            };
        }

        if (overrideFilters) {
            await this.getActivity(exportFilters);
            return {
                items: ActivityFilterUtils.filterActivities(
                    this.activity,
                    effectiveFilters
                ),
                truncated: false,
                cancelled: false
            };
        }

        await this.getActivityAndFilter(
            this.settingsStore.settings?.locale,
            exportFilters
        );
        return {
            items: this.filteredActivity,
            truncated: false,
            cancelled: false
        };
    };

    public updateInvoices = async (locale: string | undefined) => {
        const effectiveFilters =
            this.loadedFilters || this.getEffectiveFilters();
        const invoiceDateRange = BackendUtils.isLNDBased()
            ? getLndInvoiceCreationDateRange(effectiveFilters.endDate)
            : undefined;
        if (this.pager) {
            const sessionId = this.activeSessionId;
            const originalPager = this.pager;
            const canonicalRefresh = this.invoicesStore.getInvoices?.();
            if (
                !effectiveFilters.lightning ||
                (!effectiveFilters.received && !effectiveFilters.unpaid)
            ) {
                if (canonicalRefresh) await canonicalRefresh;
                return;
            }
            const invoiceSeq = ++this.sourceRefreshSeq.invoices;
            try {
                const page = await this.invoicesStore.fetchInvoices({
                    ...invoiceDateRange,
                    limit: ACTIVITY_PAGE_SIZE,
                    reversed: true
                });
                const invoices = page.invoices || [];
                const rawCount =
                    typeof page.rawCount === 'number'
                        ? page.rawCount
                        : invoices.length;
                const next = getNextLndIndexCursor(
                    page.firstIndexOffset,
                    rawCount,
                    ACTIVITY_PAGE_SIZE
                );
                if (
                    sessionId !== this.activeSessionId ||
                    invoiceSeq !== this.sourceRefreshSeq.invoices ||
                    this.pager !== originalPager ||
                    this.loadsInFlight > 0 ||
                    this.loadingMore
                ) {
                    if (canonicalRefresh) await canonicalRefresh;
                    return;
                }
                if (
                    next.hasMore &&
                    invoices.length > 0 &&
                    !this.pager.hasSeenAny(invoices)
                ) {
                    await this.reloadPagedActivityInPlace(
                        this.loadedFilters || this.getEffectiveFilters(),
                        sessionId,
                        originalPager,
                        locale
                    );
                } else {
                    const updated = this.pager.mergeFreshItems(invoices);
                    runInAction(() => {
                        this.activity = updated;
                    });
                    await this.setFilters(this.filters, locale);
                }
            } catch {
                // keep existing pages on transient live-update error
            }
            if (canonicalRefresh) await canonicalRefresh;
            return;
        }
        if (invoiceDateRange) {
            const canonicalRefresh = this.invoicesStore.getInvoices();
            try {
                const { invoices } = await this.invoicesStore.fetchInvoices(
                    invoiceDateRange
                );
                this.activityInvoices = invoices;
            } catch {
                this.activityInvoices = [];
            }
            await canonicalRefresh;
        } else {
            await this.invoicesStore.getInvoices();
            this.activityInvoices = undefined;
        }
        await runInAction(async () => {
            this.activity = await this.getSortedActivity();
            await this.setFilters(this.filters, locale);
        });
    };

    public updateTransactions = async (locale: string | undefined) => {
        if (!BackendUtils.supportsOnchainSends()) return;
        if (
            this.pager &&
            typeof this.transactionsStore?.fetchTransactionsPage === 'function'
        ) {
            const effectiveFilters =
                this.loadedFilters || this.getEffectiveFilters();
            if (
                !effectiveFilters.onChain ||
                (!effectiveFilters.sent && !effectiveFilters.received)
            ) {
                return;
            }
            const sessionId = this.activeSessionId;
            const originalPager = this.pager;
            const txSeq = ++this.sourceRefreshSeq.transactions;
            try {
                let fresh: any[] = [];
                let pagedConfirmed: any[] = [];
                let hasMoreConfirmed = false;
                if (BackendUtils.isLNDBased()) {
                    const [unconf, conf] = await Promise.all([
                        this.transactionsStore.fetchTransactionsPage(
                            UNCONFIRMED
                        ),
                        this.transactionsStore.fetchTransactionsPage({
                            ...NEWEST_CONFIRMED,
                            index_offset: 0,
                            max_transactions: ACTIVITY_PAGE_SIZE
                        })
                    ]);
                    pagedConfirmed = conf.transactions || [];
                    const rawCount =
                        typeof conf.rawCount === 'number'
                            ? conf.rawCount
                            : pagedConfirmed.length;
                    hasMoreConfirmed = getNextLndTransactionCursor(
                        conf.lastIndex,
                        rawCount,
                        ACTIVITY_PAGE_SIZE,
                        0
                    ).hasMore;
                    fresh = (unconf.transactions || []).concat(pagedConfirmed);
                } else {
                    fresh =
                        (await this.transactionsStore.fetchTransactionsPage())
                            .transactions || [];
                }
                if (
                    sessionId !== this.activeSessionId ||
                    txSeq !== this.sourceRefreshSeq.transactions ||
                    this.pager !== originalPager ||
                    this.loadsInFlight > 0 ||
                    this.loadingMore
                ) {
                    return;
                }
                if (
                    hasMoreConfirmed &&
                    pagedConfirmed.length > 0 &&
                    !this.pager.hasSeenAny(pagedConfirmed)
                ) {
                    await this.reloadPagedActivityInPlace(
                        this.loadedFilters || this.getEffectiveFilters(),
                        sessionId,
                        originalPager,
                        locale
                    );
                } else {
                    const updated = this.pager.mergeFreshItems(fresh);
                    runInAction(() => {
                        this.activity = updated;
                    });
                    await this.setFilters(this.filters, locale);
                }
            } catch {
                // keep existing pages on transient live-update error
            }
            return;
        }
        await this.transactionsStore.getTransactions();
        await runInAction(async () => {
            this.activity = await this.getSortedActivity();
            await this.setFilters(this.filters, locale);
        });
    };

    public async getFilters() {
        try {
            const filters = await Storage.getItem(ACTIVITY_FILTERS_KEY);
            if (filters) {
                const parsedFilters = JSON.parse(filters, (key, value) =>
                    (key === 'startDate' || key === 'endDate') && value
                        ? new Date(value)
                        : value
                );
                this.filters = {
                    ...DEFAULT_FILTERS,
                    ...parsedFilters,
                    swapFilter: {
                        submarine: {
                            ...DEFAULT_FILTERS.swapFilter.submarine,
                            ...(parsedFilters.swapFilter?.submarine || {})
                        },
                        reverse: {
                            ...DEFAULT_FILTERS.swapFilter.reverse,
                            ...(parsedFilters.swapFilter?.reverse || {})
                        }
                    },
                    lsps1State: {
                        ...DEFAULT_FILTERS.lsps1State,
                        ...(parsedFilters.lsps1State || {})
                    },
                    lsps7State: {
                        ...DEFAULT_FILTERS.lsps7State,
                        ...(parsedFilters.lsps7State || {})
                    }
                };
            } else {
                console.log('No activity filters stored');
                this.filters = DEFAULT_FILTERS;
            }
        } catch (error) {
            console.log('Loading activity filters failed', error);
        }

        return this.filters;
    }

    // The filters that are applied. A toggle the connected node does not
    // support is hidden on the filter screen, so it is reset to its default
    // here instead of filtering activity with a value the user cannot see.
    // The saved filters are not changed.
    public getEffectiveFilters = (): Filter =>
        this.getEffectiveFiltersFor(this.filters);

    @action
    public setFilters = async (filters: Filter, locale?: string) => {
        this.filters = {
            ...DEFAULT_FILTERS,
            ...filters,
            swapFilter: {
                submarine: {
                    ...DEFAULT_FILTERS.swapFilter.submarine,
                    ...filters.swapFilter?.submarine
                },
                reverse: {
                    ...DEFAULT_FILTERS.swapFilter.reverse,
                    ...filters.swapFilter?.reverse
                }
            },
            lsps1State: {
                ...DEFAULT_FILTERS.lsps1State,
                ...filters.lsps1State
            },
            lsps7State: {
                ...DEFAULT_FILTERS.lsps7State,
                ...filters.lsps7State
            }
        };
        this.filteredActivity = ActivityFilterUtils.filterActivities(
            this.activity,
            this.getEffectiveFilters()
        );
        this.filteredActivity.forEach((activity) => {
            if (activity instanceof Invoice) {
                activity.determineFormattedRemainingTimeUntilExpiry(locale);
            }
        });
        Storage.setItem(ACTIVITY_FILTERS_KEY, this.filters);
    };

    /**
     * Rebuilds the list from what the stores hold now, for a change that
     * needs no fetch, such as a sent Cashu token found spent. getSortedActivity
     * only returns the list, so calling it alone changes nothing on screen.
     */
    public refreshActivity = async () => {
        const sortedActivity = this.pager
            ? this.pager.replaceLocalItems(
                  ActivityFilterUtils.filterActivities(
                      await this.getLocalActivityItems(),
                      this.loadedFilters || this.getEffectiveFilters()
                  )
              )
            : await this.getSortedActivity();
        runInAction(() => {
            this.activity = sortedActivity;
        });
        await this.setFilters(
            this.filters,
            this.settingsStore.settings?.locale
        );
    };

    public getActivityAndFilter = async (
        locale: string | undefined,
        filters: Filter = this.filters
    ) => {
        // Check pending Cashu items (invoices and tokens) in background
        this.cashuStore.checkPendingItems();

        await this.getActivity(filters);
        await this.setFilters(filters, locale);
    };
}
