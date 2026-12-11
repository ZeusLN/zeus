import { computed } from 'mobx';

import BaseModel from './BaseModel';

import { localeString } from '../utils/LocaleUtils';
import dateTimeUtils from '../utils/DateTimeUtils';

import { notesStore } from '../stores/Stores';

export default class WithdrawalRequest extends BaseModel {
    public declare invreq_id: string;
    public declare active: boolean;
    public declare single_use: boolean;
    public declare bolt12: string;
    public declare used: boolean;
    public declare offer_description: string;
    public declare invreq_amount_msat: number;
    public declare signature: string;
    public declare valid: boolean;
    public declare invreq_chain: string;
    public declare invreq_payer_id: string;
    public declare invreq_metadata: string;
    public declare type: string;
    public declare amount_received_msat: number;
    public declare amount_msat: number;
    public declare description: string;
    public declare payment_hash: string;
    public declare payment_preimage: string;
    public declare status: string;
    public declare redeem?: boolean;
    public declare paid_at: number;
    public declare expires_at: number;

    @computed public get model(): string {
        return localeString('general.withdrawalRequest');
    }

    @computed public get getAmount(): number {
        return (
            Number(this.invreq_amount_msat) / 1000 ||
            this.amount_received_msat / 1000 ||
            this.amount_msat / 1000
        );
    }

    @computed public get getNoteKey(): string {
        return `note-${this.payment_hash || ''}`;
    }

    @computed public get getNote(): string {
        return notesStore.notes[this.getNoteKey] || '';
    }

    @computed public get getTimestamp(): number {
        return this.paid_at || this.expires_at;
    }

    @computed public get getDisplayTimeShort(): string {
        return dateTimeUtils.listFormattedDateShort(this.getTimestamp);
    }

    @computed public get isExpired(): boolean {
        return this.status === 'expired';
    }

    @computed public get isPaid(): boolean {
        return this.status === 'paid';
    }
}
