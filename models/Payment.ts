import { computed } from 'mobx';
import BigNumber from 'bignumber.js';
import humanizeDuration from 'humanize-duration';

import BaseModel from './BaseModel';
import DateTimeUtils from '../utils/DateTimeUtils';
import { getFeePercentage } from '../utils/AmountUtils';
import { localeString } from '../utils/LocaleUtils';
import Bolt11Utils from '../utils/Bolt11Utils';
import Base64Utils from '../utils/Base64Utils';
import { sha256Hex } from '../utils/HashingUtils';
import { decodeMemo } from '../utils/MemoUtils';
import { lnrpc } from '../proto/lightning';
import { notesStore } from '../stores/Stores';

const keySendMessageType = '34349334';
const keySendPreimageType = '5482373484';

interface preimageBuffer {
    data: Array<number>;
    type: string;
}

export default class Payment extends BaseModel {
    private declare payment_hash: string | { data: number[]; type: string }; // object if lndhub
    declare creation_date?: string;
    declare value?: string | number; // lnd deprecated
    declare value_sat?: string | number;
    declare value_msat?: string | number;
    declare fee_sat?: string;
    declare fee_msat?: string;
    declare payment_preimage: string;
    declare path: Array<string>;
    declare bolt: string;
    // embedded LND returns the numeric lnrpc enum
    declare status: string | lnrpc.Payment.PaymentStatus;
    declare state?: string; // NWC (NIP-47): settled, pending, failed
    declare payment_request: string;
    declare failure_reason?: string | number;
    // c-lightning
    declare id?: string;
    declare destination?: string;
    declare amount_msat?: string;
    declare amount_sent_msat?: string;
    declare msatoshi_sent?: string;
    declare msatoshi?: string;
    declare created_at?: string;
    declare timestamp?: string;
    declare preimage: any | preimageBuffer;
    declare bolt11?: string;
    declare htlcs?: Array<any>;
    declare nodes?: any;
    // NWC
    declare amount?: number;
    declare fees_paid?: number;
    declare invoice?: string;
    // LndHub
    declare fee?: string | number;
    declare payment_route?: { total_fees?: string | number };

    constructor(data?: any, nodes?: any) {
        super(data);
        this.nodes = nodes;
    }

    @computed public get paymentHash(): string | undefined {
        if (typeof this.payment_hash === 'string') {
            return this.payment_hash;
        }
        if (this.payment_hash?.type === 'Buffer') {
            this.payment_hash = Base64Utils.bytesToHex(this.payment_hash.data);
            return this.payment_hash;
        }
        return undefined;
    }

    // Some LndHub-style servers omit payment_hash from their responses;
    // derive it from the payment request or preimage so hash-keyed lookups
    // (e.g. LNURL successActions) still resolve. Kept separate from
    // paymentHash so note keys (getNoteKey) stay stable.
    @computed public get resolvedPaymentHash(): string | undefined {
        if (this.paymentHash) return this.paymentHash;

        const pay_req = this.getPaymentRequest;
        if (pay_req) {
            try {
                const hash = Bolt11Utils.decode(pay_req).payment_hash;
                if (hash) return hash;
            } catch {}
        }

        if (!this.isIncomplete) {
            return sha256Hex(Base64Utils.hexToBytes(this.getPreimage));
        }

        return undefined;
    }

    @computed public get getPaymentRequest(): string | undefined {
        return this.payment_request || this.bolt11 || this.invoice;
    }

    @computed public get getDestination(): string | undefined {
        if (this.destination) return this.destination;
        const pay_req = this.getPaymentRequest;
        if (pay_req) {
            try {
                return Bolt11Utils.decode(pay_req).destination;
            } catch {
                return undefined;
            }
        } else {
            return undefined;
        }
    }

    @computed public get getKeysendMessage(): string | undefined {
        if (
            this.htlcs?.[0]?.route?.hops?.[0]?.custom_records?.[
                keySendMessageType
            ]
        ) {
            return Base64Utils.base64ToUtf8(
                this.htlcs[0].route.hops[0].custom_records[keySendMessageType]
            );
        }
        return undefined;
    }

    @computed public get isKeysend(): boolean {
        if (
            this.htlcs?.[0]?.route?.hops?.[0]?.custom_records?.[
                keySendMessageType
            ] ||
            this.htlcs?.[0]?.route?.hops?.[0]?.custom_records?.[
                keySendPreimageType
            ]
        ) {
            return true;
        }
        return false;
    }

    @computed public get getMemo(): string | undefined {
        if (this.getPaymentRequest) {
            try {
                return decodeMemo(
                    Bolt11Utils.decode(this.getPaymentRequest).description
                );
            } catch (e) {
                console.log('Error decoding payment request:', e);
            }
        }
        return undefined;
    }

    @computed public get getKeysendMessageOrMemo(): string | undefined {
        return this.getKeysendMessage || this.getMemo;
    }

    @computed public get model(): string {
        return localeString('views.Payment.title');
    }

    @computed public get getPreimage(): string {
        const preimage = this.preimage || this.payment_preimage;
        if (preimage) {
            if (typeof preimage !== 'string' && preimage.data) {
                return Base64Utils.bytesToHex(preimage.data);
            } else if (typeof preimage === 'string') {
                return preimage;
            }
        }
        return '';
    }

    @computed public get isIncomplete(): boolean {
        return (
            !this.getPreimage ||
            this.getPreimage ===
                '0000000000000000000000000000000000000000000000000000000000000000'
        );
    }

    @computed public get isInTransit(): boolean {
        if (!this.isIncomplete) return false;
        // CLN ('pending'), LDK Node ('IN_FLIGHT') and NWC (state) report
        // in-flight payments by status only, without htlcs, as does LND
        // (INITIATED) before its first htlc attempt. Embedded LND returns
        // the numeric enums.
        if (
            !this.htlcs?.length &&
            (this.status === 'pending' ||
                this.status === 'IN_FLIGHT' ||
                this.status === lnrpc.Payment.PaymentStatus.IN_FLIGHT ||
                this.status === 'INITIATED' ||
                this.status === lnrpc.Payment.PaymentStatus.INITIATED ||
                this.state === 'pending')
        )
            return true;
        if (!this.htlcs) return false;
        // lnd keeps the payment IN_FLIGHT while it retries, including
        // between attempts when no HTLC is out
        if (
            this.status === 'IN_FLIGHT' ||
            Number(this.status) === lnrpc.Payment.PaymentStatus.IN_FLIGHT
        )
            return true;
        let inTransit = false;
        for (const htlc of this.htlcs) {
            if (
                htlc.status === 'IN_FLIGHT' ||
                htlc.status === lnrpc.HTLCAttempt.HTLCStatus.IN_FLIGHT
            ) {
                inTransit = true;
                break;
            }
        }
        return inTransit;
    }

    @computed public get isFailed(): boolean {
        if (!this.isIncomplete) return false;
        // lnd lists failed HTLC attempts next to a retry that can still
        // settle, so a payment in transit has not failed
        if (this.isInTransit) return false;
        let isFailed = false;
        if (this.htlcs) {
            for (const htlc of this.htlcs) {
                if (
                    htlc.status === 'FAILED' ||
                    htlc.status === lnrpc.HTLCAttempt.HTLCStatus.FAILED
                ) {
                    isFailed = true;
                    break;
                }
            }
        }
        if (
            this.failure_reason &&
            this.failure_reason !== 'FAILURE_REASON_NONE' &&
            this.failure_reason !==
                lnrpc.PaymentFailureReason.FAILURE_REASON_NONE
        )
            isFailed = true;
        // CLN sendpays status and NWC state; these backends carry no
        // htlcs or failure_reason for the checks above
        if (
            this.status === 'failed' ||
            this.status === 'FAILED' ||
            this.state === 'failed'
        )
            isFailed = true;
        return isFailed;
    }

    @computed public get getTimestamp(): string | number {
        return this.creation_date || this.created_at || this.timestamp || 0;
    }

    @computed public get getDate(): Date {
        return DateTimeUtils.listDate(this.getTimestamp);
    }

    @computed public get getDisplayTime(): string {
        return DateTimeUtils.listFormattedDate(this.getTimestamp);
    }

    @computed public get getDisplayTimeShort(): string {
        return DateTimeUtils.listFormattedDateShort(this.getTimestamp);
    }

    private get amountFromFields(): number | string {
        // LND rounds value_sat down, even to zero for a sub-sat payment.
        const valueMsat = Number(this.value_msat);
        if (valueMsat > 0) return valueMsat / 1000;

        return this.amount_msat
            ? Number(this.amount_msat.toString().replace('msat', '')) / 1000
            : this.value_sat ||
                  this.value ||
                  Number(this.msatoshi_sent) / 1000 ||
                  Number(this.amount_sent_msat) / 1000 ||
                  Number(this.amount) ||
                  0;
    }

    private getHtlcAmountMsat(htlc: any): BigNumber {
        const route = htlc.route;
        const hops = route?.hops;
        const lastHop = hops?.[hops.length - 1];

        // Use the last hop's forwarded amount (actual payment without fees)
        if (lastHop?.amt_to_forward_msat !== undefined) {
            return new BigNumber(lastHop.amt_to_forward_msat);
        }
        if (lastHop?.amt_to_forward !== undefined) {
            return new BigNumber(lastHop.amt_to_forward).times(1000);
        }
        // Fallback to route total minus fees if no hops available
        if (route?.total_amt_msat !== undefined) {
            const feesMsat = new BigNumber(route.total_fees_msat || 0);
            return new BigNumber(route.total_amt_msat).minus(feesMsat);
        }
        if (route?.total_amt !== undefined) {
            const feesSat = new BigNumber(route.total_fees || 0);
            return new BigNumber(route.total_amt).minus(feesSat).times(1000);
        }
        return new BigNumber(0);
    }

    // The amount of the bolt11 invoice in sats, 0 when there is none
    private get invoiceAmount(): number {
        const pay_req = this.getPaymentRequest;
        if (!pay_req) return 0;
        try {
            return Number(Bolt11Utils.decode(pay_req).num_msat) / 1000;
        } catch {
            return 0;
        }
    }

    @computed public get getAmount(): number | string {
        if (!this.htlcs || this.htlcs.length === 0 || this.isInTransit) {
            // CLN reports no amount for a failed payment
            return (
                this.amountFromFields ||
                (this.isFailed ? this.invoiceAmount : 0)
            );
        }

        const succeeded = this.htlcs.filter(
            (htlc: any) =>
                htlc.status === 'SUCCEEDED' ||
                htlc.status === lnrpc.HTLCAttempt.HTLCStatus.SUCCEEDED
        );

        // No part of a failed payment went through: show what it was to pay
        if (this.isFailed && succeeded.length === 0) {
            return this.amountFromFields;
        }

        // If all HTLCs succeeded, prefer direct amount fields for efficiency
        if (succeeded.length === this.htlcs.length && this.amountFromFields) {
            return this.amountFromFields;
        }

        // Partial success: sum only successful HTLCs
        const totalMsat = succeeded.reduce(
            (sum: BigNumber, htlc: any) =>
                sum.plus(this.getHtlcAmountMsat(htlc)),
            new BigNumber(0)
        );

        return !totalMsat.isZero() ? totalMsat.div(1000).toNumber() : 0;
    }

    @computed public get getFee(): string {
        // lnd - prefer fee_msat for precision when available, regardless of fee_sat.
        // LNbits' LndHub extension also sends fee_msat (and fee), but as a
        // negative number for an outgoing payment, so the magnitude is read
        if (this.fee_msat && this.fee_msat !== '0') {
            const feeInSats = Math.abs(Number(this.fee_msat)) / 1000;
            const result = feeInSats.toString();
            return result;
        }
        if (this.fee_sat) {
            const result = this.fee_sat;
            return result;
        }

        // Core Lightning
        if (this.amount_msat && this.amount_sent_msat) {
            const msatoshi_sent: any = Number(
                this.amount_sent_msat.toString().replace('msat', '')
            );
            const msatoshi: any = Number(
                this.amount_msat.toString().replace('msat', '')
            );
            const fee = Number(msatoshi_sent - msatoshi) / 1000;
            return fee.toString();
        }

        // NWC
        if (this.fees_paid) {
            return this.fees_paid.toString();
        }

        // LndHub: fee on /gettxs rows, payment_route.total_fees on the
        // /payinvoice response. LNbits reports fee negative
        const lndhubFee = Math.abs(
            Number(this.fee ?? this.payment_route?.total_fees)
        );
        if (lndhubFee > 0) {
            return lndhubFee.toString();
        }

        return '0';
    }

    @computed public get getFeePercentage(): string {
        return getFeePercentage(this.getFee, this.getAmount);
    }

    @computed public get enhancedPath(): any[] {
        const enhancedPath: any[] = [];
        const nodes = this.nodes || {};

        !this.htlcs &&
            this.path &&
            this.path.forEach((hop: string) => {
                const pubKey = hop;
                const alias = nodes[pubKey];
                const enhancedHop = alias ? alias : pubKey;
                enhancedPath.push(enhancedHop);
            });

        this.htlcs &&
            this.htlcs.forEach((htlc: any) => {
                const route: any[] = [];
                if (
                    htlc.status === 'SUCCEEDED' ||
                    htlc.status === lnrpc.HTLCAttempt.HTLCStatus.SUCCEEDED
                ) {
                    htlc.route.hops &&
                        htlc.route.hops.forEach((hop: any) => {
                            const pubKey = hop.pub_key;
                            const alias = nodes[pubKey]?.alias;
                            const nodeLabel = alias || pubKey;
                            // Prefer the msat fields. lnrpc.Hop.amt_to_forward
                            // (sats) is deprecated and is scheduled for
                            // removal in lnd v0.22; the non-msat fallback
                            // only matters for non-LND backends.
                            const enhancedHop = {
                                alias,
                                pubKey,
                                node: nodeLabel,
                                forwarded:
                                    hop.amt_to_forward_msat !== undefined
                                        ? Number(hop.amt_to_forward_msat) / 1000
                                        : hop.amt_to_forward,
                                fee: hop.fee_msat
                                    ? Number(hop.fee_msat) / 1000
                                    : 0
                            };
                            route.push(enhancedHop);
                        });
                }
                // Only attempts that succeeded and have hops are paths. An
                // empty path for a failed or in-flight attempt crashed
                // PaymentPath, and one in first place hid the Path button.
                if (route.length > 0) enhancedPath.push(route);
            });

        return enhancedPath;
    }

    @computed public get originalTimeUntilExpiryInSeconds():
        | number
        | undefined {
        try {
            const decodedPaymentRequest =
                this.payment_request != null
                    ? Bolt11Utils.decode(this.payment_request)
                    : this.bolt
                    ? Bolt11Utils.decode(this.bolt)
                    : this.bolt11
                    ? Bolt11Utils.decode(this.bolt11)
                    : null;
            return decodedPaymentRequest?.expiry;
        } catch (e) {
            return undefined;
        }
    }

    public getFormattedOriginalTimeUntilExpiry(
        locale: string | undefined
    ): string {
        const originalTimeUntilExpiryInSeconds =
            this.originalTimeUntilExpiryInSeconds;

        if (originalTimeUntilExpiryInSeconds == null) {
            return localeString('models.Invoice.never');
        }

        const originalTimeUntilExpiryInMs =
            originalTimeUntilExpiryInSeconds * 1000;

        return this.formatHumanReadableDuration(
            originalTimeUntilExpiryInMs,
            locale
        );
    }

    private formatHumanReadableDuration(
        durationInMs: number,
        locale: string | undefined
    ) {
        return humanizeDuration(durationInMs, {
            language: locale === 'zh' ? 'zh_CN' : locale,
            fallbacks: ['en'],
            round: true,
            largest: 2
        })
            .replace(/(\d+) /g, '$1 ')
            .replace(/ (\d+)/g, ' $1');
    }

    @computed public get getNoteKey(): string {
        return `note-${this.paymentHash || this.getPreimage}`;
    }

    @computed public get getNote(): string {
        return notesStore.notes[this.getNoteKey] || '';
    }
}
