import { observable, computed } from 'mobx';
import BaseModel from './BaseModel';

interface Outpoint {
    output_index: number;
    txid_bytes: string;
    txid_str: string;
}

export default class Utxo extends BaseModel {
    @observable address: string;
    declare account: string;
    declare confirmations?: string | number;
    declare outpoint: Outpoint;
    declare txid: string;
    declare output: string | number;
    declare pk_script: string;
    declare amount_sat: number | string;
    declare value: number | string;
    // CLR
    declare scriptpubkey?: string;
    declare status: string;
    declare reserved: boolean;
    declare blockheight: number;
    declare amount_msat: number;

    @computed public get isUnconfirmed(): boolean {
        return this.getConfs <= 0;
    }

    @computed public get getAmount(): number | string {
        return this.amount_sat || this.value || Number(this.amount_msat) / 1000;
    }

    @computed public get getConfs(): number {
        return Number(this.confirmations) || 0;
    }

    @computed public get getOutpoint(): string {
        return this.outpoint && this.outpoint.txid_str
            ? `${this.outpoint.txid_str}:${this.outpoint.output_index}`
            : `${this.txid}:${this.output}`;
    }
}
