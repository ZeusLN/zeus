import BigNumber from 'bignumber.js';
import Channel from '../models/Channel';
import { localeString } from './LocaleUtils';

export const REBALANCE_CONSTANTS = {
    DEFAULT_FEE_LIMIT: '100',
    DEFAULT_TIMEOUT: '120',
    DEFAULT_SLIDER_VALUE: 0,
    MAX_PAYMENT_PARTS: 5,
    PAYMENT_CHECK_DELAY: 3000,
    MIN_REBALANCE_AMOUNT: 1,
    CIRCULAR_LAYER_NAME: 'circular-rebalance',
    BALANCE_PRECISION: 3,
    MSAT_MULTIPLIER: 1000,
    DEFAULT_CLN_CLTV_EXPIRY: 144
} as const;

export enum PaymentStatus {
    SUCCEEDED = 'SUCCEEDED',
    COMPLETE = 'complete',
    FAILED = 'FAILED',
    IN_FLIGHT = 'IN_FLIGHT',
    UNKNOWN = 'UNKNOWN'
}

export type ChannelType = 'source' | 'destination';

export interface InvoiceData {
    payment_request?: string;
    bolt11?: string;
    payment_hash: string;
    payment_secret?: string;
    min_final_cltv_expiry?: number;
}

export interface PaymentResult {
    status?: string;
    state?: string;
    failure_reason?: string;
    failure_string?: string;
    payment_hash?: string;
    payment_preimage?: string;
    payment_route?: any;
    route?: any;
    route_details?: any;
    attempts?: any;
    fee_sat?: number;
    fee?: number;
    fee_msat?: number;
    value_sat?: number;
    creation_date?: number;
    htlcs?: any;
    preimage?: string;
    result?: any;
    payment_error?: string;
    amount_sent_msat?: number | string;
    amount_msat?: number | string;
}

export interface RebalanceResultData {
    success: boolean;
    error?: string;
    sourceChannel: Channel;
    destinationChannel: Channel;
    rebalanceAmount: number;
    fee?: number;
    paymentPreimage?: string;
    paymentHash?: string;
    paymentRoute?: any;
    route?: any;
    isProcessing?: boolean;
}

export interface ClnPartialRouteHop {
    amount_msat: number | string;
    delay: number;
    next_node_id: string;
    short_channel_id_dir: string;
}

export interface ClnPartialRoute {
    amount_msat: number | string;
    final_cltv: number;
    path: ClnPartialRouteHop[];
}

export interface ClnCompleteRouteHop {
    amount_msat: number | string;
    delay: number;
    id: string;
    channel: string;
}

export const calculateProjectedBalance = (
    currentBalance: number,
    amount: number,
    isSource: boolean
): number => {
    const balance = new BigNumber(currentBalance);
    return isSource
        ? Math.max(0, balance.minus(amount).toNumber())
        : balance.plus(amount).toNumber();
};

export const formatBalanceDisplay = (value: number): number => {
    return Number(
        new BigNumber(value).toFixed(REBALANCE_CONSTANTS.BALANCE_PRECISION)
    );
};

export const calculateCapacity = (balance: number, reserve: number): number => {
    return Math.max(0, new BigNumber(balance).minus(reserve).toNumber());
};

export const calculateChannelCapacities = (
    localBalance: number,
    remoteBalance: number,
    localReserve: number,
    remoteReserve: number
) => ({
    sendingCapacity: calculateCapacity(localBalance, localReserve),
    receivingCapacity: calculateCapacity(remoteBalance, remoteReserve)
});

export const calculateProjectedBalances = (
    channel: Pick<Channel, 'localBalance' | 'remoteBalance'>,
    projectedBalance: number
) => {
    const originalTotal =
        (Number(channel.localBalance) || 0) +
        (Number(channel.remoteBalance) || 0);

    const displayLocalBalance = Math.max(0, projectedBalance);
    const displayRemoteBalance = Math.max(
        0,
        originalTotal - displayLocalBalance
    );

    return { displayLocalBalance, displayRemoteBalance };
};

export const getAvailableRebalanceChannels = (
    channels: Channel[]
): Channel[] => {
    return channels.filter(
        (channel: Channel) =>
            channel.isActive &&
            !channel.pendingOpen &&
            !channel.pendingClose &&
            !channel.closing
    );
};

export const getMaxRebalanceAmount = (
    sourceChannel: Pick<Channel, 'sendingCapacity'> | null,
    destinationChannel: Pick<Channel, 'receivingCapacity'> | null
): number => {
    if (!sourceChannel || !destinationChannel) {
        return 0;
    }

    const sourceCapacity = Number(sourceChannel.sendingCapacity) || 0;
    const destCapacity = Number(destinationChannel.receivingCapacity) || 0;

    return Math.min(sourceCapacity, destCapacity);
};

export const sanitizePreciseAmountInput = (
    text: string,
    maxAmount: number
): {
    isEmpty: boolean;
    displayValue: string;
    validatedAmount: number;
} => {
    const sanitizedValue = text.replace(/[^\d.]/g, '');

    const cleanValue = sanitizedValue
        .replace(/,/g, '')
        .replace(/\.{2,}/g, '.')
        .replace(/^\./, '0.')
        .replace(/(\.\d*)\./g, '$1');

    if (cleanValue === '' || cleanValue === '0.') {
        return {
            isEmpty: true,
            displayValue: cleanValue,
            validatedAmount: 0
        };
    }

    const amount = parseFloat(cleanValue) || 0;
    const validatedAmount = Math.min(amount, maxAmount);
    const displayValue =
        amount <= maxAmount ? cleanValue : maxAmount.toString();

    return {
        isEmpty: false,
        displayValue,
        validatedAmount
    };
};

export const createBalanceDisplayData = (
    channel: Pick<
        Channel,
        | 'localBalance'
        | 'remoteBalance'
        | 'sendingCapacity'
        | 'receivingCapacity'
        | 'localReserveBalance'
        | 'remoteReserveBalance'
    >,
    type: ChannelType | undefined,
    projectedSourceBalance: number,
    projectedDestinationBalance: number,
    rebalanceAmount: number
) => {
    let displayLocalBalance = Number(channel.localBalance) || 0;
    let displayRemoteBalance = Number(channel.remoteBalance) || 0;
    let displaySendingCapacity = Number(channel.sendingCapacity) || 0;
    let displayReceivingCapacity = Number(channel.receivingCapacity) || 0;

    if (type && rebalanceAmount > 0) {
        const projectedBalance =
            type === 'source'
                ? projectedSourceBalance
                : projectedDestinationBalance;

        const projectedBalances = calculateProjectedBalances(
            channel,
            projectedBalance
        );
        displayLocalBalance = projectedBalances.displayLocalBalance;
        displayRemoteBalance = projectedBalances.displayRemoteBalance;

        const capacities = calculateChannelCapacities(
            displayLocalBalance,
            displayRemoteBalance,
            Number(channel.localReserveBalance) || 0,
            Number(channel.remoteReserveBalance) || 0
        );

        displaySendingCapacity = capacities.sendingCapacity;
        displayReceivingCapacity = capacities.receivingCapacity;
    }

    return {
        displayLocalBalance: formatBalanceDisplay(displayLocalBalance),
        displayRemoteBalance: formatBalanceDisplay(displayRemoteBalance),
        displaySendingCapacity: formatBalanceDisplay(displaySendingCapacity),
        displayReceivingCapacity: formatBalanceDisplay(displayReceivingCapacity)
    };
};

export const buildClnChannelDisableDirs = (
    channels: Array<Pick<Channel, 'short_channel_id' | 'remotePubkey'>>,
    destinationShortChannelId: string,
    ownNodePubkey: string
): string[] => {
    const dirs: string[] = [];

    for (const channel of channels) {
        if (channel.short_channel_id !== destinationShortChannelId) {
            const outgoingDirection =
                ownNodePubkey < channel.remotePubkey ? '0' : '1';
            const incomingDirection =
                ownNodePubkey < channel.remotePubkey ? '1' : '0';

            dirs.push(`${channel.short_channel_id}/${outgoingDirection}`);
            dirs.push(`${channel.short_channel_id}/${incomingDirection}`);
        }
    }

    return dirs;
};

export const buildClnRouteParams = ({
    sourceRemotePubkey,
    ownNodePubkey,
    rebalanceAmount,
    feeLimit,
    minFinalCltvExpiry
}: {
    sourceRemotePubkey: string;
    ownNodePubkey: string;
    rebalanceAmount: number;
    feeLimit: string;
    minFinalCltvExpiry?: number;
}) => ({
    source: sourceRemotePubkey,
    destination: ownNodePubkey,
    amount_msat: new BigNumber(rebalanceAmount)
        .multipliedBy(REBALANCE_CONSTANTS.MSAT_MULTIPLIER)
        .toNumber(),
    maxfee_msat: new BigNumber(feeLimit)
        .multipliedBy(REBALANCE_CONSTANTS.MSAT_MULTIPLIER)
        .toNumber(),
    layers: [REBALANCE_CONSTANTS.CIRCULAR_LAYER_NAME],
    final_cltv:
        minFinalCltvExpiry || REBALANCE_CONSTANTS.DEFAULT_CLN_CLTV_EXPIRY
});

export const buildClnCompleteRoute = (
    route: ClnPartialRoute,
    sourceChannel: Pick<Channel, 'remotePubkey' | 'short_channel_id'>
): ClnCompleteRouteHop[] => {
    const partialRoute = route.path;
    const completeRoute: ClnCompleteRouteHop[] = [];

    completeRoute.push({
        amount_msat: partialRoute[0].amount_msat,
        delay: partialRoute[0].delay,
        id: sourceChannel.remotePubkey,
        channel: sourceChannel.short_channel_id
    });

    for (let i = 0; i < partialRoute.length; i++) {
        const hop = partialRoute[i];
        completeRoute.push({
            amount_msat:
                i === partialRoute.length - 1
                    ? route.amount_msat
                    : partialRoute[i + 1].amount_msat,
            delay:
                i === partialRoute.length - 1
                    ? route.final_cltv
                    : partialRoute[i + 1].delay,
            id: hop.next_node_id,
            channel: hop.short_channel_id_dir.split('/')[0]
        });
    }

    return completeRoute;
};

export const buildLndPaymentParams = ({
    paymentRequest,
    sourceChannelId,
    destinationRemotePubkey,
    feeLimit,
    timeoutSeconds
}: {
    paymentRequest?: string;
    sourceChannelId: string;
    destinationRemotePubkey: string;
    feeLimit: string;
    timeoutSeconds: string;
}) => ({
    payment_request: paymentRequest,
    outgoing_chan_ids: [sourceChannelId],
    last_hop_pubkey: Buffer.from(destinationRemotePubkey, 'hex').toString(
        'base64'
    ),
    fee_limit_sat: Number(feeLimit),
    allow_self_payment: true,
    timeout_seconds: Number(timeoutSeconds),
    max_parts: REBALANCE_CONSTANTS.MAX_PAYMENT_PARTS
});

export const getBackendRebalanceErrorMessage = (error: any): string => {
    if (error?.message && typeof error.message === 'string') {
        const errorMessage = error.message.toLowerCase();
        if (errorMessage.includes('timeout_seconds must be specified')) {
            return localeString('views.Rebalance.error.invalidTimeout');
        }
        if (
            errorMessage.includes('invalid') ||
            errorMessage.includes('must be') ||
            errorMessage.includes('required') ||
            errorMessage.includes('should be')
        ) {
            return error.message;
        }
    }

    return localeString('views.Rebalance.error.paymentExecution');
};

export const getRebalanceErrorMessage = (error: any): string => {
    const fallbackMessage =
        error?.message || localeString('views.Rebalance.error.generic');

    if (error?.message && typeof error.message === 'string') {
        if (
            error.message.includes('no route') ||
            error.message.includes('NO_ROUTE') ||
            error.message.includes('unable to find a path')
        ) {
            return localeString('views.Rebalance.error.noRoute');
        }

        if (
            error.message.includes('insufficient') ||
            error.message.includes('INSUFFICIENT_BALANCE')
        ) {
            return localeString('views.Rebalance.error.insufficientBalance');
        }

        if (error.message.includes('fee') && error.message.includes('limit')) {
            return `${localeString('views.Rebalance.error.feeLimit')}: ${
                error.message
            }`;
        }
    }

    return fallbackMessage;
};

export const buildRebalanceResult = ({
    success,
    error,
    sourceChannel,
    destinationChannel,
    rebalanceAmount,
    paymentData,
    implementation,
    isProcessing
}: {
    success: boolean;
    error?: string;
    sourceChannel: Channel;
    destinationChannel: Channel;
    rebalanceAmount: number;
    paymentData?: PaymentResult;
    implementation: string;
    isProcessing?: boolean;
}): RebalanceResultData => {
    let paymentRoute = null;

    if (paymentData && implementation !== 'cln-rest') {
        paymentRoute = paymentData.route || paymentData.payment_route;

        if (!paymentRoute && paymentData.route_details) {
            paymentRoute = paymentData.route_details;
        }

        if (!paymentRoute && paymentData.attempts) {
            paymentRoute = paymentData.attempts;
        }
    }

    let fee = paymentData?.fee_sat || paymentData?.fee;

    if (!fee && paymentData && implementation === 'cln-rest') {
        if (paymentData.amount_sent_msat && paymentData.amount_msat) {
            const amountSentMsat = Number(paymentData.amount_sent_msat);
            const amountMsat = Number(paymentData.amount_msat);
            fee = Math.floor((amountSentMsat - amountMsat) / 1000);
        }
    }

    return {
        success,
        error,
        sourceChannel,
        destinationChannel,
        rebalanceAmount,
        fee,
        paymentPreimage: paymentData?.payment_preimage || paymentData?.preimage,
        paymentHash: paymentData?.payment_hash || undefined,
        paymentRoute,
        route: paymentRoute,
        isProcessing: isProcessing || false
    };
};
