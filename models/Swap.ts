import { computed } from 'mobx';
import BaseModel from './BaseModel';
import { localeString } from '../utils/LocaleUtils';
import DateTimeUtils from '../utils/DateTimeUtils';

export enum SwapState {
    Created = 'swap.created',
    InvoiceSet = 'invoice.set',
    TransactionClaimPending = 'transaction.claim.pending',
    TransactionMempool = 'transaction.mempool',
    TransactionFailed = 'transaction.failed',
    TransactionConfirmed = 'transaction.confirmed',
    TransactionClaimed = 'transaction.claimed',
    InvoiceSettled = 'invoice.settled',
    InvoicePending = 'invoice.pending',
    InvoicePaid = 'invoice.paid',
    TransactionRefunded = 'transaction.refunded',
    InvoiceFailedToPay = 'invoice.failedToPay',
    SwapExpired = 'swap.expired',
    InvoiceExpired = 'invoice.expired',
    TransactionLockupFailed = 'transaction.lockupFailed'
}

export enum SwapType {
    Submarine = 'Submarine',
    Reverse = 'Reverse'
}

export default class Swap extends BaseModel {
    declare id: string;
    declare type: SwapType;
    declare status: SwapState;
    declare createdAt: number | string;
    declare endpoint: string;
    declare implementation: string;
    declare invoice?: string;
    declare keys?: any;
    declare lockupAddress?: string;
    declare nodePubkey: string;
    declare onchainAmount?: number;
    declare amount?: number;
    declare preimage?: { data: number[]; type: string };
    declare refundPublicKey?: string;
    declare serviceProvider: string;
    declare swapTree?: any;
    declare timeoutBlockHeight: number;
    declare destinationAddress?: string;
    declare expectedAmount?: number;
    declare claimPublicKey?: string;
    declare refundPrivateKey?: string;
    declare acceptZeroConf?: boolean;
    declare address?: string;
    declare bip21?: string;
    // a reverse swap's claim fee in sats, and the sat/vB rate it was
    // decided at, both fixed when the swap is created
    declare claimMinerFee?: number;
    declare claimFeeRate?: number;
    declare failureReason?: string;
    declare imported?: boolean;
    // set once this wallet has sent a submarine swap's on-chain payment from
    // its pay button, so the swap is not offered for payment again
    declare funded?: boolean;
    declare claimAddressFromWallet?: boolean;
    declare onchainAmountVerified?: boolean;
    declare keyIndex?: number;
    declare preimageHash?: string;
    declare serverPublicKey?: string;
    declare symbol?: string;
    declare tree?: any;
    declare lockupTransaction?: any;
    declare txid?: string;
    // a reverse swap's signed claim, stored before it is first broadcast so
    // a failed broadcast is retried with the same transaction
    declare claimTransactionHex?: string;
    declare claimTxid?: string;

    @computed public get model(): string {
        return localeString('views.Swaps.title');
    }

    @computed get createdAtFormatted(): number | string {
        return typeof this.createdAt === 'number'
            ? this.createdAt * 1000
            : this.createdAt;
    }

    @computed get getTimestamp(): number {
        return typeof this.createdAt === 'number'
            ? this.createdAt
            : new Date(this.createdAt).getTime() / 1000;
    }

    @computed get getDate(): Date {
        return new Date(this.createdAtFormatted);
    }

    @computed get getDisplayTimeShort(): string {
        return DateTimeUtils.listFormattedDateShort(this.getTimestamp);
    }

    @computed get isSubmarineSwap(): boolean {
        return this.type === SwapType.Submarine;
    }

    @computed get isReverseSwap(): boolean {
        return this.type === SwapType.Reverse;
    }

    @computed get refundPubKey(): string | undefined {
        return this.refundPublicKey || this.serverPublicKey;
    }

    @computed get getAmount(): number | undefined {
        if (this.isSubmarineSwap) {
            return this.expectedAmount;
        }
        return this.onchainAmount || this.amount;
    }

    @computed get servicePubKey(): string | undefined {
        return this.claimPublicKey || this.serverPublicKey;
    }

    @computed get swapTreeDetails(): any {
        return this.swapTree || this.tree;
    }

    /**
     * The address a reverse swap's claim may pay out to. On a rescued swap
     * always resolve a fresh wallet address. Legacy rescues copied arbitrary
     * host fields, including claimAddressFromWallet, so no persisted marker
     * proves ownership, even after the preimage has been repaired.
     */
    @computed get claimDestinationAddress(): string | undefined {
        if (this.imported) return undefined;
        return this.destinationAddress;
    }

    @computed get effectiveLockupAddress(): string | undefined {
        return this.address || this.lockupAddress;
    }

    /**
     * What the pay button and QR code hand over. A rescued submarine swap has
     * none: /swap/restore returns no invoice, so nothing ties its address to
     * a payment to this wallet. It is only there to be refunded. Swaps saved
     * before bip21 was rebuilt on creation may lack it and fall back to the
     * lockup address.
     */
    @computed get qrCodeValue(): string | undefined {
        if (this.isSubmarineSwap) {
            return this.imported ? undefined : this.bip21 || this.lockupAddress;
        }
        if (this.isReverseSwap) {
            return this.invoice;
        }
        return undefined;
    }
}

// Names of the Swap getters. new Swap() throws on a stored member with one
// of these names (swaps saved before #5334 can have `model` or
// `qrCodeValue`), so SwapStore drops them before building a Swap. Defined
// here because SwapStore can load before this class is defined, through the
// Swap -> LocaleUtils -> Stores -> SwapStore import cycle.
export const SWAP_GETTERS = new Set(
    Object.entries(Object.getOwnPropertyDescriptors(Swap.prototype))
        .filter(([, descriptor]) => descriptor.get)
        .map(([name]) => name)
);
