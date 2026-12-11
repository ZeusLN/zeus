import moment from 'moment';
import { Filter } from '../stores/ActivityStore';
import Invoice from '../models/Invoice';
import Payment from '../models/Payment';
import Transaction from '../models/Transaction';
import CashuInvoice from '../models/CashuInvoice';
import CashuPayment from '../models/CashuPayment';
import CashuToken from '../models/CashuToken';
import Swap from '../models/Swap';
import Splice from '../models/Splice';
import { LSPActivity, LSPOrderState } from '../models/LSP';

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

import { localeString } from './LocaleUtils';

class ActivityFilterUtils {
    private isCircularRebalance(memo: string): boolean {
        const rebalanceMemoPrefix = localeString('views.Rebalance.memo');
        return memo.includes(rebalanceMemoPrefix);
    }
    public filterActivities(
        activities: Array<ActivityItem>,
        filter: Filter
    ): Array<ActivityItem> {
        let filteredActivity = activities;
        if (filter.lightning == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(
                        activity instanceof Invoice ||
                        activity instanceof Payment
                    )
            );
        }

        if (filter.onChain == false) {
            filteredActivity = filteredActivity.filter(
                (activity) => !(activity instanceof Transaction)
            );
        }

        if (filter.cashu == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(
                        activity instanceof CashuInvoice ||
                        activity instanceof CashuPayment ||
                        activity instanceof CashuToken
                    )
            );
        }

        if (filter.splices == false) {
            filteredActivity = filteredActivity.filter(
                (activity) => !(activity instanceof Splice)
            );
        }

        if (filter.swaps == false) {
            filteredActivity = filteredActivity.filter(
                (activity) => !(activity instanceof Swap)
            );
        } else {
            filteredActivity = filteredActivity.filter((activity) => {
                if (!(activity instanceof Swap)) {
                    return true;
                }

                const isSubmarine = activity.isSubmarineSwap;
                const isReverse = activity.isReverseSwap;

                if (isSubmarine && filter.submarine) {
                    return (
                        filter.swapFilter.submarine[activity.status] === true
                    );
                }
                if (isReverse && filter.reverse) {
                    return filter.swapFilter.reverse[activity.status] === true;
                }

                return false;
            });
        }

        if (filter.lsps1 == false) {
            filteredActivity = filteredActivity.filter(
                (activity) => activity.model !== 'LSPS1Order'
            );
        } else {
            filteredActivity = filteredActivity.filter((activity) => {
                if (activity.model !== 'LSPS1Order') return true;

                const state = (activity as LSPActivity).state;
                if (
                    filter.lsps1State[LSPOrderState.CREATED] &&
                    state === LSPOrderState.CREATED
                )
                    return true;
                if (
                    filter.lsps1State[LSPOrderState.COMPLETED] &&
                    state === LSPOrderState.COMPLETED
                )
                    return true;
                if (
                    filter.lsps1State[LSPOrderState.FAILED] &&
                    state === LSPOrderState.FAILED
                )
                    return true;

                return false;
            });
        }

        if (filter.lsps7 === false) {
            filteredActivity = filteredActivity.filter(
                (activity) => activity.model !== 'LSPS7Order'
            );
        } else {
            filteredActivity = filteredActivity.filter((activity) => {
                if (activity.model !== 'LSPS7Order') return true;

                const state = (activity as LSPActivity).state;
                if (
                    filter.lsps7State[LSPOrderState.CREATED] &&
                    state === LSPOrderState.CREATED
                )
                    return true;
                if (
                    filter.lsps7State[LSPOrderState.COMPLETED] &&
                    state === LSPOrderState.COMPLETED
                )
                    return true;
                if (
                    filter.lsps7State[LSPOrderState.FAILED] &&
                    state === LSPOrderState.FAILED
                )
                    return true;

                return false;
            });
        }

        if (filter.sent == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(
                        (activity instanceof Transaction &&
                            Number(activity.getAmount) <= 0) ||
                        activity instanceof Payment ||
                        activity instanceof CashuPayment ||
                        (activity instanceof CashuToken && activity.sent)
                    )
            );
        }

        if (filter.received == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(
                        (activity instanceof Transaction &&
                            Number(activity.getAmount) >= 0) ||
                        (activity instanceof Invoice && activity.isPaid) ||
                        (activity instanceof CashuInvoice && activity.isPaid) ||
                        (activity instanceof CashuToken && activity.received)
                    )
            );
        }

        if (filter.unpaid == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(activity instanceof Invoice && !activity.isPaid) &&
                    !(activity instanceof CashuInvoice && !activity.isPaid)
            );
        }

        if (filter.inTransit == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(activity instanceof Payment && activity.isInTransit)
            );
        }

        if (filter.isFailed == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(activity instanceof Payment && activity.isFailed)
            );
        }

        if (filter.unconfirmed == false) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    !(activity instanceof Transaction && !activity.isConfirmed)
            );
        }

        if (filter.standardInvoices == false) {
            filteredActivity = filteredActivity.filter(
                (activity: any) =>
                    !(activity instanceof Invoice && !activity.is_amp)
            );
        }

        if (filter.ampInvoices == false) {
            filteredActivity = filteredActivity.filter(
                (activity: any) =>
                    !(activity instanceof Invoice && activity.is_amp)
            );
        }

        if (filter.zeusPay == false) {
            filteredActivity = filteredActivity.filter(
                (activity: any) =>
                    !(activity instanceof Invoice && activity.isZeusPay)
            );
        }

        if (filter.keysend == false) {
            filteredActivity = filteredActivity.filter((activity: any) => {
                const isPayment = activity instanceof Payment;
                const isInvoice = activity instanceof Invoice;
                return (
                    !(isPayment && activity.isKeysend) &&
                    !(isInvoice && activity.isKeysend)
                );
            });
        }

        if (filter.circularRebalance == false) {
            filteredActivity = filteredActivity.filter((activity: any) => {
                const isPayment = activity instanceof Payment;
                const isInvoice = activity instanceof Invoice;

                if (isPayment) {
                    const memo = activity.getMemo ? activity.getMemo : '';
                    return !this.isCircularRebalance(memo);
                }

                if (isInvoice) {
                    const memo = activity.memo ? activity.memo : '';
                    return !this.isCircularRebalance(memo);
                }

                return true;
            });
        }

        if (filter.minimumAmount > 0) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    Math.abs(Number(activity.getAmount)) >= filter.minimumAmount
            );
        }

        if (filter.maximumAmount !== undefined) {
            filteredActivity = filteredActivity.filter(
                (activity) =>
                    Math.abs(Number(activity.getAmount)) <=
                    (filter.maximumAmount ?? Infinity)
            );
        }

        if (filter.startDate) {
            const startDate = new Date(
                filter.startDate.getFullYear(),
                filter.startDate.getMonth(),
                filter.startDate.getDate()
            );
            filteredActivity = filteredActivity.filter((activity) => {
                return activity.getDate.getTime() >= startDate.getTime();
            });
        }

        if (filter.endDate) {
            const endDate = moment(
                new Date(
                    filter.endDate.getFullYear(),
                    filter.endDate.getMonth(),
                    filter.endDate.getDate()
                )
            )
                .add(1, 'day')
                .toDate();
            filteredActivity = filteredActivity.filter((activity) => {
                return activity.getDate.getTime() < endDate.getTime();
            });
        }
        if (filter.memo !== '') {
            const memoFilter = filter.memo.toLowerCase();

            filteredActivity = filteredActivity.filter((activity) => {
                const note =
                    'getNote' in activity && activity.getNote
                        ? activity.getNote.toLowerCase()
                        : '';
                let memo = '';
                if (activity instanceof Invoice) {
                    memo = activity.memo ? activity.memo.toLowerCase() : '';
                } else if (activity instanceof Payment) {
                    memo = activity.getMemo
                        ? (activity.getMemo as string).toLowerCase()
                        : '';
                }
                return note.includes(memoFilter) || memo.includes(memoFilter);
            });
        }

        return filteredActivity;
    }

    // Leaves out the on-chain transactions of the splices among `activities`, whose rows stand
    // in for them. With splices filtered out, their transactions stay.
    public hideTransactionsShownAsSplices(
        activities: Array<ActivityItem>
    ): Array<ActivityItem> {
        const spliceTxids = new Set(
            activities
                .filter((activity) => activity instanceof Splice)
                .map((splice) => (splice as Splice).txid)
        );
        if (spliceTxids.size === 0) return activities;
        return activities.filter(
            (activity) =>
                !(
                    activity instanceof Transaction &&
                    spliceTxids.has(activity.tx)
                )
        );
    }
}

const activityFilterUtils = new ActivityFilterUtils();
export default activityFilterUtils;
