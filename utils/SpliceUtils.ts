import { localeString } from './LocaleUtils';

export const SPLICES_KEY = 'zeus-splices';

export type SpliceDirection = 'in' | 'out';

// What a backend reports while following a splice. channelReady fires again
// once a splice locks, so a ready event for a channel with a pending splice
// means that splice is done
export interface SpliceEvent {
    type: 'splicePending' | 'spliceFailed' | 'channelReady' | 'channelClosed';
    userChannelId: string;
    channelId: string;
    // splicePending only: the splice transaction's new funding output
    txid?: string;
    vout?: number;
}

// A splice in progress as a backend that tracks its own splices reports it
// on the channel (Core Lightning). The channel keeps its old funding and
// capacity until the splice locks, as on LDK
export interface ReportedSplice {
    txid: string;
    vout: number;
    initiator: 'local' | 'remote';
    direction?: SpliceDirection;
    // our side's share; unknown for a splice the peer started
    amountSats?: number;
    // the channel's capacity once the splice locks
    capacitySats: number;
}

// A splice transaction's confirmations once it is in the on-chain list.
// total is the depth the channel locks at, when the backend reports it
export interface SpliceConfirmations {
    current: number;
    total?: number;
}

// "2 / 6", stopping at the lock depth while the peer catches up
export const formatSpliceConfirmations = ({
    current,
    total
}: SpliceConfirmations): string =>
    total ? `${Math.min(current, total)} / ${total}` : `${current}`;

// Peers reject outputs below their dust limit while the splice transaction
// is built. 546 sats is the highest standard limit (P2PKH), so a payout of
// at least this much clears every peer's check, whatever the address type
export const SPLICE_OUT_MIN_SATS = 546;

// ldk-node's NodeError messages for a failed splice request. Every refusal
// from LDK itself (peer can't splice, a splice already pending, amount too
// high once the fee is added, channel not usable) arrives as the generic
// splicing failure
const NODE_ERROR_SPLICING_FAILED = 'Failed to splice channel.';
const NODE_ERROR_CONNECTION_FAILED = 'Network connection closed.';
const NODE_ERROR_INVALID_ADDRESS = 'The given address is invalid.';
// a splice-in short of on-chain funds or a splice-out short of channel
// balance, once the fee is added
const NODE_ERROR_INSUFFICIENT_FUNDS =
    'The available funds are insufficient to complete the given operation.';
const NODE_ERROR_NOT_RUNNING = 'Node is not running.';
// our native module's, when there is no node to ask
const NODE_ERROR_NOT_INITIALIZED = 'Node not initialized';
const NODE_ERROR_NO_FEE_ESTIMATE = 'Failed to update fee rate estimates.';

// Core Lightning's splice errors, as worded in lightningd, its splice plugin
// and wallet funding (v26.06.8)
const CLN_ERROR_PEER_CANT_SPLICE = 'Peer does not support splicing';
const CLN_ERROR_SPLICE_BUSY =
    'Currently waiting on previous splice command to finish';
const CLN_ERROR_DISCONNECTED = 'Channel is disconnected';
const CLN_ERROR_NOT_CONNECTED = "Channel hasn't finished connecting";
const CLN_ERROR_CANNOT_AFFORD = 'Could not afford';
const CLN_ERROR_SYNCING = 'still syncing with bitcoin network';
const CLN_ERROR_EMERGENCY_RESERVE = 'not enough to meet the emergency minimum';
const CLN_ERROR_FEE_TOO_HIGH = 'Feerate too high';
const CLN_ERROR_BROADCAST_FAILED = 'Error broadcasting splice';

// The on-chain reserve ldk-node keeps per anchor channel, as both native
// modules set perChannelReserveSats. Channels with trusted 0-conf peers (the
// LSP) need none
export const LDK_ANCHOR_RESERVE_PER_CHANNEL_SATS = 25000;

// ldk-node funds a splice-in from confirmed UTXOs and leaves the anchor
// channel reserve on-chain. Its UTXO list still shows the coins it holds for
// another open or splice-in until the next sync. Its spendable balance
// doesn't, but counts our unconfirmed change, so the lower of the two is used.
// Core Lightning reports no spendable balance: its list leaves held coins out
export const getSpliceInAvailableSats = (
    confirmedSats: number,
    anchorReserveSats: number,
    spendableSats?: number
): number => {
    const unreservedSats = confirmedSats - anchorReserveSats;
    const availableSats =
        spendableSats === undefined
            ? unreservedSats
            : Math.min(unreservedSats, spendableSats);
    return Math.max(0, Math.floor(availableSats));
};

// A splice changes a channel's funding and capacity when it locks, so the
// Channel screen shows the channel as listed now rather than as it was opened.
// LDK keeps user_channel_id across splices, Core Lightning its channel id;
// on a backend that can't splice the channel stays as opened
export const findListedChannel = <
    T extends { user_channel_id?: string; chan_id?: string }
>(
    opened: T,
    listed: T[],
    supportsSplicing: boolean
): T =>
    listed.find((channel) =>
        opened.user_channel_id
            ? channel.user_channel_id === opened.user_channel_id
            : supportsSplicing &&
              !!opened.chan_id &&
              channel.chan_id === opened.chan_id
    ) || opened;

// sendingCapacity is LDK's outbound capacity converted from msat, so it can
// carry a fraction of a sat
export const getSpliceOutAvailableSats = (
    sendingCapacity: string | number
): number => Math.max(0, Math.floor(Number(sendingCapacity) || 0));

export const getSpliceAmountError = (
    direction: SpliceDirection,
    amountSats: number,
    availableSats: number,
    // the least the splice's fee can be, when it is known
    leastFeeSats: number = 0
): string | null => {
    if (!(amountSats > 0)) {
        return localeString('views.Splice.error.amountNotPositive');
    }

    if (amountSats > availableSats) {
        return direction === 'in'
            ? localeString('views.Splice.error.insufficientOnchainFunds')
            : localeString('views.Splice.error.insufficientChannelBalance');
    }

    if (amountSats + leastFeeSats > availableSats) {
        return direction === 'in'
            ? localeString('views.Splice.error.insufficientOnchainFundsWithFee')
            : localeString(
                  'views.Splice.error.insufficientChannelBalanceWithFee'
              );
    }

    if (direction === 'out' && amountSats < SPLICE_OUT_MIN_SATS) {
        return localeString('views.Splice.error.belowDustLimit', {
            minSats: SPLICE_OUT_MIN_SATS
        });
    }

    return null;
};

// A splice needs the peer online, and a channel takes one splice at a time
export const getSpliceChannelError = (
    isActive: boolean,
    splicing: boolean
): string | null => {
    if (!isActive) return localeString('views.Splice.error.channelInactive');
    if (splicing) return localeString('views.Splice.error.alreadySplicing');
    return null;
};

export const getSpliceErrorMessage = (
    message: string,
    direction: SpliceDirection
): string => {
    if (message.includes(NODE_ERROR_SPLICING_FAILED)) {
        return localeString('views.Splice.error.spliceRefused');
    }
    if (message.includes(NODE_ERROR_CONNECTION_FAILED)) {
        return localeString('views.Splice.error.peerOffline');
    }
    if (message.includes(NODE_ERROR_INVALID_ADDRESS)) {
        return localeString('views.Splice.error.invalidAddress');
    }
    if (
        message.includes(NODE_ERROR_INSUFFICIENT_FUNDS) &&
        direction === 'out'
    ) {
        return localeString(
            'views.Splice.error.insufficientChannelBalanceWithFee'
        );
    }
    if (
        message.includes(NODE_ERROR_INSUFFICIENT_FUNDS) ||
        message.includes(CLN_ERROR_CANNOT_AFFORD)
    ) {
        return localeString(
            'views.Splice.error.insufficientOnchainFundsWithFee'
        );
    }
    if (
        message.includes(NODE_ERROR_NOT_RUNNING) ||
        message.includes(NODE_ERROR_NOT_INITIALIZED)
    ) {
        return localeString('views.Splice.error.nodeNotRunning');
    }
    if (message.includes(NODE_ERROR_NO_FEE_ESTIMATE)) {
        return localeString('views.Splice.error.noFeeEstimate');
    }
    if (message.includes(CLN_ERROR_PEER_CANT_SPLICE)) {
        return localeString('views.Splice.error.peerCantSplice');
    }
    if (message.includes(CLN_ERROR_SPLICE_BUSY)) {
        return localeString('views.Splice.error.alreadySplicing');
    }
    if (
        message.includes(CLN_ERROR_DISCONNECTED) ||
        message.includes(CLN_ERROR_NOT_CONNECTED)
    ) {
        return localeString('views.Splice.error.peerOffline');
    }
    if (message.includes(CLN_ERROR_SYNCING)) {
        return localeString('views.Splice.error.nodeSyncing');
    }
    if (message.includes(CLN_ERROR_EMERGENCY_RESERVE)) {
        return localeString('views.Splice.error.emergencyReserve');
    }
    if (message.includes(CLN_ERROR_FEE_TOO_HIGH)) {
        return localeString('views.Splice.error.feeTooHigh');
    }
    if (message.includes(CLN_ERROR_BROADCAST_FAILED)) {
        return localeString('views.Splice.error.broadcastFailed');
    }
    return message;
};
