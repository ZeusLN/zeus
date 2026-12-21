import { observable, computed } from 'mobx';
import BaseModel from './BaseModel';

export default class NodeInfo extends BaseModel {
    declare chains?: Array<any>;
    declare uris?: Array<string>;
    declare alias?: string;
    declare num_active_channels?: number;
    declare num_inactive_channels?: number;
    declare version?: string;
    declare pubkey?: string;
    declare identity_pubkey?: string;
    declare num_peers?: number;
    declare synced_to_chain?: boolean;
    @observable testnet?: boolean;
    @observable regtest?: boolean;
    @observable signet?: boolean;
    @observable mutinynet?: boolean;
    @observable shrincsnet?: boolean;
    declare block_hash?: string;
    @observable block_height?: number;
    declare best_header_timestamp?: string;
    // c-lightning
    declare id?: string;
    @observable network?: string;
    @observable blockheight?: number;
    declare address?: Array<any>;
    declare api_version?: string;

    @computed public get nodeId(): string {
        return this.id || this.pubkey || this.identity_pubkey || '';
    }

    // LND sets the deprecated testnet bool on testnet4 too and reports
    // 'testnet4' in chains; CLN reports 'testnet4' in network only
    @computed public get isTestNet4(): boolean {
        return (
            this.network === 'testnet4' ||
            (this.chains &&
                this.chains[0] &&
                this.chains[0].network === 'testnet4') ||
            false
        );
    }

    @computed public get isTestNet(): boolean {
        return (
            this.testnet ||
            this.isTestNet4 ||
            this.network === 'testnet' ||
            (this.chains &&
                this.chains[0] &&
                this.chains[0].network === 'testnet')
        );
    }

    @computed public get isRegTest(): boolean {
        return (
            this.regtest ||
            this.network === 'regtest' ||
            (this.chains &&
                this.chains[0] &&
                this.chains[0].network === 'regtest')
        );
    }

    @computed public get isSigNet(): boolean {
        return (
            this.signet ||
            this.network === 'signet' ||
            (this.chains &&
                this.chains[0] &&
                this.chains[0].network === 'signet')
        );
    }

    @computed public get isMutinynet(): boolean {
        return this.mutinynet || false;
    }

    @computed public get isShrincsnet(): boolean {
        return this.shrincsnet || false;
    }

    @computed public get isMainNet(): boolean {
        return (
            !this.isTestNet &&
            !this.isRegTest &&
            !this.isSigNet &&
            !this.isMutinynet &&
            !this.isShrincsnet
        );
    }

    @computed public get currentBlockHeight(): Number {
        return this.block_height || this.blockheight || 0;
    }

    @computed public get getURIs(): Array<string> {
        // lnd
        if (this.uris) {
            return this.uris;
        }

        // c-lightning
        const uris: any[] = [];
        this.address &&
            this.address.forEach((uri) => {
                uris.push(`${this.id}@${uri.address}:${uri.port}`);
            });
        return uris;
    }

    @computed public get getPubkey(): string {
        return this.pubkey || this.identity_pubkey || '';
    }
}
