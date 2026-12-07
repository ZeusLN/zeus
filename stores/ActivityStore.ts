import { action, computed, observable, reaction, runInAction } from 'mobx';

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
import DateTimeUtils from '../utils/DateTimeUtils';
import {
    getLndCreationDateRange,
    getLndInvoiceCreationDateRange
} from '../utils/LndUtils';

import Storage from '../storage';

import { LSPS_ORDERS_KEY } from './LSPStore';

export const LEGACY_ACTIVITY_FILTERS_KEY = 'zeus-activity-filters';
export const ACTIVITY_FILTERS_KEY = 'zeus-activity-filters-v2';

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
        const activity = await this.getSortedActivity();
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

    getSortedActivity = async () => {
        const activity: any[] = [];
        const append = (items?: any[]) => {
            if (!items) return;
            for (let i = 0; i < items.length; i++) {
                activity.push(items[i]);
            }
        };

        const payments = this.activityPayments ?? this.paymentsStore.payments;
        const transactions = this.transactionsStore.transactions;
        const invoices = this.activityInvoices ?? this.invoicesStore.invoices;
        const swaps = this.swapStore.swaps;
        const lspOrders = await this.getLSPOrders();
        const splices = this.spliceStore.splices.map(
            (splice) => new Splice(splice)
        );

        append(payments);
        append(invoices);
        append(swaps);
        append(lspOrders);
        append(splices);

        if (BackendUtils.supportsOnchainSends()) {
            append(transactions);
        }

        if (
            BackendUtils.supportsCashuWallet() &&
            this.settingsStore.settings?.ecash?.enableCashu
        ) {
            // CDK transaction history (completed, pending and failed receives)
            append(this.cashuStore.cdkInvoices);
            append(this.cashuStore.payments);
            // CDK-recorded melts (settled or in flight) missing from local storage
            append(this.cashuStore.cdkPayments);

            // Include pending/unpaid Cashu invoices (from local storage)
            const pendingCashuInvoices = this.cashuStore.invoices?.filter(
                (invoice) => !invoice.isPaid
            );
            append(pendingCashuInvoices);

            // Include sent Cashu tokens (received tokens are tracked
            // via CDK transaction history in cdkInvoices above)
            append(this.cashuStore.sentTokens);
            append(this.cashuStore.offlinePendingTokens);
        }

        // sort activity by timestamp
        return activity
            .map((item: any) => [item, item.getTimestamp] as const)
            .sort((a, b) => b[1] - a[1])
            .map(([item]) => item);
    };

    private getActivity = async (filters: Filter) => {
        this.loadsInFlight++;
        // a splice rebuild still running would land older data over this load
        this.spliceRebuildSeq++;
        try {
            runInAction(() => {
                this.activity = [];
                this.activityPayments = undefined;
                this.activityInvoices = undefined;
            });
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

            // The node list calls run one after another, as before. Over Tor
            // they share one circuit, so running them together does not
            // shorten the load when the link is the bottleneck, and the
            // largest response can then run past the request timeout.
            const nodeTask = (async () => {
                let activityPayments: Array<Payment | any> | undefined;
                if (paymentDateRange) {
                    [activityPayments] = await Promise.all([
                        this.paymentsStore.fetchPayments(paymentDateRange),
                        this.paymentsStore.getPayments()
                    ]);
                } else {
                    await this.paymentsStore.getPayments();
                }

                if (BackendUtils.supportsOnchainSends())
                    await this.transactionsStore.getTransactions();

                let activityInvoices: Array<Invoice> | undefined;
                if (invoiceDateRange) {
                    const canonicalRefresh = this.invoicesStore.getInvoices();
                    try {
                        const { invoices } =
                            await this.invoicesStore.fetchInvoices(
                                invoiceDateRange
                            );
                        activityInvoices = invoices;
                    } catch {
                        activityInvoices = [];
                    }
                    await canonicalRefresh;
                } else {
                    await this.invoicesStore.getInvoices();
                }

                return { activityPayments, activityInvoices };
            })();

            // Cashu and swaps do not call the node, so they load alongside it
            const cashuTask =
                BackendUtils.supportsCashuWallet() &&
                this.settingsStore.settings?.ecash?.enableCashu
                    ? // refresh CDK transaction history so activity reflects
                      // records written since the last explicit sync
                      this.cashuStore.loadTransactions()
                    : Promise.resolve();

            const swapsTask = this.swapStore.fetchAndUpdateSwaps();

            const [{ activityPayments, activityInvoices }] = await Promise.all([
                nodeTask,
                cashuTask,
                swapsTask
            ]);

            this.activityPayments = activityPayments;
            this.activityInvoices = activityInvoices;

            const sortedActivity = await this.getSortedActivity();

            runInAction(() => {
                this.activity = sortedActivity;
                this.filteredActivity = this.activity;
            });
        } finally {
            this.loadsInFlight--;
        }
        if (this.loadsInFlight === 0 && this.spliceRebuildSkipped) {
            this.spliceRebuildSkipped = false;
            this.rebuildForSplices();
        }
    };

    public updateInvoices = async (locale: string | undefined) => {
        const invoiceDateRange = BackendUtils.isLNDBased()
            ? getLndInvoiceCreationDateRange(this.filters.endDate)
            : undefined;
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
        const sortedActivity = await this.getSortedActivity();
        runInAction(() => {
            this.activity = sortedActivity;
            this.setFilters(this.filters, locale);
        });
    };

    public updateTransactions = async (locale: string | undefined) => {
        if (BackendUtils.supportsOnchainSends())
            await this.transactionsStore.getTransactions();
        const sortedActivity = await this.getSortedActivity();
        runInAction(() => {
            this.activity = sortedActivity;
            this.setFilters(this.filters, locale);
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
        neutralizeUnsupportedFilters(
            this.filters,
            DEFAULT_FILTERS as Filter,
            getSupportedActivityFilters({
                testnet: !!this.nodeInfoStore.testnet,
                lightningAddressEnabled:
                    !!this.settingsStore.settings?.lightningAddress?.enabled,
                cashuEnabled: !!this.settingsStore.settings?.ecash?.enableCashu
            })
        );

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
        const sortedActivity = await this.getSortedActivity();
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
