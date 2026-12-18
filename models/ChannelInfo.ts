import { computed } from 'mobx';
import BaseModel from './BaseModel';

export interface RoutingPolicy {
    time_lock_delta: number;
    min_htlc: string;
    fee_base_msat: string;
    fee_rate_milli_msat: string;
    inbound_fee_base_msat?: string;
    inbound_fee_rate_milli_msat?: string;
    disabled: boolean;
    max_htlc_msat: string;
    last_update?: number;
}

export default class ChannelInfo extends BaseModel {
    declare channel_id?: string;
    declare chan_point?: string;
    declare last_update?: number;
    declare node1_pub?: string;
    declare node2_pub?: string;
    declare node_1_pub?: string;
    declare node_2_pub?: string;
    declare capacity?: string;
    declare node1_policy?: RoutingPolicy;
    declare node2_policy?: RoutingPolicy;
    declare node_1_policy?: RoutingPolicy;
    declare node_2_policy?: RoutingPolicy;

    // CLNRest
    declare channel_flags?: number;
    declare message_flags?: number;
    declare features?: string;
    declare direction?: number;
    declare source?: string;
    declare destination?: string;
    declare public?: boolean;
    declare active?: boolean;
    declare amount_msat?: number;
    declare short_channel_id?: string;
    declare delay: number;
    declare htlc_minimum_msat: number;
    declare htlc_maximum_msat: number;
    declare base_fee_millisatoshi: number;
    declare fee_per_millionth: number;

    @computed
    public get node1Policy(): RoutingPolicy | undefined {
        return this.node_1_policy || this.node1_policy;
    }

    @computed
    public get node2Policy(): RoutingPolicy | undefined {
        return this.node_2_policy || this.node2_policy;
    }

    @computed
    public get node1Pub(): string {
        return this.node_1_pub || this.node1_pub || this.source || '';
    }

    @computed
    public get node2Pub(): string {
        return this.node_2_pub || this.node2_pub || this.destination || '';
    }
}
