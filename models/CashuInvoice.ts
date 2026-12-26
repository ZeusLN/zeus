import { observable, computed } from 'mobx';
import humanizeDuration from 'humanize-duration';

import BaseModel from './BaseModel';
import type { CDKTransaction } from '../cashu-cdk';
import DateTimeUtils from '../utils/DateTimeUtils';
import Bolt11Utils from '../utils/Bolt11Utils';
import { localeString } from '../utils/LocaleUtils';
import { notesStore } from '../stores/Stores';

export default class CashuInvoice extends BaseModel {
    // MintQuote
    public declare expiry: number;
    public declare paid?: boolean;
    public declare pubkey?: string;
    public declare quote: string;
    public declare request: string;
    public declare state: string;
    // additions
    public declare mintUrl: string;
    // failed mint checks in a row while the quote was expired, kept so the
    // pending sweep can stop on a quote the mint never answers for
    public declare checkFailures?: number;

    // calculated
    @observable public decoded: any;
    public declare expires_at: number;

    public declare formattedOriginalTimeUntilExpiry: string;
    public declare formattedTimeUntilExpiry: string;

    // CDK transaction fields (for completed transactions from history)
    public declare fromCDK?: boolean;
    public declare cdkTimestamp?: number;
    public declare cdkAmount?: number;
    public declare cdkMemo?: string;
    public declare cdkFee?: number;
    public declare cdkQuoteId?: string;

    /**
     * Create CashuInvoice from CDK transaction (incoming)
     */
    static fromCDKTransaction(tx: CDKTransaction): CashuInvoice {
        // state is absent before CDK 0.18, when every recorded transaction is
        // completed. Only a completed record is paid; an unrecognised state
        // (the iOS bridge reports "Unknown" for a status it does not know)
        // stays unpaid so it cannot show as received without being in the
        // balance
        const completed = tx.state === undefined || tx.state === 'Completed';
        const invoice = new CashuInvoice({
            quote: tx.id,
            request: tx.payment_request || '',
            state: completed
                ? 'PAID'
                : tx.state === 'Failed'
                ? 'FAILED'
                : 'UNPAID',
            paid: completed,
            mintUrl: tx.mint_url,
            expires_at: tx.timestamp,
            fromCDK: true,
            cdkTimestamp: tx.timestamp,
            cdkAmount: tx.amount,
            cdkMemo: tx.memo,
            cdkFee: tx.fee || 0,
            cdkQuoteId: tx.quote_id
        });
        return invoice;
    }

    @computed public get model(): string {
        return localeString('views.Cashu.CashuInvoice.title');
    }

    @computed public get getTimestamp(): string | number {
        if (this.fromCDK) return this.cdkTimestamp || 0;
        return this.decoded?.timestamp || this.expires_at || 0;
    }

    @computed public get getMemo(): string | undefined {
        if (this.fromCDK) return this.cdkMemo;
        return this.decoded?.description;
    }

    @computed public get isPaid(): boolean {
        if (this.fromCDK) {
            return this.state !== 'UNPAID' && this.state !== 'FAILED';
        }
        return this.paid || this.state === 'PAID' || false;
    }

    @computed public get isFailed(): boolean {
        return !!this.fromCDK && this.state === 'FAILED';
    }

    // CDK history records carry a transaction id, not a mint quote id, so
    // there is no quote to poll the mint with
    @computed public get shouldPollMint(): boolean {
        return !this.isPaid && !this.fromCDK;
    }

    @computed public get key(): string {
        return this.quote;
    }

    @computed public get getPaymentRequest(): string {
        return this.request || '';
    }

    // return amount in satoshis
    @computed public get getAmount(): number {
        if (this.fromCDK) return this.cdkAmount || 0;
        return this.decoded?.satoshis ? this.decoded.satoshis : 0;
    }

    @computed public get getFee(): number {
        return this.cdkFee || 0;
    }

    // return amount in satoshis
    @computed public get getRequestAmount(): number {
        return this.getAmount;
    }

    @computed public get getDisplayTime(): string {
        return this.isPaid
            ? this.formattedSettleDate
            : DateTimeUtils.listFormattedDate(this.expires_at || 0);
    }

    @computed public get getDisplayTimeOrder(): string {
        return DateTimeUtils.listFormattedDateOrder(
            new Date(
                Number(this.decoded?.timestamp || this.expires_at || 0) * 1000
            )
        );
    }

    @computed public get getDisplayTimeShort(): string {
        return DateTimeUtils.listFormattedDateShort(
            this.decoded?.timestamp || this.expires_at || 0
        );
    }

    @computed public get getDate(): Date {
        return this.isPaid
            ? this.settleDate
            : DateTimeUtils.listDate(
                  this.decoded?.timestamp || this.expires_at || 0
              );
    }

    @computed public get settleDate(): Date {
        return DateTimeUtils.listDate(
            this.decoded?.timestamp || this.expires_at || 0
        );
    }

    @computed public get formattedSettleDate(): string {
        return DateTimeUtils.listFormattedDate(
            this.decoded?.timestamp || this.expires_at || 0
        );
    }

    @computed public get getCreationDate(): Date {
        return DateTimeUtils.listDate(
            this.decoded?.timestamp || this.expires_at
        );
    }

    @computed public get formattedCreationDate(): string {
        return !!this.decoded?.timestamp || !!this.expires_at
            ? DateTimeUtils.listFormattedDate(
                  this.decoded?.timestamp || this.expires_at
              )
            : '';
    }

    @computed public get isExpired(): boolean {
        // CDK transactions from history are not expired; a failed one is
        // closed out like an expired request so it does not render as pending
        if (this.fromCDK) return this.isFailed;

        const getExpiryTimestamp = this.getExpiryUnixTimestamp();

        if (getExpiryTimestamp == null) {
            return false;
        }

        return getExpiryTimestamp * 1000 <= Date.now();
    }

    // true once the quote's expiry is more than `seconds` in the past
    public isExpiredFor(seconds: number): boolean {
        if (this.fromCDK) return false;
        const expiryTimestamp = this.getExpiryUnixTimestamp();
        if (expiryTimestamp == null) return false;
        return (expiryTimestamp + seconds) * 1000 <= Date.now();
    }

    @computed public get isZeusPay(): boolean {
        if (this.getMemo?.toLowerCase().startsWith('zeus pay')) return true;
        return false;
    }

    @computed public get originalTimeUntilExpiryInSeconds():
        | number
        | undefined {
        try {
            const decodedPaymentRequest = Bolt11Utils.decode(
                this.getPaymentRequest
            );
            if (this.expires_at != null) {
                // expiry is missing in payment request in Core Lightning
                return this.expires_at - decodedPaymentRequest.timestamp;
            }
            return decodedPaymentRequest.expiry;
        } catch (e) {
            return undefined;
        }
    }

    public determineFormattedOriginalTimeUntilExpiry(
        locale: string | undefined
    ): void {
        const originalTimeUntilExpiryInSeconds =
            this.originalTimeUntilExpiryInSeconds;

        if (originalTimeUntilExpiryInSeconds == null) {
            this.formattedOriginalTimeUntilExpiry = localeString(
                'models.Invoice.never'
            );
            return;
        }

        const originalTimeUntilExpiryInMs =
            originalTimeUntilExpiryInSeconds * 1000;

        this.formattedOriginalTimeUntilExpiry =
            this.formatHumanReadableDuration(
                originalTimeUntilExpiryInMs,
                locale
            );
    }

    public determineFormattedRemainingTimeUntilExpiry(
        locale: string | undefined
    ): void {
        const millisecondsUntilExpiry =
            this.getRemainingMillisecondsUntilExpiry();

        if (millisecondsUntilExpiry == null) {
            this.formattedTimeUntilExpiry = localeString(
                'models.Invoice.never'
            );
            return;
        }

        this.formattedTimeUntilExpiry =
            millisecondsUntilExpiry <= 0
                ? localeString('views.Activity.expired')
                : this.formatHumanReadableDuration(
                      millisecondsUntilExpiry,
                      locale
                  );
    }

    private getRemainingMillisecondsUntilExpiry(): number | undefined {
        const expiryTimestamp = this.getExpiryUnixTimestamp();

        return expiryTimestamp != null
            ? expiryTimestamp * 1000 - Date.now()
            : undefined;
    }

    private getExpiryUnixTimestamp(): number | undefined {
        const originalTimeUntilExpiryInSeconds =
            this.originalTimeUntilExpiryInSeconds;

        if (originalTimeUntilExpiryInSeconds == null) {
            return undefined;
        }

        try {
            const paymentRequestTimestamp = Bolt11Utils.decode(
                this.getPaymentRequest
            ).timestamp;

            return paymentRequestTimestamp + originalTimeUntilExpiryInSeconds;
        } catch (e) {
            return undefined;
        }
    }

    private formatHumanReadableDuration(
        durationInMs: number,
        locale: string | undefined
    ) {
        return (
            humanizeDuration(durationInMs, {
                language: locale === 'zh' ? 'zh_CN' : locale,
                fallbacks: ['en'],
                round: true,
                largest: 2
            })
                // replace spaces between digits and units with non-breaking spaces
                .replace(/(\d) ([^,])/g, '$1 $2') // LTR
                .replace(/([^,]) (\d)/g, '$2 $1') // RTL
        );
    }

    @computed public get getNoteKey(): string {
        return `note-${this.quote}`;
    }

    @computed public get getNote(): string {
        return notesStore.notes[this.getNoteKey] || '';
    }
}
