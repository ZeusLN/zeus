import { computed } from 'mobx';
import BaseModel from './BaseModel';
import DateTimeUtils from './../utils/DateTimeUtils';

export default class ForwardEvent extends BaseModel {
    declare amt_out: string;
    declare amt_in: string;
    declare chan_id_out: string;
    declare chan_id_in: string;
    declare fee: string;
    declare fee_msat: string;
    declare timestamp: string;

    // CLNRest
    declare created_index: string;
    declare in_channel: string;
    declare in_msat: string;
    declare status: string;
    declare received_time: string;
    declare in_htlc_id: string;
    declare out_channel: string;
    declare out_htlc_id: string;
    declare updated_index: string;
    declare style: string;
    declare out_msat: string;
    declare resolved_time: string;
    declare failcode: string;
    declare failreason: string;

    @computed public get getTime(): string {
        return DateTimeUtils.listFormattedDate(
            this.timestamp || this.resolved_time || 0
        );
    }

    @computed public get getDateShort(): string | Date {
        return DateTimeUtils.listFormattedDateShort(
            this.timestamp || this.resolved_time || 0
        );
    }

    @computed public get amtOut(): string | number {
        return this.amt_out || Number(this.out_msat) / 1000;
    }

    @computed public get feeSat(): number {
        // LND and LNC carry fee_msat and fee (sats); CLN carries fee_msat
        if (this.fee_msat != null) return Number(this.fee_msat) / 1000;
        return Number(this.fee) || 0;
    }

    @computed public get inChannelId(): string {
        return this.in_channel || this.chan_id_in;
    }

    @computed public get outChannelId(): string {
        return this.out_channel || this.chan_id_out;
    }

    @computed public get inAmt(): number {
        return Number(this.amt_in) || Number(this.in_msat) / 1000;
    }

    @computed public get outAmt(): number {
        return Number(this.amt_out) || Number(this.out_msat) / 1000;
    }
}
