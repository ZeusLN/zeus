const bitcoin = require('bitcoinjs-lib');
import { action, observable, reaction, runInAction } from 'mobx';
import BigNumber from 'bignumber.js';
// leave as is, do not do tree-shaking
import { chain } from 'lodash';
import { randomBytes } from 'react-native-randombytes';

import Channel from '../models/Channel';
import ClosedChannel from '../models/ClosedChannel';
import ChannelInfo, { RoutingPolicy } from '../models/ChannelInfo';
import FundedPsbt from '../models/FundedPsbt';
import Peer from '../models/Peer';

import OpenChannelRequest from '../models/OpenChannelRequest';
import CloseChannelRequest from '../models/CloseChannelRequest';

import BalanceStore from './BalanceStore';
import SettingsStore from './SettingsStore';

import BackendUtils from '../utils/BackendUtils';
import { localeString } from '../utils/LocaleUtils';
import { errorToUserFriendly } from '../utils/ErrorUtils';
import { getCooperativeCloses, getForceCloses } from '../utils/BalanceUtils';
import {
    findChannelByMemo,
    getFundingOutpoints,
    makeOpenMemo,
    signingKeepsTxid
} from '../utils/ChannelOpenUtils';
import { isRequestTimeout } from '../utils/RequestTimeoutUtils';

interface ChannelInfoIndex {
    [key: string]: ChannelInfo;
}

interface PendingHTLC {
    incoming: boolean;
    amount: number | string;
    hash_lock: string;
    expiration_height: number;
    htlc_index?: number;
    forwarding_channel?: number;
    forwarding_htlc_index?: number;
}

// openChannelStream has no request timeout on LND REST (WebSocket),
// embedded LND or LNC (stream listeners), unlike openChannelSync. A stream
// that never yields psbt_fund would keep its open counted in
// syncOpensInFlight for good, so it is given up after this long. Nothing
// is spent before ZEUS funds the PSBT, so a late psbt_fund is dropped and
// its shim cancelled.
const OPEN_CHANNEL_STREAM_TIMEOUT_MS = 60000;

// How long a batch waits for its earlier channels to turn pending before
// it gives up without publishing anything.
const CHAN_PENDING_TIMEOUT_MS = 60000;

// Ends lnd's PSBT funding flow for a shim ZEUS will not fund, so the node
// and the peer drop the pending channel instead of waiting for lnd's own
// PSBT timeout. Best effort: lnd refuses it when it holds no funding
// intent for the id (the flow already ended or has not started), and it
// never spends anything.
const cancelShim = (pending_chan_id: string) =>
    Promise.resolve()
        .then(() =>
            BackendUtils.fundingStateStep({ shim_cancel: { pending_chan_id } })
        )
        .catch((error: any) =>
            console.log('Could not cancel the funding shim', error)
        );

// Gives inputs fundPsbt leased back to the wallet instead of leaving them
// locked until the lease expires. Best effort: lnd makes an output
// spendable again only if it is still unspent.
const releaseLeases = (lockedUtxos: Array<any>) =>
    lockedUtxos.forEach(({ id, outpoint }) =>
        Promise.resolve()
            .then(() => BackendUtils.releaseOutput({ id, outpoint }))
            .catch((error: any) =>
                console.log('Could not release a leased input', error)
            )
    );

// shim_cancel does not stop a channel that passed psbt_verify: lnd goes
// on to send the peer funding_created, and once the peer signs (the
// stream's chan_pending) lnd records the channel and keeps it pending,
// waiting for a funding transaction ZEUS will not publish. lnd can
// abandon it only from then on; before that abandonChannel fails and
// records nothing, so callers wait for chan_pending first. Each such
// channel adds to the anchor reserve while peers that allow one pending
// channel refuse new ones. lnd rejects pending_funding_shim_only for
// these channels ("not externally funded or not pending"), because it
// counts only channels with a thaw height as shim funded and a PSBT
// shim sets none. So this sends i_know_what_i_am_doing instead, which
// removes the channel from this node only; the peer drops it on its own
// timeout. That is safe only while no funding transaction can exist:
// callers run it before psbt_finalize, and until then the signed PSBT
// never leaves ZEUS. Best effort.
const abandonVerifiedChannels = (
    psbt: string,
    fundingAddresses: Array<string>
) => {
    let outpoints: Array<{ funding_txid_str: string; output_index: number }>;
    try {
        outpoints = getFundingOutpoints(psbt, fundingAddresses);
    } catch (error: any) {
        console.log('Could not read the funding outpoints', error);
        return;
    }
    outpoints.forEach(({ funding_txid_str, output_index }) =>
        Promise.resolve()
            .then(() =>
                BackendUtils.abandonChannel([
                    funding_txid_str,
                    String(output_index),
                    // pending_funding_shim_only
                    false,
                    // i_know_what_i_am_doing
                    true
                ])
            )
            .catch((error: any) =>
                console.log('Could not abandon a verified channel', error)
            )
    );
};

// lnd publishes a batch's funding transaction once the final channel's
// peer has signed, without checking the other channels. A channel whose
// peer has not signed its commitment transaction (chan_pending) would get
// a funding output that only the peer can help recover. So this resolves
// once the stream of every channel in chanPending has reported
// chan_pending. It rejects once they have all settled if any failed, at
// once if a backend gave no way to tell, and after
// CHAN_PENDING_TIMEOUT_MS, with the first failure if there was one by
// then. onLatePending gets each channel that turns pending after the
// timeout.
const waitForChanPending = (
    chanPending: { [pendingChanId: string]: Promise<any> | undefined },
    onLatePending: (pendingChanId: string) => void
) =>
    new Promise<void>((resolve, reject) => {
        const notPending = () =>
            new Error(localeString('stores.ChannelsStore.batchNotPending'));
        const ids = Object.keys(chanPending);
        if (ids.some((id) => typeof chanPending[id]?.then !== 'function')) {
            reject(notPending());
            return;
        }
        let failed = false;
        let failure: any;
        let timedOut = false;
        const timeoutId = setTimeout(() => {
            timedOut = true;
            // a peer that already failed tells the user more than the
            // timeout of another one
            reject(failed ? failure : notPending());
        }, CHAN_PENDING_TIMEOUT_MS);
        Promise.all(
            ids.map((id) =>
                (chanPending[id] as Promise<any>).then(
                    () => {
                        if (timedOut) onLatePending(id);
                    },
                    (error: any) => {
                        if (failed) return;
                        failed = true;
                        failure = error || notPending();
                    }
                )
            )
        ).then(() => {
            clearTimeout(timeoutId);
            if (failed) reject(failure);
            else resolve();
        });
    });

const openChannelStreamWithTimeout = (request: OpenChannelRequest) => {
    // the request object is reused for every stream of a batch
    const pendingChanId: string | undefined =
        request.funding_shim?.psbt_shim?.pending_chan_id;
    return new Promise<any>((resolve, reject) => {
        let timedOut = false;
        const timeoutId = setTimeout(() => {
            timedOut = true;
            reject(
                new Error(
                    localeString('stores.ChannelsStore.openStreamTimeout')
                )
            );
        }, OPEN_CHANNEL_STREAM_TIMEOUT_MS);
        BackendUtils.openChannelStream(request).then(
            (data: any) => {
                clearTimeout(timeoutId);
                // the funding intent exists now, so a cancel sent at the
                // timeout may have come too early
                if (timedOut && pendingChanId) cancelShim(pendingChanId);
                resolve(data);
            },
            (error: any) => {
                clearTimeout(timeoutId);
                reject(error);
            }
        );
    });
};

export enum ChannelsType {
    Open = 0,
    Pending = 1,
    Closed = 2
}

export enum ChannelsView {
    Channels = 'channels',
    Peers = 'peers'
}

interface aliases {
    [index: string]: string;
}

const fixedAliases: aliases = {
    '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581':
        'Olympus by ZEUS'
};

// Keys for what a PSBT or raw transaction spends and pays, or null if it does
// not parse: a sorted "txid:vout" per outpoint spent, then an
// "out:script:value" per output. Outputs stay in transaction order, since the
// output index is part of the channel's funding outpoint.
const fundingTxKeys = (
    tx: { psbt: string } | { txHex: string }
): Array<string> | null => {
    try {
        let inputs: Array<{ hash: Uint8Array; index: number }>;
        let outputs: Array<{ script: Uint8Array; value: number }>;
        if ('psbt' in tx) {
            const psbt = bitcoin.Psbt.fromBase64(tx.psbt);
            inputs = psbt.txInputs;
            outputs = psbt.txOutputs;
        } else {
            const transaction = bitcoin.Transaction.fromHex(tx.txHex);
            inputs = transaction.ins;
            outputs = transaction.outs;
        }
        const hex = (bytes: Uint8Array) => Buffer.from(bytes).toString('hex');
        return [
            ...inputs
                .map((input) => `${hex(input.hash)}:${input.index}`)
                .sort(),
            ...outputs.map(
                (output) => `out:${hex(output.script)}:${output.value}`
            )
        ];
    } catch (e) {
        return null;
    }
};
ChannelsView;

export default class ChannelsStore {
    @observable public loading = false;
    @observable public error = false;
    @observable public errorPeerConnect = false;
    @observable public errorMsgChannel: string | null;
    @observable public errorMsgPeer: string | null;
    @observable public errorListPeers: string | null;
    @observable public errorDisconnectPeer: string | null;
    @observable public nodes: any = {};
    @observable public aliasesByChannelId: aliases = {};
    @observable public aliasesByPubkey: aliases = { ...fixedAliases };
    @observable public channels: Array<Channel> = [];
    @observable public pendingChannels: Array<Channel> = [];
    @observable public closedChannels: Array<Channel> = [];
    @observable public output_index: number | null;
    @observable public funding_txid_str: string | null;
    @observable public openingChannel = false;
    @observable public connectingToPeer = false;
    @observable public errorOpenChannel = false;
    @observable public peerSuccess = false;
    @observable public channelSuccess = false;
    // an open timed out and the channel was not found; it may still have
    // been opened, so OpenChannel does not submit again
    @observable public openOutcomeUnknown = false;
    // id of the current open; resetOpenChannel() and the next open change
    // it, so a late result (e.g. a timeout lookup) for an earlier open is
    // dropped
    private openChannelSeq = 0;
    private channelsFetchSeq = 0;
    private channelsResetEpoch = 0;
    // opens that have not settled yet: openChannelSync requests, including
    // the lookup after a timeout, and streamed opens until their funding
    // flow ends (opened, failed, or the PSBT handed to the user to sign).
    // resetOpenChannel() leaves this alone: leaving the screen does not stop
    // the node from opening the channel, so OpenChannel does not submit
    // again until they settle
    @observable public syncOpensInFlight = 0;
    @observable public closeChannelErr: string | null;
    @observable public closingChannel = false;
    // channel point of a channel the node closed although the close request
    // reported an error (LDK Node force closes when a cooperative close
    // fails). The channel is gone, so it can't be closed again
    @observable public closedByFailedCloseChannelPoint: string | null = null;
    @observable channelRequest: any;
    @observable public peers: Array<Peer> = [];
    // redesign
    @observable public largestChannelSats = 0;
    @observable public totalOutbound = 0;
    // Local balance sitting in channels that are currently inactive. These
    // sats cannot be routed right now but are not lost: the peer may be
    // momentarily disconnected. Tracked separately so callers can tell
    // "no money" apart from "money you cannot reach at this instant".
    @observable public totalOutboundOffline = 0;
    // Whether a channel fetch has ever succeeded for this node. Callers use
    // it to decide if the totals above are meaningful; it says nothing about
    // whether there is any capacity.
    @observable public hasChannelData = false;
    // The same for the pending channels, which are fetched separately: either
    // fetch can fail or still be out when the other has succeeded.
    @observable public hasPendingChannelData = false;
    @observable public totalInbound = 0;
    @observable public totalOffline = 0;
    @observable public chanInfo: ChannelInfoIndex = {};
    @observable public channelsType = ChannelsType.Open;
    @observable public channelsView: ChannelsView = ChannelsView.Channels;
    // enriched
    @observable public enrichedChannels: Array<Channel> = [];
    @observable public enrichedPendingChannels: Array<Channel> = [];
    @observable public enrichedClosedChannels: Array<Channel> = [];
    // search and sort
    @observable public search: string = '';
    @observable public filteredChannels: Array<Channel> = [];
    @observable public filteredPendingChannels: Array<Channel> = [];
    @observable public filteredClosedChannels: Array<Channel> = [];
    @observable public filteredPeers: Array<Peer> = [];
    @observable public filterOptions: Array<string> = [];
    @observable public sort = {
        param: 'channelCapacity',
        dir: 'DESC',
        type: 'numeric'
    };
    @observable public showChannelsSearch: boolean = false;
    @observable public showPeersSearch: boolean = false;
    // aliasMap
    @observable public aliasMap = observable.map({});
    // external account funding
    @observable public funded_psbt: string = '';
    @observable public pending_chan_ids: Array<string> = [];
    // inputs and outputs of the funding PSBT handed to the user for signing
    @observable public pending_funding_tx_keys: Array<string> = [];
    // pending HTLCs
    @observable public pendingHTLCs: Array<PendingHTLC> = [];
    @observable public haveAnnouncedChannels = false;

    settingsStore: SettingsStore;
    balanceStore: BalanceStore;

    constructor(settingsStore: SettingsStore, balanceStore: BalanceStore) {
        this.settingsStore = settingsStore;
        this.balanceStore = balanceStore;

        reaction(
            () => this.channelRequest,
            () => {
                if (this.channelRequest) {
                    const chanReq = new OpenChannelRequest(this.channelRequest);
                    this.openChannel(chanReq);
                }
            }
        );

        reaction(
            () => this.channels,
            async (channels) => {
                if (channels) {
                    const resetEpoch = this.channelsResetEpoch;
                    const isCurrent = () =>
                        resetEpoch === this.channelsResetEpoch &&
                        this.channels === channels;
                    const enriched = await this.enrichChannels(
                        channels,
                        true,
                        isCurrent
                    );
                    if (!isCurrent()) return;
                    runInAction(() => {
                        this.enrichedChannels = enriched;
                        this.filterChannels();
                    });
                }
            }
        );

        reaction(
            () => this.pendingChannels,
            async (pendingChannels) => {
                if (pendingChannels) {
                    const resetEpoch = this.channelsResetEpoch;
                    const isCurrent = () =>
                        resetEpoch === this.channelsResetEpoch &&
                        this.pendingChannels === pendingChannels;
                    const enriched = await this.enrichChannels(
                        pendingChannels,
                        false,
                        isCurrent
                    );
                    if (!isCurrent()) return;
                    runInAction(() => {
                        this.enrichedPendingChannels = enriched;
                        this.filterPendingChannels();
                    });
                }
            }
        );

        reaction(
            () => this.closedChannels,
            async (closedChannels) => {
                if (closedChannels) {
                    const resetEpoch = this.channelsResetEpoch;
                    const isCurrent = () =>
                        resetEpoch === this.channelsResetEpoch &&
                        this.closedChannels === closedChannels;
                    const enriched = await this.enrichChannels(
                        closedChannels,
                        false,
                        isCurrent
                    );
                    if (!isCurrent()) return;
                    runInAction(() => {
                        this.enrichedClosedChannels = enriched;
                        this.filterClosedChannels();
                    });
                }
            }
        );
    }

    @action
    public resetOpenChannel = (silent?: boolean) => {
        this.openChannelSeq++;
        this.loading = false;
        this.error = false;
        if (!silent) {
            this.errorMsgPeer = null;
            this.errorPeerConnect = false;
            this.connectingToPeer = false;
            this.peerSuccess = false;
        }
        this.errorMsgChannel = null;
        this.output_index = null;
        this.funding_txid_str = null;
        this.openingChannel = false;
        this.errorOpenChannel = false;
        this.openOutcomeUnknown = false;
        this.channelSuccess = false;
        this.channelRequest = null;
        this.funded_psbt = '';
    };

    // Kept out of resetOpenChannel: the PSBT and TxHex screens read it to
    // hand a signed funding transaction back to LND, so it has to survive
    // form resets until the funding flow ends.
    @action
    public resetPendingChannels = () => {
        this.pending_chan_ids = [];
        this.pending_funding_tx_keys = [];
    };

    // Ends the funding flow of the pending channels LND has finalized.
    // Another open can start while psbt_finalize is pending. Then the store
    // holds that open's channels, or none yet, and nothing is reset: a reset
    // would drop the newer open or the funding PSBT it handed out.
    @action
    public resetFinalizedChannels = (pending_chan_ids: Array<string>) => {
        if (pending_chan_ids.join() !== this.pending_chan_ids.join()) return;
        this.resetOpenChannel();
        this.resetPendingChannels();
    };

    // The pending channels a signed PSBT or raw transaction funds, or none.
    // The PSBT and TxHex screens also show unrelated transactions (a send
    // from an external account, a scanned PSBT, a sweep), and an abandoned
    // funding flow leaves its IDs behind. Only a transaction with the inputs
    // and outputs of the PSBT we handed out goes back to LND's funding
    // flow; LND requires the signed transaction to be that one. A send can
    // spend the same inputs, so the outputs are compared too.
    public pendingChanIdsFor = (
        tx: { psbt: string } | { txHex: string }
    ): Array<string> => {
        if (this.pending_funding_tx_keys.length === 0) return [];
        const keys = fundingTxKeys(tx);
        if (!keys || keys.join() !== this.pending_funding_tx_keys.join()) {
            return [];
        }
        return this.pending_chan_ids;
    };

    public clearCloseChannelErr = () => {
        this.closeChannelErr = null;
    };

    @action
    public reset = () => {
        this.channelsFetchSeq++;
        this.channelsResetEpoch++;
        this.resetOpenChannel();
        this.resetPendingChannels();
        this.hasChannelData = false;
        this.hasPendingChannelData = false;
        this.haveAnnouncedChannels = false;
        this.nodes = {};
        this.channels = [];
        this.pendingChannels = [];
        this.closedChannels = [];
        this.enrichedChannels = [];
        this.enrichedPendingChannels = [];
        this.enrichedClosedChannels = [];
        this.filteredChannels = [];
        this.filteredPendingChannels = [];
        this.filteredClosedChannels = [];
        this.filteredPeers = [];
        this.largestChannelSats = 0;
        this.totalOutbound = 0;
        this.totalOutboundOffline = 0;
        this.totalInbound = 0;
        this.totalOffline = 0;
        this.channelsType = ChannelsType.Open;
        this.pendingHTLCs = [];
        this.peers = [];
    };

    @action
    public setSearch = (query: string) => {
        this.search = query;
        this.filterChannels();
        this.filterPendingChannels();
        this.filterClosedChannels();
        this.filterPeers();
    };

    @action
    public setSort = (value: any) => {
        this.sort = value;
        if (this.channelsView === ChannelsView.Channels) {
            this.filterChannels();
            this.filterPendingChannels();
            this.filterClosedChannels();
        } else {
            this.filterPeers();
        }
    };

    @action
    public setFilterOptions = (options: string[]) => {
        this.filterOptions = options;
        this.filterChannels();
        this.filterPendingChannels();
        this.filterClosedChannels();
    };

    private filter = (
        items: Array<Channel | Peer>,
        type: 'channel' | 'peer'
    ) => {
        const query = this.search.toLocaleLowerCase();

        let filtered = items;

        if (type === 'channel') {
            filtered = (items as Channel[])
                .filter(
                    (channel) =>
                        channel.alias?.toLowerCase().includes(query) ||
                        channel.remotePubkey?.toLowerCase().includes(query) ||
                        channel.channelId
                            ?.toString()
                            ?.toLowerCase()
                            .includes(query)
                )
                .filter(
                    (channel) =>
                        (!this.filterOptions?.includes('unannounced') &&
                            !this.filterOptions?.includes('announced')) ||
                        this.filterOptions?.includes(
                            channel.private ? 'unannounced' : 'announced'
                        )
                )
                .filter(
                    (channel) =>
                        (!this.filterOptions?.includes('online') &&
                            !this.filterOptions?.includes('offline')) ||
                        this.filterOptions?.includes(
                            channel.active ? 'online' : 'offline'
                        )
                );
        }

        if (type === 'peer') {
            filtered = (items as Peer[]).filter(
                (peer) =>
                    this.nodes[peer.pubkey]?.alias
                        ?.toLowerCase()
                        .includes(query) ||
                    peer.alias?.toLowerCase().includes(query) ||
                    peer.pubkey?.toLowerCase().includes(query)
            );
        }

        const sorted = filtered.sort((a: any, b: any) => {
            const param = this.sort?.param;
            const dir = this.sort?.dir;
            const sortType = this.sort?.type;
            const isPeerType = type === 'peer';

            if (!param || !dir || !sortType) return 0;

            const getSortValue = (item: any) => {
                if (isPeerType && param === 'alias') {
                    return (
                        this.nodes[item.pubkey]?.alias ||
                        item.alias ||
                        item.pubkey ||
                        ''
                    )
                        .toString()
                        .toLowerCase();
                }

                return item[param]?.toString().toLowerCase() || '';
            };

            const aVal = getSortValue(a);
            const bVal = getSortValue(b);

            if (sortType === 'numeric') {
                const aNum = Number(aVal) || 0;
                const bNum = Number(bVal) || 0;
                return dir === 'DESC' ? bNum - aNum : aNum - bNum;
            } else {
                if (!aVal && !bVal) return 0;
                if (!aVal) return dir === 'DESC' ? -1 : 1;
                if (!bVal) return dir === 'DESC' ? 1 : -1;
                return dir === 'DESC'
                    ? bVal.localeCompare(aVal)
                    : aVal.localeCompare(bVal);
            }
        });

        return sorted;
    };

    private filterChannels = () => {
        this.filteredChannels = this.filter(
            this.enrichedChannels,
            'channel'
        ) as Channel[];
    };

    private filterPendingChannels = () => {
        this.filteredPendingChannels = this.filter(
            this.enrichedPendingChannels,
            'channel'
        ) as Channel[];
    };

    private filterClosedChannels = () => {
        this.filteredClosedChannels = this.filter(
            this.enrichedClosedChannels,
            'channel'
        ) as Channel[];
    };

    private filterPeers = () => {
        this.filteredPeers = this.filter(this.peers, 'peer') as Peer[];
    };

    public getNodeInfo = (
        pubkey: string,
        isCurrent: () => boolean = () => true
    ) => {
        const resetEpoch = this.channelsResetEpoch;
        const active = () =>
            resetEpoch === this.channelsResetEpoch && isCurrent();
        if (!active()) return Promise.resolve(undefined);
        this.loading = true;

        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise((_, reject) => {
            timeoutId = setTimeout(() => reject(new Error('Timeout')), 10000);
        });

        return Promise.race([
            timeoutPromise,
            BackendUtils.getNodeInfo([pubkey])
        ])
            .then((data: any) => {
                if (timeoutId) clearTimeout(timeoutId);
                if (!active()) return undefined;
                runInAction(() => {
                    this.loading = false;
                    if (data?.node?.alias)
                        this.aliasMap.set(pubkey, data.node.alias);
                });
                return data.node;
            })
            .catch(() => {
                if (timeoutId) clearTimeout(timeoutId);
                if (!active()) return undefined;
                runInAction(() => {
                    this.loading = false;
                    this.aliasMap.set(pubkey, localeString('general.unknown'));
                });
            });
    };

    private enrichChannels = async (
        channels: Array<Channel>,
        setPendingHtlcs?: boolean,
        isCurrent: () => boolean = () => true
    ): Promise<Channel[]> => {
        if (channels.length === 0 || !isCurrent()) return [];

        const channelsWithMissingAliases = channels?.filter(
            (c) =>
                c.channelId != null &&
                this.aliasesByChannelId[c.channelId] == null
        );
        const channelsWithMissingNodeInfos = channels?.filter(
            (c) => this.nodes[c.remotePubkey] == null
        );
        const publicKeysOfToBeLoadedNodeInfos = chain(
            channelsWithMissingAliases.concat(channelsWithMissingNodeInfos)
        )
            .map((c) => c.remotePubkey)
            .uniq()
            .value();

        this.loading = true;
        await Promise.all(
            publicKeysOfToBeLoadedNodeInfos.map(
                async (remotePubKey: string) => {
                    if (this.settingsStore.implementation !== 'cln-rest') {
                        const nodeInfo = await this.getNodeInfo(
                            remotePubKey,
                            isCurrent
                        );
                        if (!nodeInfo || !isCurrent()) return;
                        runInAction(() => {
                            this.nodes[remotePubKey] = nodeInfo;
                        });
                    }
                }
            )
        );

        if (!isCurrent()) return [];

        runInAction(() => {
            for (const channel of channelsWithMissingAliases) {
                const nodeInfo = this.nodes[channel.remotePubkey];
                const alias =
                    nodeInfo?.alias || fixedAliases[channel.remotePubkey];
                if (alias) {
                    this.aliasesByChannelId[channel.channelId!] = alias;
                    this.aliasesByPubkey[channel.remotePubkey] = alias;
                }
            }

            if (setPendingHtlcs) this.pendingHTLCs = [];

            for (const channel of channels) {
                if (channel.alias == null) {
                    channel.alias =
                        this.nodes[channel.remotePubkey]?.alias ||
                        this.aliasesByChannelId[channel.channelId!];
                }
                channel.displayName =
                    channel.alias ||
                    channel.remotePubkey ||
                    channel.channelId ||
                    localeString('models.Channel.unknownId');

                if (BackendUtils.isLNDBased() && setPendingHtlcs) {
                    channel.pending_htlcs?.forEach((htlc: any) => {
                        htlc.channelDisplayName = channel.displayName;
                    });

                    this.pendingHTLCs.push(...channel.pending_htlcs);
                }
            }
            if (this.pendingHTLCs.length > 0) {
                console.log('Pending HTLCs', this.pendingHTLCs);
            }

            this.loading = false;
        });

        if (
            this.settingsStore.implementation === 'ldk-node' &&
            setPendingHtlcs
        ) {
            try {
                const data = await BackendUtils.getPayments();
                if (!isCurrent()) return [];
                const pendingPayments = (data?.payments || []).filter(
                    (p: any) => p.status === 'IN_FLIGHT'
                );
                runInAction(() => {
                    for (const p of pendingPayments) {
                        this.pendingHTLCs.push({
                            incoming: false,
                            amount: p.value_sat || p.value || 0,
                            hash_lock: p.payment_hash || '',
                            expiration_height: 0
                        });
                    }
                });
            } catch (e) {
                console.log('LDK Node: Failed to fetch pending payments', e);
            }
        }

        return channels;
    };

    @action
    private getChannelsError = () => {
        this.hasChannelData = false;
        this.hasPendingChannelData = false;
        this.channels = [];
        this.largestChannelSats = 0;
        this.totalOutbound = 0;
        this.totalOutboundOffline = 0;
        this.totalInbound = 0;
        this.totalOffline = 0;
        this.error = true;
        this.loading = false;
        this.closingChannel = false;
    };

    @action
    public getChannels = (isCurrent: () => boolean = () => true) => {
        if (!isCurrent()) return Promise.resolve();
        const seq = ++this.channelsFetchSeq;
        const active = () => seq === this.channelsFetchSeq && isCurrent();
        this.loading = true;

        const loadPromises = [
            // The channel list and its totals are accumulated into locals and
            // published in one go once the fetch succeeds. Zeroing them up
            // front would make every refresh briefly report an empty wallet to
            // observers (payment method selection, Receive's inbound checks,
            // the channels header), and refreshes are frequent.
            BackendUtils.getChannels().then((data: any) => {
                if (!active()) return;
                const channels = data.channels.map(
                    (channel: any) => new Channel(channel)
                );
                let largestChannelSats = new BigNumber(0);
                let totalInbound = new BigNumber(0);
                let totalOutbound = new BigNumber(0);
                let totalOutboundOffline = new BigNumber(0);
                let totalOffline = new BigNumber(0);
                // Set here rather than after alias enrichment, which waits on
                // node info lookups (up to 10s each) and also runs for the
                // pending and closed lists. Receive reads this flag once when
                // it mounts to decide whether to add private route hints.
                let haveAnnouncedChannels = false;
                channels.forEach((channel: Channel) => {
                    if (!channel.private && channel.isActive)
                        haveAnnouncedChannels = true;
                    const channelRemoteBalance = new BigNumber(
                        channel.receivingCapacity
                    );
                    const channelLocalBalance = new BigNumber(
                        channel.sendingCapacity
                    );
                    const channelTotal =
                        channelRemoteBalance.plus(channelLocalBalance);
                    if (channelTotal.gt(largestChannelSats))
                        largestChannelSats = channelTotal;
                    if (!channel.isActive) {
                        totalOffline = totalOffline.plus(channelTotal);
                        totalOutboundOffline =
                            totalOutboundOffline.plus(channelLocalBalance);
                    } else {
                        totalInbound = totalInbound.plus(channelRemoteBalance);
                        totalOutbound = totalOutbound.plus(channelLocalBalance);
                    }
                });
                runInAction(() => {
                    this.largestChannelSats = largestChannelSats.toNumber();
                    this.totalInbound = totalInbound.toNumber();
                    this.totalOutbound = totalOutbound.toNumber();
                    this.totalOutboundOffline = totalOutboundOffline.toNumber();
                    this.totalOffline = totalOffline.toNumber();
                    this.haveAnnouncedChannels = haveAnnouncedChannels;
                    this.channels = channels;
                    this.hasChannelData = true;
                });
            })
        ];

        if (BackendUtils.supportsClosedChannels()) {
            loadPromises.push(
                BackendUtils.getClosedChannels().then((data: any) => {
                    if (!active()) return;
                    const closedChannels = data.channels.map(
                        (channel: any) => new ClosedChannel(channel)
                    );
                    this.closedChannels = closedChannels;
                })
            );
        }

        if (BackendUtils.supportsPendingChannels()) {
            loadPromises.push(
                BackendUtils.getPendingChannels().then((data: any) => {
                    if (!active()) return;
                    const pendingOpenChannels = data.pending_open_channels.map(
                        (pending: any) => {
                            pending.channel.pendingOpen = true;
                            pending.channel.confirmations_until_active =
                                pending.confirmations_until_active;
                            pending.channel.confirmation_height =
                                pending.confirmation_height;
                            return new Channel(pending.channel);
                        }
                    );
                    const pendingCloseChannels =
                        data.pending_closing_channels.map((pending: any) => {
                            pending.channel.pendingClose = true;
                            pending.channel.closing_txid = pending.closing_txid;
                            return new Channel(pending.channel);
                        });
                    const forceCloseChannels =
                        data.pending_force_closing_channels.map(
                            (pending: any) => {
                                pending.channel.blocks_til_maturity =
                                    pending.blocks_til_maturity;
                                pending.channel.forceClose = true;
                                pending.channel.closing_txid =
                                    pending.closing_txid;
                                return new Channel(pending.channel);
                            }
                        );
                    const waitCloseChannels = data.waiting_close_channels.map(
                        (pending: any) => {
                            pending.channel.closing = true;
                            return new Channel(pending.channel);
                        }
                    );
                    this.pendingChannels = pendingOpenChannels
                        .concat(pendingCloseChannels)
                        .concat(forceCloseChannels)
                        .concat(waitCloseChannels);
                    this.hasPendingChannelData = true;
                    // Push close-side limbo (cooperative close + force-close
                    // timelocks + waiting-close confirmations) to BalanceStore
                    // so BalancePane can render it next to pendingOpenBalance.
                    this.balanceStore.setPendingCloseBalance(
                        data.total_limbo_balance || 0,
                        getCooperativeCloses(data.waiting_close_channels),
                        getForceCloses(data.pending_force_closing_channels)
                    );
                })
            );
        }

        return Promise.all(loadPromises)
            .then(() => {
                if (!active()) return;
                runInAction(() => {
                    this.loading = false;
                    this.error = false;
                });
                return;
            })
            .catch(() => {
                if (!active()) return;
                this.getChannelsError();
            });
    };

    // For embedded LND: polls getChannels until at least one channel is online
    // This is useful because channels may take time to come online after node startup
    @action
    public getChannelsWithPolling = async (
        pollingIntervalMs: number = 3000,
        maxAttempts: number = 20
    ): Promise<void> => {
        let attempts = 0;

        const pollChannels = async (): Promise<void> => {
            attempts++;
            await this.getChannels();

            // If no open channels, no need to poll
            if (this.channels.length === 0) {
                return;
            }

            // Check if at least one channel is active (online)
            const hasActiveChannel = this.channels.some(
                (channel) => channel.isActive
            );

            if (hasActiveChannel) {
                return;
            }

            // If we've exceeded max attempts, stop polling
            if (attempts >= maxAttempts) {
                console.log(
                    'ChannelsStore: Max polling attempts reached, stopping poll'
                );
                return;
            }

            // Wait and try again
            await new Promise((resolve) =>
                setTimeout(resolve, pollingIntervalMs)
            );
            return pollChannels();
        };

        return pollChannels();
    };

    @action
    public closeChannel = async (
        channelPoint?: CloseChannelRequest,
        channelId?: string,
        satPerVbyte?: string,
        forceClose?: boolean | string,
        deliveryAddress?: string
    ) => {
        const closingChannelPoint = channelPoint
            ? `${channelPoint.funding_txid_str}:${channelPoint.output_index}`
            : null;
        // Another request would replace the error that explains the force
        // close with the backend's channel not found error
        if (
            closingChannelPoint &&
            closingChannelPoint === this.closedByFailedCloseChannelPoint
        ) {
            return true;
        }

        this.closeChannelErr = null;
        this.closingChannel = true;

        let urlParams: Array<any> = [];
        const implementation = this.settingsStore.implementation;

        if (implementation === 'cln-rest') {
            // Core Lightning
            urlParams = [channelId, forceClose];
        } else if (channelPoint) {
            // lnd
            const { funding_txid_str, output_index } = channelPoint;

            urlParams = [
                funding_txid_str,
                output_index,
                forceClose,
                satPerVbyte,
                deliveryAddress
            ];
        }

        if (
            implementation === 'lightning-node-connect' ||
            implementation === 'ldk-node'
        ) {
            // the LNC backend settles on close_pending, on an error, or after
            // its own timeout, and the LDK Node backend on the channelClosed
            // event or after its own timeout, so no forced resolution is
            // needed here. Forcing one would drop a cooperative close that
            // LDK turned into a force close after six seconds
            return await BackendUtils.closeChannel(urlParams)
                .then(() => {
                    this.handleChannelClose();
                    return true;
                })
                .catch((error: any) => {
                    if (error?.channelClosed) {
                        runInAction(() => {
                            this.closedByFailedCloseChannelPoint =
                                closingChannelPoint;
                        });
                    }
                    this.handleChannelCloseError(error);
                    return true;
                });
        } else {
            let settled = false;
            return await Promise.race([
                new Promise((resolve) => {
                    BackendUtils.closeChannel(urlParams)
                        .then(() => {
                            if (settled) return;
                            settled = true;
                            this.handleChannelClose();
                            resolve(true);
                        })
                        .catch((error: Error) => {
                            if (settled) return;
                            settled = true;
                            this.handleChannelCloseError(error);
                            resolve(true);
                        });
                }),
                // LND REST call tends to time out, so let's put a 6 second
                // forced resolution, as true errors will typically throw
                // before that time. The settled flag ensures the call's
                // eventual result (e.g. the 30s REST timeout on the
                // streaming close call) can't fire handlers after the
                // forced resolution has already succeeded
                new Promise(async (resolve) => {
                    await new Promise((res) => setTimeout(res, 6000));
                    if (!settled) {
                        settled = true;
                        this.handleChannelClose();
                    }
                    resolve(true);
                })
            ]);
        }
    };

    @action
    public handleChannelClose = () => {
        this.closeChannelErr = null;
        this.error = false;
        this.closingChannel = false;
        this.refreshAfterCloseAttempt();
    };

    @action
    public handleChannelCloseError = (error: Error) => {
        this.closeChannelErr = errorToUserFriendly(error);
        this.closingChannel = false;
        // The node can still close the channel after reporting an error,
        // e.g. when it negotiates the closing fee with the peer itself.
        // A failed close request says nothing about the channel list, so
        // it isn't cleared here. If the node is unreachable, the refresh
        // fails as well and clears it, like any failed channel fetch
        this.refreshAfterCloseAttempt();
    };

    // A close moves the channel from the open to the pending channels and
    // its funds from the lightning balance to the pending close balance.
    // Reloading only the channels would show those funds under both until
    // the next balance refresh.
    private refreshAfterCloseAttempt = () => {
        this.getChannels();
        this.balanceStore.getCombinedBalance();
    };

    @action
    public connectPeer = async (
        request: OpenChannelRequest,
        perm?: boolean,
        connectPeerOnly?: boolean,
        silent?: boolean
    ) => {
        // a silent connect is one ZEUS makes on its own (an LSP), so it
        // leaves the user's peer and open channel state alone, and does not
        // supersede the user's connect or open
        if (!silent) {
            this.resetOpenChannel();
            this.channelRequest = undefined;
            this.connectingToPeer = true;
        }
        // a connect that lands after the next reset must not start an open
        const seq = this.openChannelSeq;
        const isCurrent = () => seq === this.openChannelSeq;

        // additional channels only matter when opening, the connect-peer-only
        // mode hides them from the form
        const missingHost =
            !request.host ||
            (!connectPeerOnly &&
                request.additionalChannels?.some((channel) => !channel.host));

        if (missingHost) {
            // there is no address to dial, so surface an error
            // instead of sending the backend a malformed request
            if (!silent) {
                this.connectingToPeer = false;
                this.errorMsgPeer = localeString(
                    'views.OpenChannel.hostRequired'
                );
                this.errorPeerConnect = true;
            }
            return;
        }

        // connect to additional channel peers
        if (request.additionalChannels) {
            for (let i = 0; i < request.additionalChannels?.length; i++) {
                const channel = request.additionalChannels[i];
                await BackendUtils.connectPeer({
                    addr: {
                        pubkey: channel.node_pubkey_string,
                        host: channel.host
                    },
                    perm
                }).catch(() => {});
            }
        }

        return await new Promise((resolve, reject) => {
            BackendUtils.connectPeer({
                addr: {
                    pubkey: request.node_pubkey_string,
                    host: request.host
                },
                perm
            })
                .then(async () => {
                    runInAction(() => {
                        if (!silent) {
                            this.errorPeerConnect = false;
                            this.connectingToPeer = false;
                            this.errorMsgPeer = null;
                            this.peerSuccess = true;
                        }
                        if (!silent && !connectPeerOnly && isCurrent())
                            this.channelRequest = request;
                    });
                    resolve(true);
                })
                .catch((error: Error) => {
                    runInAction(() => {
                        if (!silent) {
                            this.connectingToPeer = false;
                            this.peerSuccess = false;
                            this.channelSuccess = false;
                        }
                        // handle error
                        if (
                            error &&
                            error.toString() &&
                            error.toString().includes('already')
                        ) {
                            if (!connectPeerOnly) {
                                if (!silent && isCurrent())
                                    this.channelRequest = request;
                            } else {
                                if (!silent) {
                                    this.errorMsgPeer =
                                        errorToUserFriendly(error);
                                    this.errorPeerConnect = true;
                                }
                            }
                            resolve(true);
                        } else {
                            const errorMsg = errorToUserFriendly(error);
                            if (!silent) {
                                this.errorMsgPeer = errorMsg;
                                this.errorPeerConnect = true;
                            }
                            reject(errorMsg);
                        }
                    });
                });
        });
    };

    @action
    public getPeers = async () => {
        this.loading = true;
        this.error = false;
        this.errorListPeers = null;

        try {
            const response = await BackendUtils.listPeers();
            runInAction(() => {
                this.peers = response.map((peerData: any) => {
                    return new Peer(peerData);
                });
                this.filterPeers();
                this.loading = false;
            });
        } catch (error: any) {
            runInAction(() => {
                this.error = true;
                this.errorListPeers =
                    error.message ??
                    localeString('views.ChannelsPane.peersFetchFailed');
                this.loading = false;
            });
        }
    };

    @action
    public disconnectPeer = async (pubkey: string) => {
        this.loading = true;
        this.error = false;
        this.errorDisconnectPeer = null;

        try {
            const isPeer = this.peers.find(
                (peer: Peer) => peer.pubkey === pubkey
            );

            if (!isPeer) {
                throw new Error(
                    localeString('views.ChannelsPane.peerNotFound')
                );
            }
            const res = await BackendUtils.disconnectPeer(pubkey);

            if (!res) {
                throw new Error(
                    localeString('views.ChannelsPane.peerNotConnected')
                );
            }

            runInAction(() => {
                this.peers = this.peers.filter(
                    (peer: Peer) => peer.pubkey !== pubkey
                );
                this.filterPeers();
                this.loading = false;
            });

            return true;
        } catch (error: any) {
            this.error = true;
            this.errorDisconnectPeer =
                error?.message?.message ||
                error?.message ||
                localeString('views.ChannelsPane.disconnectPeerFailed');
            this.loading = false;

            return false;
        }
    };

    private handleChannelOpen = (
        request: any,
        outputs: any,
        // the funding address lnd gave each pending_chan_id
        fundingAddresses: { [pendingChanId: string]: string },
        pendingChanIds: Array<string>,
        isCurrent: () => boolean,
        finish: () => void,
        // the chan_pending promise of each batch channel before the final
        // one
        chanPending: { [pendingChanId: string]: Promise<any> | undefined } = {}
    ) => {
        const { account, sat_per_vbyte, utxos } = request;

        const inputs: any = [];

        if (utxos) {
            utxos.forEach((input: any) => {
                const [txid_str, output_index] = input.split(':');
                inputs.push({
                    txid_str,
                    output_index: Number(output_index)
                });
            });
        }

        const fundPsbtRequest = {
            raw: {
                outputs,
                inputs
            },
            sat_per_vbyte: Number(sat_per_vbyte),
            spend_unconfirmed: true,
            account
        };

        // the inputs fundPsbt leased for the funding transaction
        let lockedUtxos: Array<any> = [];
        // the PSBT lnd accepted in a psbt_verify, if any, and the funding
        // addresses of the channels whose psbt_verify succeeded
        let verifiedPsbt: string | undefined;
        let verifiedAddresses: Array<string> = [];
        const markVerified = (psbt: string, pending_chan_id: string) => {
            verifiedPsbt = psbt;
            const address = fundingAddresses[pending_chan_id];
            if (address) verifiedAddresses.push(address);
        };
        // set just before psbt_finalize is called. From then on the
        // funding transaction may have been published and the PSBT may be
        // handed to the user, so nothing may be released or abandoned
        let finalizeSent = false;
        // a flow that ends before psbt_finalize has published nothing:
        // give the inputs back, end lnd's PSBT flow for the channels still
        // waiting for one, and abandon the channels lnd already verified
        const abandon = () => {
            if (finalizeSent) return;
            releaseLeases(lockedUtxos);
            lockedUtxos = [];
            pendingChanIds.forEach(cancelShim);
            if (verifiedPsbt && verifiedAddresses.length > 0) {
                abandonVerifiedChannels(verifiedPsbt, verifiedAddresses);
            }
            verifiedPsbt = undefined;
            verifiedAddresses = [];
        };

        BackendUtils.fundPsbt(fundPsbtRequest)
            .then(async (data: any) => {
                lockedUtxos = data.locked_utxos || [];
                let funded_psbt: string = new FundedPsbt(
                    data.funded_psbt
                ).getFormatted();

                // lnd records the channels verified with skip_finalize
                // under the unsigned transaction's txid, so a batch
                // whose signed transaction gets another txid would leave
                // them waiting on an outpoint that never confirms. Stop
                // before anything is signed or verified
                if (
                    pendingChanIds.length > 1 &&
                    !signingKeepsTxid(funded_psbt)
                ) {
                    throw new Error(
                        localeString(
                            'stores.ChannelsStore.batchNeedsNativeSegWit'
                        )
                    );
                }

                await BackendUtils.signPsbt({ funded_psbt })
                    .then((data: any) => {
                        if (data.signed_psbt) funded_psbt = data.signed_psbt;
                        return;
                    })
                    .catch((e: any) => {
                        console.log('signPsbt err', e);
                        return;
                    });

                const onLatePending = (pending_chan_id: string) => {
                    const address = fundingAddresses[pending_chan_id];
                    if (address) {
                        abandonVerifiedChannels(funded_psbt, [address]);
                    }
                };

                for (let i = 0; i < pendingChanIds.length - 1; i++) {
                    const pending_chan_id = pendingChanIds[i];
                    try {
                        await BackendUtils.fundingStateStep({
                            psbt_verify: {
                                funded_psbt,
                                pending_chan_id,
                                skip_finalize: true
                            }
                        });
                    } catch (error: any) {
                        // the channels verified so far may still be
                        // waiting for their peers to sign, and abandon()
                        // can only remove a channel lnd has recorded
                        const verified: {
                            [pendingChanId: string]: Promise<any> | undefined;
                        } = {};
                        pendingChanIds
                            .slice(0, i)
                            .forEach((id) => (verified[id] = chanPending[id]));
                        await waitForChanPending(verified, onLatePending).catch(
                            () => {}
                        );
                        throw error;
                    }
                    markVerified(funded_psbt, pending_chan_id);
                }

                // every earlier channel must be pending before the final
                // channel's psbt_finalize lets lnd publish. A failure
                // here ends in abandon(); a channel that turns pending
                // after the timeout is abandoned then
                await waitForChanPending(chanPending, onLatePending);

                const lastPendingChanId =
                    pendingChanIds[pendingChanIds.length - 1];
                BackendUtils.fundingStateStep({
                    psbt_verify: {
                        funded_psbt,
                        pending_chan_id: lastPendingChanId
                    }
                })
                    .then((data: any) => {
                        markVerified(funded_psbt, lastPendingChanId);
                        if (data.publish_error) {
                            const errorMsg = errorToUserFriendly(
                                data.publish_error
                            );
                            abandon();
                            runInAction(() => {
                                finish();
                                if (!isCurrent()) return;
                                this.errorMsgChannel = errorMsg;
                                this.output_index = null;
                                this.funding_txid_str = null;
                                this.errorOpenChannel = true;
                                this.openingChannel = false;
                                this.channelRequest = null;
                                this.peerSuccess = false;
                                this.channelSuccess = false;
                                this.resetPendingChannels();
                            });
                        } else {
                            const formattedPsbt = new FundedPsbt(
                                funded_psbt
                            ).getFormatted();

                            // no abandon() past this point, also when the
                            // call below throws
                            finalizeSent = true;
                            verifiedPsbt = undefined;
                            verifiedAddresses = [];

                            // Attempt finalize here
                            BackendUtils.fundingStateStep({
                                psbt_finalize: {
                                    signed_psbt: formattedPsbt,
                                    pending_chan_id:
                                        pendingChanIds[
                                            pendingChanIds.length - 1
                                        ]
                                }
                            })
                                .then((data: any) => {
                                    // a superseded open's PSBT is not
                                    // handed to the user. Its transaction
                                    // may have been published, so the shim
                                    // stays and only the leases go back
                                    if (data.publish_error && !isCurrent())
                                        releaseLeases(lockedUtxos);
                                    runInAction(() => {
                                        finish();
                                        if (!isCurrent()) return;
                                        if (data.publish_error) {
                                            this.setFundedPsbt(formattedPsbt);
                                            this.output_index = null;
                                            this.funding_txid_str = null;
                                            this.errorOpenChannel = true;
                                            this.openingChannel = false;
                                            this.channelRequest = null;
                                            this.peerSuccess = false;
                                            this.channelSuccess = false;
                                        } else {
                                            // success case
                                            this.errorOpenChannel = false;
                                            this.openingChannel = false;
                                            this.errorMsgChannel = null;
                                            this.channelRequest = null;
                                            this.channelSuccess = true;
                                            this.resetPendingChannels();
                                        }
                                    });
                                })
                                .catch(() => {
                                    if (!isCurrent())
                                        releaseLeases(lockedUtxos);
                                    runInAction(() => {
                                        finish();
                                        if (!isCurrent()) return;
                                        this.setFundedPsbt(formattedPsbt);
                                        this.output_index = null;
                                        this.funding_txid_str = null;
                                        this.errorOpenChannel = true;
                                        this.openingChannel = false;
                                        this.channelRequest = null;
                                        this.peerSuccess = false;
                                        this.channelSuccess = false;
                                    });
                                });
                        }
                    })
                    .catch((error: any) => {
                        const errorMsg = errorToUserFriendly(error);
                        abandon();
                        runInAction(() => {
                            finish();
                            if (!isCurrent()) return;
                            this.errorMsgChannel = errorMsg;
                            this.output_index = null;
                            this.funding_txid_str = null;
                            this.errorOpenChannel = true;
                            this.openingChannel = false;
                            this.channelRequest = null;
                            this.peerSuccess = false;
                            this.channelSuccess = false;
                            this.resetPendingChannels();
                        });
                    });
            })
            .catch((error: any) => {
                // fundPsbt failed (nothing leased), the batch's inputs
                // would change its txid, or a step before the last
                // psbt_verify failed
                const errorMsg = errorToUserFriendly(error);
                abandon();
                runInAction(() => {
                    finish();
                    if (!isCurrent()) return;
                    this.errorMsgChannel = errorMsg;
                    this.output_index = null;
                    this.funding_txid_str = null;
                    this.errorOpenChannel = true;
                    this.openingChannel = false;
                    this.channelRequest = null;
                    this.peerSuccess = false;
                    this.channelSuccess = false;
                    this.resetPendingChannels();
                });
            });
    };

    // The PSBT goes to the user for signing: remember what it spends and
    // pays so the signed transaction can be matched to the pending channels
    @action
    private setFundedPsbt = (psbt: string) => {
        this.funded_psbt = psbt;
        this.pending_funding_tx_keys = fundingTxKeys({ psbt }) || [];
    };

    @action
    private handleChannelOpenError = (
        error: Error,
        isCurrent: () => boolean,
        finish: () => void
    ) => {
        finish();
        if (!isCurrent()) return;
        this.errorMsgChannel = errorToUserFriendly(error);
        this.output_index = null;
        this.funding_txid_str = null;
        this.errorOpenChannel = true;
        this.openingChannel = false;
        this.channelRequest = null;
        this.peerSuccess = false;
        this.channelSuccess = false;
        this.connectingToPeer = false;
        this.resetPendingChannels();
    };

    @action
    private openChannel = (request: OpenChannelRequest) => {
        const multipleChans =
            request?.additionalChannels &&
            request.additionalChannels?.length > 0;

        // LDK Node needs the host for openChannel, other backends don't
        if (this.settingsStore.implementation !== 'ldk-node') {
            delete request.host;
        }
        // LDK Node doesn't support announced channels - always force private
        if (this.settingsStore.implementation === 'ldk-node') {
            request.privateChannel = true;
        }
        if (!multipleChans) delete request.additionalChannels;

        this.peerSuccess = false;
        this.channelSuccess = false;
        this.openOutcomeUnknown = false;
        this.openingChannel = true;
        this.resetPendingChannels();

        const seq = ++this.openChannelSeq;
        const isCurrent = () => seq === this.openChannelSeq;

        if (request?.account !== 'default' || multipleChans) {
            const outputs: any = {};
            // the funding address lnd gave each of this open's channels
            const fundingAddresses: { [pendingChanId: string]: string } = {};
            // resetPendingChannels() above gave this open a new list, so an
            // open it superseded keeps funding its own channels and stays
            // out of this open's list
            const pendingChanIds = this.pending_chan_ids;
            // counted once per open, also for a batch, until its funding
            // flow ends: funded, failed, handed to the user to sign, or
            // stopped before funding started
            this.syncOpensInFlight++;
            let finished = false;
            const finish = () => {
                if (finished) return;
                finished = true;
                runInAction(() => {
                    this.syncOpensInFlight--;
                });
            };
            // the pending_chan_ids ZEUS put in this open's funding shims
            const shimIds: string[] = [];
            const newShimId = () => {
                const pending_chan_id = randomBytes(32).toString('base64');
                shimIds.push(pending_chan_id);
                return pending_chan_id;
            };
            if (multipleChans) {
                // the first stream error or timeout stops the batch before
                // anything is funded: its shims are cancelled and it ends
                // with that error. The final channel, which starts the
                // funding, is opened only after every earlier one answered
                let stopped = false;
                const stopBatch = (error: Error) => {
                    if (stopped) return;
                    stopped = true;
                    shimIds.forEach(cancelShim);
                    this.handleChannelOpenError(error, isCurrent, finish);
                };
                // settles when the stream of each channel opened with
                // no_publish reports chan_pending or fails
                const chanPending: {
                    [pendingChanId: string]: Promise<any> | undefined;
                } = {};

                let base_psbt = '';
                request.funding_shim = {
                    psbt_shim: {
                        base_psbt,
                        pending_chan_id: newShimId(),
                        no_publish: true
                    }
                };

                openChannelStreamWithTimeout(request)
                    .then(async (data: any) => {
                        const { psbt_fund, pending_chan_id } = data.result;
                        pendingChanIds.push(pending_chan_id);
                        outputs[psbt_fund.funding_address] =
                            psbt_fund.funding_amount;
                        fundingAddresses[pending_chan_id] =
                            psbt_fund.funding_address;
                        chanPending[pending_chan_id] = data.chanPending;

                        base_psbt = psbt_fund.psbt;
                        for (
                            let i = 0;
                            i < (request?.additionalChannels?.length || 0);
                            i++
                        ) {
                            if (
                                request.additionalChannels &&
                                request.additionalChannels.length !== i + 1
                            ) {
                                request.funding_shim = {
                                    psbt_shim: {
                                        base_psbt,
                                        pending_chan_id: newShimId(),
                                        no_publish: true
                                    }
                                };
                                request.node_pubkey_string =
                                    request.additionalChannels[
                                        i
                                    ].node_pubkey_string;
                                request.local_funding_amount =
                                    request.additionalChannels[
                                        i
                                    ].satAmount.toString();

                                // open one at a time, so the final channel
                                // starts the funding flow only after every
                                // earlier channel has its funding output
                                try {
                                    const data: any =
                                        await openChannelStreamWithTimeout(
                                            request
                                        );
                                    const { psbt_fund, pending_chan_id } =
                                        data.result;
                                    pendingChanIds.push(pending_chan_id);
                                    outputs[psbt_fund.funding_address] =
                                        psbt_fund.funding_amount;
                                    fundingAddresses[pending_chan_id] =
                                        psbt_fund.funding_address;
                                    chanPending[pending_chan_id] =
                                        data.chanPending;
                                    base_psbt = psbt_fund.psbt;
                                } catch (error: any) {
                                    // stop the batch here
                                    stopBatch(error);
                                    return;
                                }
                            } else if (request.additionalChannels) {
                                // final chan
                                request.funding_shim = {
                                    psbt_shim: {
                                        base_psbt,
                                        pending_chan_id: newShimId(),
                                        no_publish: false
                                    }
                                };
                                request.node_pubkey_string =
                                    request.additionalChannels[
                                        i
                                    ].node_pubkey_string;
                                request.local_funding_amount =
                                    request.additionalChannels[
                                        i
                                    ].satAmount.toString();

                                openChannelStreamWithTimeout(request)
                                    .then((data: any) => {
                                        const { psbt_fund, pending_chan_id } =
                                            data.result;
                                        pendingChanIds.push(pending_chan_id);
                                        outputs[psbt_fund.funding_address] =
                                            psbt_fund.funding_amount;
                                        fundingAddresses[pending_chan_id] =
                                            psbt_fund.funding_address;
                                        this.handleChannelOpen(
                                            request,
                                            outputs,
                                            fundingAddresses,
                                            pendingChanIds,
                                            isCurrent,
                                            finish,
                                            chanPending
                                        );
                                    })
                                    // the stream failed, or
                                    // handleChannelOpen threw before its
                                    // first request: nothing funds
                                    .catch(stopBatch);
                            }
                        }
                    })
                    .catch(stopBatch);
            } else {
                request.funding_shim = {
                    psbt_shim: {
                        base_psbt: '',
                        pending_chan_id: newShimId()
                    }
                };
                openChannelStreamWithTimeout(request)
                    .then((data: any) => {
                        const { psbt_fund, pending_chan_id } = data.result;
                        pendingChanIds.push(pending_chan_id);
                        if (psbt_fund?.funding_address) {
                            outputs[psbt_fund.funding_address] =
                                psbt_fund.funding_amount;
                            fundingAddresses[pending_chan_id] =
                                psbt_fund.funding_address;
                        }
                        this.handleChannelOpen(
                            request,
                            outputs,
                            fundingAddresses,
                            pendingChanIds,
                            isCurrent,
                            finish
                        );
                    })
                    .catch((error: Error) => {
                        shimIds.forEach(cancelShim);
                        this.handleChannelOpenError(error, isCurrent, finish);
                    });
            }
        } else {
            // lets a timed out open be found among the node's channels
            const memo =
                BackendUtils.isLNDBased() && BackendUtils.supportsChannelMemo()
                    ? makeOpenMemo()
                    : undefined;
            if (memo) request.memo = memo;

            this.syncOpensInFlight++;

            const onOpened = (data: any) =>
                runInAction(() => {
                    if (!isCurrent()) return;
                    this.output_index = data.output_index;
                    this.funding_txid_str = data.funding_txid_str;
                    this.errorOpenChannel = false;
                    this.openingChannel = false;
                    this.errorMsgChannel = null;
                    this.channelRequest = null;
                    this.channelSuccess = true;
                    this.connectingToPeer = false;
                });

            BackendUtils.openChannelSync(request)
                .then(onOpened)
                .catch(async (error: Error) => {
                    // a timed out open may still have gone through on any
                    // backend (e.g. CLN past the 30s REST timeout); only
                    // opens that carry a memo can be looked up
                    if (isRequestTimeout(error)) {
                        // the screen has moved on, so a lookup result
                        // would be dropped anyway
                        if (!isCurrent()) return;
                        const opened = memo
                            ? await findChannelByMemo(
                                  () => BackendUtils.getPendingChannels(),
                                  () => BackendUtils.getChannels(),
                                  memo
                              )
                            : undefined;
                        if (opened) {
                            onOpened(opened);
                            return;
                        }
                        runInAction(() => {
                            if (!isCurrent()) return;
                            this.errorMsgChannel = localeString(
                                'stores.ChannelsStore.openOutcomeUnknown'
                            );
                            this.output_index = null;
                            this.funding_txid_str = null;
                            this.errorOpenChannel = true;
                            this.openOutcomeUnknown = true;
                            this.openingChannel = false;
                            this.connectingToPeer = false;
                            this.channelRequest = null;
                            this.peerSuccess = false;
                            this.channelSuccess = false;
                        });
                        return;
                    }
                    const errorMsg = errorToUserFriendly(error);
                    runInAction(() => {
                        if (!isCurrent()) return;
                        this.errorMsgChannel = errorMsg;
                        this.output_index = null;
                        this.funding_txid_str = null;
                        this.errorOpenChannel = true;
                        this.openingChannel = false;
                        this.connectingToPeer = false;
                        this.channelRequest = null;
                        this.peerSuccess = false;
                        this.channelSuccess = false;
                    });
                })
                .finally(() =>
                    runInAction(() => {
                        this.syncOpensInFlight--;
                    })
                );
        }
    };

    @action
    public loadChannelInfo = (chanId: string, deleteBeforeLoading = false) => {
        this.loading = true;

        if (deleteBeforeLoading) {
            if (this.chanInfo[chanId]) delete this.chanInfo[chanId];
        }

        BackendUtils.getChannelInfo(chanId)
            .then((data: any) => {
                const rawChannels = data.channels || data;
                const channels = BackendUtils.isLNDBased()
                    ? rawChannels
                    : rawChannels[0];
                runInAction(() => {
                    this.chanInfo[chanId] = new ChannelInfo(channels);
                    this.loading = false;
                });
            })
            .catch((error: any) => {
                runInAction(() => {
                    this.errorMsgPeer = error.toString();
                    if (this.chanInfo[chanId]) delete this.chanInfo[chanId];
                    this.loading = false;
                });
            });
    };

    // for CLNRest nodes, because the backend does not return the node policy.
    // Other backends (e.g. LND) can also land here when one side of a
    // channel has no policy in the graph yet, so bail out unless the
    // CLNRest-shaped fields are actually present.
    public getNodePolicy = (chanId: string): RoutingPolicy | undefined => {
        const chanInfo = this.chanInfo[chanId];
        if (
            chanInfo?.delay == null ||
            chanInfo.htlc_minimum_msat == null ||
            chanInfo.base_fee_millisatoshi == null ||
            chanInfo.fee_per_millionth == null ||
            chanInfo.htlc_maximum_msat == null
        ) {
            return undefined;
        }
        return {
            time_lock_delta: chanInfo.delay,
            min_htlc: chanInfo.htlc_minimum_msat.toString(),
            fee_base_msat: chanInfo.base_fee_millisatoshi.toString(),
            fee_rate_milli_msat: chanInfo.fee_per_millionth.toString(),
            disabled: false,
            max_htlc_msat: chanInfo.htlc_maximum_msat.toString(),
            last_update:
                chanInfo.last_update != null
                    ? Number(chanInfo.last_update)
                    : undefined
        };
    };

    public setChannelsType = (type: ChannelsType) => {
        this.channelsType = type;
    };

    public setChannelsView = (view: ChannelsView) => {
        this.channelsView = view;
    };

    public toggleSearch = (type: ChannelsView) => {
        if (type === ChannelsView.Channels) {
            this.showChannelsSearch = !this.showChannelsSearch;
        } else {
            this.showPeersSearch = !this.showPeersSearch;
        }
    };
}
