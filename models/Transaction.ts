import { computed } from 'mobx';
import BigNumber from 'bignumber.js';

import BaseModel from './BaseModel';
import { getFeePercentage } from '../utils/AmountUtils';
import DateTimeUtils from '../utils/DateTimeUtils';
import { localeString } from '../utils/LocaleUtils';
import { notesStore } from '../stores/Stores';

interface OutputDetail {
    address: string;
    amount: string;
    is_our_address: boolean;
    output_index: string;
    output_type: string;
    pk_script: string;
}

interface PreviousOutpoint {
    raw_tx_hex: string;
    is_our_output: boolean;
    outpoint: string;
    timestamp: string;
    total_fees: string;
    tx_hash: string;
}

export default class Transaction extends BaseModel {
    public declare amount: number;
    public declare block_hash: string;
    public declare block_height: number;
    public declare dest_addresses: Array<string>;
    public declare num_confirmations: number;
    public declare time_stamp: string;
    public declare tx_hash: string;
    public declare total_fees: string;
    public declare output_details: Array<OutputDetail>;
    public declare previous_outpoints: Array<PreviousOutpoint>;
    public declare raw_tx_hex: string;
    // c-lightning
    public declare value: number | string;
    public declare amount_msat: number;
    public declare blockheight: number;
    public declare status: string;
    public declare txid: string;
    public declare outputs: number;
    public declare address: string;
    public declare note: string | null;

    @computed public get model(): string {
        return localeString('general.transaction');
    }

    @computed public get getFee(): string | number {
        return this.total_fees || 0;
    }

    @computed public get getFeePercentage(): string {
        return getFeePercentage(this.getFee, this.getAmount);
    }

    @computed public get getTimestamp(): string | number {
        return this.time_stamp || 0;
    }

    @computed public get getDisplayTime(): string {
        return DateTimeUtils.listFormattedDate(this.getTimestamp);
    }

    @computed public get getDisplayTimeShort(): string {
        return this.getTimestamp === 0
            ? this.getBlockHeight
            : DateTimeUtils.listFormattedDateShort(this.getTimestamp);
    }

    @computed public get getDisplayTimeOrder(): string {
        return DateTimeUtils.listFormattedDateOrder(
            new Date(Number(this.getTimestamp) * 1000)
        );
    }

    @computed public get getDate(): Date {
        return DateTimeUtils.listDate(this.time_stamp);
    }

    @computed public get isConfirmed(): boolean {
        return this.num_confirmations > 0 || this.status === 'confirmed';
    }

    // embedded LND keeps a num_confirmations of 0 on the protobuf prototype,
    // which BaseModel does not copy, so a missing value means 0
    @computed public get getNumConfirmations(): number {
        return this.num_confirmations ?? 0;
    }

    @computed public get getAmount(): string {
        const amount =
            this.value || this.amount || this.amount_msat / 1000 || 0;
        const fee = this.getFee;

        const amountIsNegative = Number(amount) < 0;
        const feeIsNegative = Number(fee) < 0;
        const sameFormat = amountIsNegative === feeIsNegative;

        return sameFormat
            ? new BigNumber(amount).minus(this.getFee).toString()
            : new BigNumber(amount).plus(this.getFee).toString();
    }

    @computed public get getBlockHeight(): string {
        const block_height = this.blockheight || this.block_height;
        return block_height ? block_height.toString() : '';
    }

    @computed public get tx(): string {
        return this.txid || this.tx_hash;
    }

    @computed public get destAddresses(): Array<string> {
        return this.dest_addresses
            ? this.dest_addresses
            : this.address
            ? [this.address]
            : [];
    }

    @computed public get getOutpoint(): string {
        let outpoint = '';
        this.output_details?.map((output: OutputDetail) => {
            if (output.is_our_address)
                outpoint = `${this.tx}:${output.output_index}`;
        });
        return outpoint;
    }

    @computed public get getStatusDisplay(): string {
        if (this.isConfirmed) return localeString('general.confirmed');
        if (this.status && this.status !== 'pending') return this.status;
        return localeString('general.unconfirmed');
    }

    @computed public get getNoteKey(): string {
        return `note-${this.tx}`;
    }

    @computed public get getNote(): string {
        return notesStore.notes[this.getNoteKey] || '';
    }
}
