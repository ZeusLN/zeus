import BaseModel from './BaseModel';
import type { PqChannelProtectionTier } from '../utils/ChannelCryptoUtils';

export interface AdditionalChannel {
    node_pubkey_string: string;
    host: string;
    local_funding_amount: string;
    satAmount: string | number;
}

export default class OpenChannelRequest extends BaseModel {
    public declare min_confs?: number;
    public declare spend_unconfirmed?: boolean;
    public declare remote_csv_delay?: number;
    public declare node_pubkey_string: string;
    public declare node_pubkey?: any;
    public declare push_sat?: string;
    public declare target_conf?: number;
    public declare sat_per_byte?: string; // deprecated
    public declare sat_per_vbyte?: string;
    public declare private?: boolean;
    public declare min_htlc_msat?: string;
    public declare local_funding_amount: string;
    public declare host?: string;
    public declare id?: string;
    public declare satoshis?: string;
    public declare utxos?: string[];
    public declare privateChannel?: boolean;
    public declare scidAlias?: boolean;
    public declare simpleTaprootChannel?: boolean;
    public declare pqChannelPolicy?: PqChannelProtectionTier;
    public declare fundMax?: boolean;
    public declare close_address?: string;
    // note-to-self lnd stores with the channel (lnd 0.17+)
    public declare memo?: string;
    // external accoutn funding
    public declare account?: string;
    public declare funding_shim?: {
        psbt_shim: {
            pending_chan_id: any;
            base_psbt: string;
            no_publish?: boolean;
        };
    };
    public declare additionalChannels?: Array<AdditionalChannel>;

    constructor(data?: any) {
        super(data);
        this.id = data.node_pubkey_string || data.node_pubkey;
        this.satoshis = data.local_funding_amount;
    }
}
