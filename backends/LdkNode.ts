/**
 * Embedded LDK Node Backend for Zeus
 *
 * This backend provides integration with the embedded ldk-node Lightning implementation.
 */

import BigNumber from 'bignumber.js';
import Bolt11Utils, { DecodedBolt11 } from '../utils/Bolt11Utils';
import { sha256Bytes } from '../utils/HashingUtils';

import libraryVersions from '../fetch-libraries-versions.json';
import LdkNodeInjection from '../ldknode/LdkNodeInjection';
import Base64Utils from '../utils/Base64Utils';
import {
    defaultMaxRoutingFeeMsat,
    feeLimitSatsToMaxRoutingFeeMsat
} from '../utils/AmountUtils';
import { satPerVbyteToSatPerKwu } from '../utils/FeeUtils';
import { localeString } from '../utils/LocaleUtils';
import { invoiceNotFoundError } from '../utils/PaymentLookupUtils';
import { markRequestTimeout } from '../utils/RequestTimeoutUtils';
import type { SpliceEvent } from '../utils/SpliceUtils';
import type {
    Network,
    NodeStatus,
    BalanceDetails,
    ChannelDetails,
    ClosedChannelDetails,
    PaymentDetails,
    LdkNodeEvent,
    PaymentFailureReason,
    ClosureReason,
    Lsps1OrderResponse,
    Lsps1OrderStatus
} from '../ldknode/LdkNode.d';

import OpenChannelRequest from '../models/OpenChannelRequest';
import { settingsStore } from '../stores/Stores';

// Event callback type
type EventCallback = (event: LdkNodeEvent) => void;

// The network part of a BOLT 11 prefix ('ln' + 'bc', 'tb', ...) by ldkNetwork
const BOLT11_NETWORK_PREFIXES: { [network: string]: string } = {
    mainnet: 'bc',
    testnet: 'tb',
    signet: 'tbs',
    mutinynet: 'tbs',
    regtest: 'bcrt'
};

// How long a splice's status check waits for the Esplora server
const SPLICE_STATUS_TIMEOUT_MS = 10000;

export default class LdkNode {
    // Event loop state
    private eventLoopRunning: boolean = false;
    private eventCallbacks: EventCallback[] = [];

    // ========================================================================
    // Initialization Methods
    // ========================================================================

    /**
     * Initialize and start the LDK Node
     */
    initializeNode = async ({
        network,
        storagePath,
        esploraServerUrl,
        mnemonic,
        passphrase,
        rgsServerUrl,
        listeningAddresses,
        vssConfig
    }: {
        network: Network;
        storagePath: string;
        esploraServerUrl: string;
        mnemonic: string;
        passphrase?: string | null;
        rgsServerUrl?: string;
        listeningAddresses?: string[];
        vssConfig?: {
            url: string;
            storeId: string;
        };
    }): Promise<void> => {
        await LdkNodeInjection.utils.initializeNode({
            network,
            storagePath,
            esploraServerUrl,
            mnemonic,
            passphrase,
            rgsServerUrl,
            listeningAddresses,
            vssConfig
        });
    };

    /**
     * Start the node
     */
    startNode = async (): Promise<void> => {
        await LdkNodeInjection.node.start();
        // Start the event loop for event subscribers
        if (!this.eventLoopRunning) {
            this.startEventLoop();
        }
    };

    /**
     * Stop the node
     */
    stopNode = async (): Promise<void> => {
        this.stopEventLoop();
        await LdkNodeInjection.node.stop();
    };

    // ========================================================================
    // Event Subscription Methods
    // ========================================================================

    /**
     * Subscribe to LDK Node events
     * Returns an unsubscribe function
     */
    subscribeToEvents = (callback: EventCallback): (() => void) => {
        this.eventCallbacks.push(callback);

        // Start event loop if not already running
        if (!this.eventLoopRunning) {
            this.startEventLoop();
        }

        // Return unsubscribe function
        return () => {
            const index = this.eventCallbacks.indexOf(callback);
            if (index > -1) {
                this.eventCallbacks.splice(index, 1);
            }
            // Don't stop the event loop on unsubscribe — other
            // subscribers may still need it
        };
    };

    // rHash arrives hex encoded from the Receive view
    watchInvoicePaid = (
        { rHash }: { rHash: string },
        onPaid: (payload: {
            amountSat: number;
            tx?: string;
            preimage?: string;
        }) => void
    ): (() => void) => {
        const unsubscribe = this.subscribeToEvents((event) => {
            if (
                event.type === 'paymentReceived' &&
                rHash &&
                event.paymentHash === rHash
            ) {
                unsubscribe();
                onPaid({
                    amountSat: Math.floor(event.amountMsat / 1000),
                    tx: event.paymentHash
                });
            }
        });
        return unsubscribe;
    };

    watchSpliceEvents = (onEvent: (event: SpliceEvent) => void): (() => void) =>
        this.subscribeToEvents((event) => {
            switch (event.type) {
                case 'splicePending':
                    onEvent({
                        type: event.type,
                        userChannelId: event.userChannelId,
                        channelId: event.channelId,
                        txid: event.newFundingTxo_txid,
                        vout: event.newFundingTxo_vout
                    });
                    break;
                case 'spliceFailed':
                case 'channelReady':
                case 'channelClosed':
                    onEvent({
                        type: event.type,
                        userChannelId: event.userChannelId,
                        channelId: event.channelId
                    });
                    break;
            }
        });

    /**
     * Start the event loop
     */
    private startEventLoop = async (): Promise<void> => {
        if (this.eventLoopRunning) return;

        this.eventLoopRunning = true;

        while (this.eventLoopRunning) {
            try {
                // Poll for the next event (non-blocking)
                const event = await LdkNodeInjection.events.nextEvent();

                if (event && this.eventLoopRunning) {
                    // Notify all callbacks
                    for (const callback of this.eventCallbacks) {
                        try {
                            callback(event);
                        } catch (e) {
                            console.error('[LDK] Error in event callback:', e);
                        }
                    }

                    // Mark the event as handled
                    await LdkNodeInjection.events.eventHandled();
                } else if (!event) {
                    // No event available — sleep briefly before polling again
                    await new Promise((resolve) => setTimeout(resolve, 500));
                }
            } catch (e) {
                console.error('[LDK] Error in event loop:', e);
                // Brief pause before retrying to avoid tight loop on errors
                await new Promise((resolve) => setTimeout(resolve, 1000));
            }
        }
    };

    /**
     * Stop the event loop
     */
    private stopEventLoop = (): void => {
        this.eventLoopRunning = false;
    };

    /**
     * Check if a closure reason indicates a cooperative close
     */
    private static isCooperativeReason(
        reason: ClosureReason | undefined
    ): boolean {
        const type = reason?.type;
        return (
            type === 'locallyInitiatedCooperativeClosure' ||
            type === 'counterpartyInitiatedCooperativeClosure' ||
            type === 'legacyCooperativeClosure' ||
            type === 'counterpartyCoopClosedUnfundedChannel' ||
            type === 'locallyCoopClosedUnfundedChannel'
        );
    }

    /**
     * Sync wallets (on-chain and lightning)
     */
    syncWallets = async (): Promise<void> => {
        await LdkNodeInjection.node.syncWallets();
    };

    /**
     * Generate a new mnemonic
     */
    generateMnemonic = async (wordCount: number = 12): Promise<string> => {
        return await LdkNodeInjection.mnemonic.generateMnemonic(wordCount);
    };

    // ========================================================================
    // Node Info Methods
    // ========================================================================

    /**
     * Get node info (similar to LND's getInfo)
     */
    getMyNodeInfo = async (): Promise<any> => {
        const nodeId = await LdkNodeInjection.node.nodeId();
        const status = await LdkNodeInjection.node.status();

        const network = settingsStore.ldkNetwork || 'mainnet';

        return {
            identity_pubkey: nodeId,
            alias: '', // LDK Node doesn't have built-in alias
            block_height: status.currentBestBlock_height,
            block_hash: status.currentBestBlock_hash,
            synced_to_chain:
                status.isRunning && !!status.latestOnchainWalletSyncTimestamp,
            synced_to_graph: !!status.latestRgsSnapshotTimestamp,
            version: `ldk-node ${libraryVersions['ldk-node'].version}`,
            testnet: network === 'testnet',
            regtest: network === 'regtest',
            signet: network === 'signet' || network === 'mutinynet',
            mutinynet: network === 'mutinynet',
            // Additional LDK Node specific fields
            latestLightningWalletSyncTimestamp:
                status.latestLightningWalletSyncTimestamp,
            latestOnchainWalletSyncTimestamp:
                status.latestOnchainWalletSyncTimestamp
        };
    };

    /**
     * Get node status
     */
    getStatus = async (): Promise<NodeStatus> => {
        return await LdkNodeInjection.node.status();
    };

    /**
     * Get network graph info
     */
    getNetworkInfo = async (): Promise<any> => {
        const graphInfo = await LdkNodeInjection.node.networkGraphInfo();
        return {
            num_channels: graphInfo.channelCount,
            num_nodes: graphInfo.nodeCount
        };
    };

    // ========================================================================
    // Balance Methods
    // ========================================================================

    /**
     * Get blockchain (on-chain) balance
     */
    getBlockchainBalance = async (): Promise<any> => {
        const balances = await LdkNodeInjection.node.listBalances();
        const total = new BigNumber(balances.totalOnchainBalanceSats);

        // confirmed cannot be derived from spendableOnchainBalanceSats: that
        // is the trusted balance minus the anchor channel reserve, and LDK
        // trusts any unconfirmed output paying one of our change addresses,
        // whoever sent it. Sum confirmed UTXOs instead. The anchor reserve
        // sits in confirmed UTXOs, so it is not shown as pending, and an
        // output whose confirmation height is unknown counts as unconfirmed
        let confirmed = new BigNumber(0);
        if (!total.isZero()) {
            const utxos = await this.listUnspentWithConfirmations();
            confirmed = BigNumber.min(
                utxos.reduce(
                    (sum, u) =>
                        u.confirmations > 0 ? sum.plus(u.value_sats) : sum,
                    new BigNumber(0)
                ),
                total
            );
        }

        return {
            total_balance: balances.totalOnchainBalanceSats.toString(),
            confirmed_balance: confirmed.toString(),
            unconfirmed_balance: total.minus(confirmed).toString(),
            reserved_balance_anchor_chan: (
                balances.totalAnchorChannelsReserveSats || 0
            ).toString(),
            // without the anchor reserve, and without the coins held for a
            // pending open or splice-in, which confirmed_balance still counts
            // until the next sync
            spendable_balance: balances.spendableOnchainBalanceSats.toString()
        };
    };

    /**
     * Get lightning balance
     */
    getLightningBalance = async (): Promise<any> => {
        const [channels, balances, status] = await Promise.all([
            LdkNodeInjection.channel.listChannels(),
            LdkNodeInjection.node.listBalances(),
            LdkNodeInjection.node.status()
        ]);

        const currentBlockHeight = status.currentBestBlock_height;

        let localBalance = new BigNumber(0);
        let remoteBalance = new BigNumber(0);
        let pendingOpenBalance = new BigNumber(0);

        const activeChannelIds = new Set(channels.map((c) => c.channelId));

        for (const channel of channels) {
            if (channel.isChannelReady) {
                const outSats = new BigNumber(
                    channel.outboundCapacityMsat
                ).dividedBy(1000);
                const inSats = new BigNumber(
                    channel.inboundCapacityMsat
                ).dividedBy(1000);
                const localReserve = channel.unspendablePunishmentReserve || 0;

                let channelLocal: BigNumber;
                if (outSats.gt(0)) {
                    channelLocal = outSats.plus(localReserve);
                } else {
                    channelLocal = this.claimableOnChannelClose(
                        channel,
                        balances
                    );
                }
                localBalance = localBalance.plus(channelLocal);
                remoteBalance = remoteBalance.plus(inSats);
            } else {
                // Only count our side: if we opened the channel, our
                // pending balance is the capacity minus the remote reserve.
                // If they opened it, we have no pending balance.
                if (channel.isOutbound) {
                    pendingOpenBalance = pendingOpenBalance.plus(
                        new BigNumber(channel.channelValueSats).minus(
                            channel.counterpartyUnspendablePunishmentReserve ||
                                0
                        )
                    );
                }
            }
        }

        // Include pending close balances (force closes awaiting timelock,
        // cooperative closes awaiting confirmation)
        let pendingCloseBalance = new BigNumber(0);
        for (const lb of balances.lightningBalances) {
            if (lb.type === 'claimableOnChannelClose') continue;
            if (activeChannelIds.has(lb.channelId)) continue;
            pendingCloseBalance = pendingCloseBalance.plus(lb.amountSatoshis);
        }
        for (const sb of balances.pendingBalancesFromChannelClosures) {
            if (sb.channelId && activeChannelIds.has(sb.channelId)) continue;
            // Skip sweeps that have already confirmed on-chain —
            // their value is now in the on-chain wallet balance
            if (
                sb.type === 'awaitingThresholdConfirmations' &&
                sb.confirmationHeight != null &&
                sb.confirmationHeight <= currentBlockHeight
            ) {
                continue;
            }
            pendingCloseBalance = pendingCloseBalance.plus(sb.amountSatoshis);
        }

        return {
            balance: localBalance.toString(),
            local_balance: {
                sat: localBalance.toString(),
                msat: localBalance.times(1000).toString()
            },
            remote_balance: {
                sat: remoteBalance.toString(),
                msat: remoteBalance.times(1000).toString()
            },
            pending_open_balance: pendingOpenBalance.toString(),
            pending_open_local_balance: {
                sat: pendingOpenBalance.toString(),
                msat: pendingOpenBalance.times(1000).toString()
            }
        };
    };

    /**
     * Get all balances
     */
    listBalances = async (): Promise<BalanceDetails> => {
        return await LdkNodeInjection.node.listBalances();
    };

    // ========================================================================
    // Channel Methods
    // ========================================================================

    /**
     * Get all channels
     */
    getChannels = async (): Promise<any> => {
        const [channels, balances] = await Promise.all([
            LdkNodeInjection.channel.listChannels(),
            LdkNodeInjection.node.listBalances()
        ]);
        // Only return ready channels — pending open channels are
        // returned by getPendingChannels() instead.
        const readyChannels = channels.filter((c) => c.isChannelReady);
        return {
            channels: readyChannels.map((channel) =>
                this.formatChannel(channel, balances)
            )
        };
    };

    /**
     * List channels (raw)
     */
    listChannels = async (): Promise<ChannelDetails[]> => {
        return await LdkNodeInjection.channel.listChannels();
    };

    /**
     * Get pending channels
     *
     * Returns:
     * - Channels still opening (not yet ready)
     * - Channels with unsettled balances (pending close / waiting close),
     *   cross-referenced with native closed channel records for close-type
     *
     * Force closes with settled balances go to getClosedChannels().
     */
    getPendingChannels = async (): Promise<any> => {
        const [channels, balances, closedChannels, status] = await Promise.all([
            LdkNodeInjection.channel.listChannels(),
            LdkNodeInjection.node.listBalances(),
            LdkNodeInjection.channel.listClosedChannels(),
            LdkNodeInjection.node.status()
        ]);

        const currentBlockHeight = status.currentBestBlock_height;

        // Pending open: channels not yet ready
        const pendingOpen = channels.filter((c) => !c.isChannelReady);

        // Build set of active channel IDs
        const activeChannelIds = new Set(channels.map((c) => c.channelId));

        // Build lookup of closed channel records by channelId
        const closedChannelMap = new Map<string, ClosedChannelDetails>();
        for (const cc of closedChannels) {
            closedChannelMap.set(cc.channelId, cc);
        }

        // Collect lightning balance entries by channelId for non-active channels
        const channelLightningBalances = new Map<
            string,
            import('../ldknode/LdkNode.d').LightningBalance[]
        >();
        // claimableOnChannelClose is the normal balance of an OPEN channel, so
        // it is meaningless for entries in the active list. For a channel that
        // is no longer active it means the opposite: the close has not been
        // broadcast/confirmed yet, so the channel is still unresolved.
        for (const lb of balances.lightningBalances) {
            if (activeChannelIds.has(lb.channelId)) continue;
            const list = channelLightningBalances.get(lb.channelId) || [];
            list.push(lb);
            channelLightningBalances.set(lb.channelId, list);
        }

        // Collect sweep entries by channelId for non-active channels.
        // Track channels whose sweeps have fully confirmed on-chain so
        // they can be moved to the closed list instead of pending.
        const channelSweeps = new Map<
            string,
            import('../ldknode/LdkNode.d').PendingSweepBalance[]
        >();
        const confirmedSweepChannelIds = new Set<string>();
        for (const sb of balances.pendingBalancesFromChannelClosures) {
            if (!sb.channelId || activeChannelIds.has(sb.channelId)) continue;

            // Drop sweeps that have already confirmed on-chain
            if (
                sb.type === 'awaitingThresholdConfirmations' &&
                sb.confirmationHeight != null &&
                sb.confirmationHeight <= currentBlockHeight
            ) {
                confirmedSweepChannelIds.add(sb.channelId);
                continue;
            }

            const list = channelSweeps.get(sb.channelId) || [];
            list.push(sb);
            channelSweeps.set(sb.channelId, list);
        }

        const pendingClosing: any[] = [];
        const pendingForceClosing: any[] = [];
        const waitingClose: any[] = [];

        // A close is cooperative if the node's own closure record says so, or
        // if every remaining balance entry came from a coop close. The closure
        // record is the stronger signal: a coop close that has not been
        // broadcast yet only carries claimableOnChannelClose entries, which
        // have no source to inspect.
        const isCoopCloseForChannel = (
            channelId: string,
            lbs: import('../ldknode/LdkNode.d').LightningBalance[]
        ) =>
            LdkNode.isCooperativeReason(
                closedChannelMap.get(channelId)?.closureReason
            ) ||
            lbs.every(
                (lb) =>
                    lb.type === 'claimableAwaitingConfirmations' &&
                    lb.source === 'coopClose'
            );

        // Cooperative closes with balance entries (claimableAwaitingConfirmations
        // with source: coopClose)
        channelLightningBalances.forEach((lbs, channelId) => {
            // Skip channels whose sweeps have already confirmed
            if (confirmedSweepChannelIds.has(channelId)) return;

            if (!isCoopCloseForChannel(channelId, lbs)) return;

            const totalSats = lbs.reduce(
                (sum, lb) => sum + lb.amountSatoshis,
                0
            );
            const closed = closedChannelMap.get(channelId);
            const counterpartyNodeId =
                lbs[0]?.counterpartyNodeId || closed?.counterpartyNodeId || '';

            const sweeps = channelSweeps.get(channelId) || [];
            const closingTxid =
                sweeps.find((s) => s.latestSpendingTxid)?.latestSpendingTxid ||
                '';

            pendingClosing.push({
                channel: {
                    remote_pubkey: counterpartyNodeId,
                    channel_point: '',
                    capacity: (
                        closed?.channelCapacitySats || totalSats
                    ).toString(),
                    local_balance: totalSats.toString(),
                    remote_balance: '0'
                },
                closing_txid: closingTxid
            });
        });

        // Force closes with pending lightning balances
        channelLightningBalances.forEach((lbs, channelId) => {
            // Skip channels whose sweeps have already confirmed
            if (confirmedSweepChannelIds.has(channelId)) return;

            // Skip coop closes (already handled above)
            if (isCoopCloseForChannel(channelId, lbs)) return;

            // Check for pending timelock
            let blocksTilMaturity = 0;
            for (const lb of lbs) {
                if (
                    lb.type === 'claimableAwaitingConfirmations' &&
                    lb.confirmationHeight != null
                ) {
                    const remaining =
                        lb.confirmationHeight - currentBlockHeight;
                    if (remaining > blocksTilMaturity) {
                        blocksTilMaturity = remaining;
                    }
                }
            }

            const totalSats = lbs.reduce(
                (sum, lb) => sum + lb.amountSatoshis,
                0
            );
            const closed = closedChannelMap.get(channelId);
            const counterpartyNodeId =
                lbs[0]?.counterpartyNodeId || closed?.counterpartyNodeId || '';

            const sweeps = channelSweeps.get(channelId) || [];
            const closingTxid =
                sweeps.find((s) => s.latestSpendingTxid)?.latestSpendingTxid ||
                '';

            pendingForceClosing.push({
                channel: {
                    remote_pubkey: counterpartyNodeId,
                    channel_point: closed?.fundingTxo_txid
                        ? `${closed.fundingTxo_txid}:${
                              closed.fundingTxo_vout || 0
                          }`
                        : '',
                    capacity: (
                        closed?.channelCapacitySats || totalSats
                    ).toString(),
                    local_balance: totalSats.toString(),
                    remote_balance: '0',
                    pendingClose: true
                },
                blocks_til_maturity: Math.max(blocksTilMaturity, 0),
                closing_txid: closingTxid
            });
        });

        // Sweep-only entries with no lightning balances — either waiting
        // for broadcast or waiting for sweep confirmations
        channelSweeps.forEach((sweeps, channelId) => {
            if (channelLightningBalances.has(channelId)) return;

            const totalSats = sweeps.reduce(
                (sum, s) => sum + s.amountSatoshis,
                0
            );
            const closed = closedChannelMap.get(channelId);

            const channel = {
                remote_pubkey: closed?.counterpartyNodeId || '',
                channel_point: closed?.fundingTxo_txid
                    ? `${closed.fundingTxo_txid}:${closed.fundingTxo_vout || 0}`
                    : '',
                capacity: (closed?.channelCapacitySats || totalSats).toString(),
                local_balance: totalSats.toString(),
                remote_balance: '0',
                pendingClose: true
            };

            const closingTxid =
                sweeps.find((s) => s.latestSpendingTxid)?.latestSpendingTxid ||
                '';

            if (sweeps.every((s) => s.type === 'pendingBroadcast')) {
                waitingClose.push({ channel });
            } else {
                pendingForceClosing.push({
                    channel,
                    blocks_til_maturity: 0,
                    closing_txid: closingTxid
                });
            }
        });

        // Cooperative closes with no remaining balance entries: keep showing
        // them as pending briefly so the close stays visible right after it
        // happens.
        //
        // Force closes are deliberately absent here. Reaching this point means
        // the node reports no lightning balances and no pending sweeps for the
        // channel, so every claim has settled and the channel belongs in the
        // closed list: LDK archives a channel monitor only once it is fully
        // resolved, and keeps reporting what is still claimable for as long as
        // the monitor exists.
        //
        // In particular this must NOT be gated on lastLocalBalanceMsat. That
        // field records the balance at the moment of close and never changes,
        // so treating it as an outstanding claim pins settled channels in the
        // pending list permanently.
        const channelIdsWithBalances = new Set<string>();
        channelLightningBalances.forEach((_, id) =>
            channelIdsWithBalances.add(id)
        );
        channelSweeps.forEach((_, id) => channelIdsWithBalances.add(id));

        for (const cc of closedChannels) {
            if (activeChannelIds.has(cc.channelId)) continue;
            if (channelIdsWithBalances.has(cc.channelId)) continue;
            // Skip channels that never had a funding tx broadcast
            if (!cc.fundingTxo_txid) continue;
            if (!LdkNode.isCooperativeReason(cc.closureReason)) continue;

            const ageSecs =
                Math.floor(Date.now() / 1000) - cc.closedAtTimestamp;
            if (ageSecs > 10 * 60) continue;

            const localBalanceSats = cc.lastLocalBalanceMsat
                ? Math.floor(cc.lastLocalBalanceMsat / 1000)
                : 0;

            pendingClosing.push({
                channel: {
                    remote_pubkey: cc.counterpartyNodeId || '',
                    channel_point: `${cc.fundingTxo_txid}:${
                        cc.fundingTxo_vout || 0
                    }`,
                    capacity: (cc.channelCapacitySats || 0).toString(),
                    local_balance: localBalanceSats.toString(),
                    remote_balance: '0'
                },
                closing_txid: ''
            });
        }

        // total_limbo_balance: sats in close-side limbo (cooperative closes
        // awaiting confirmation + force-close timelocks + waiting closes).
        // Matches lnrpc.PendingChannelsResponse.total_limbo_balance semantics
        // so ChannelsStore can read it uniformly across backends.
        let totalLimboBalance = new BigNumber(0);
        for (const lb of balances.lightningBalances) {
            if (activeChannelIds.has(lb.channelId)) continue;
            totalLimboBalance = totalLimboBalance.plus(lb.amountSatoshis);
        }
        for (const sb of balances.pendingBalancesFromChannelClosures) {
            if (sb.channelId && activeChannelIds.has(sb.channelId)) continue;
            if (
                sb.type === 'awaitingThresholdConfirmations' &&
                sb.confirmationHeight != null &&
                sb.confirmationHeight <= currentBlockHeight
            ) {
                continue;
            }
            totalLimboBalance = totalLimboBalance.plus(sb.amountSatoshis);
        }

        return {
            total_limbo_balance: totalLimboBalance.toString(),
            pending_open_channels: pendingOpen.map((channel) => ({
                channel: this.formatChannel(channel, balances)
            })),
            pending_closing_channels: pendingClosing,
            pending_force_closing_channels: pendingForceClosing,
            waiting_close_channels: waitingClose
        };
    };

    /**
     * Get closed channels
     *
     * Uses native listClosedChannels() for authoritative closed channel data.
     * Enriches with balance data when available (for force closes with
     * unsettled balances, blocks_til_maturity, etc).
     *
     * Channels still in active list or shown as pending are excluded.
     */
    getClosedChannels = async (): Promise<any> => {
        const [channels, closedChannelList, balances, status] =
            await Promise.all([
                LdkNodeInjection.channel.listChannels(),
                LdkNodeInjection.channel.listClosedChannels(),
                LdkNodeInjection.node.listBalances(),
                LdkNodeInjection.node.status()
            ]);

        const currentBlockHeight = status.currentBestBlock_height;
        const activeChannelIds = new Set(channels.map((c) => c.channelId));

        // Collect balance entries by channelId for non-active channels
        const channelBalanceEntries = new Map<
            string,
            {
                lightningBalances: import('../ldknode/LdkNode.d').LightningBalance[];
                sweepBalances: import('../ldknode/LdkNode.d').PendingSweepBalance[];
            }
        >();

        const ensureEntry = (channelId: string) => {
            if (!channelBalanceEntries.has(channelId)) {
                channelBalanceEntries.set(channelId, {
                    lightningBalances: [],
                    sweepBalances: []
                });
            }
            return channelBalanceEntries.get(channelId)!;
        };

        // claimableOnChannelClose is the normal balance of an OPEN channel; for
        // a channel that is no longer active it means the close has not been
        // broadcast/confirmed yet, so the channel is still unresolved.
        for (const lb of balances.lightningBalances) {
            if (activeChannelIds.has(lb.channelId)) continue;
            ensureEntry(lb.channelId).lightningBalances.push(lb);
        }

        for (const sb of balances.pendingBalancesFromChannelClosures) {
            if (!sb.channelId || activeChannelIds.has(sb.channelId)) continue;

            // Drop sweeps that have already confirmed on-chain
            if (
                sb.type === 'awaitingThresholdConfirmations' &&
                sb.confirmationHeight != null &&
                sb.confirmationHeight <= currentBlockHeight
            ) {
                continue;
            }

            ensureEntry(sb.channelId).sweepBalances.push(sb);
        }

        const closedChannels: any[] = [];

        for (const cc of closedChannelList) {
            // Skip channels still in active list
            if (activeChannelIds.has(cc.channelId)) continue;

            // Skip channels that never had a funding tx broadcast
            if (!cc.fundingTxo_txid) continue;

            const isCoop = LdkNode.isCooperativeReason(cc.closureReason);

            // Skip cooperative closes that are still in the pending window
            const ageSecs =
                Math.floor(Date.now() / 1000) - cc.closedAtTimestamp;
            const balEntry = channelBalanceEntries.get(cc.channelId);
            const hasBalanceEntries = !!balEntry;

            if (isCoop && !hasBalanceEntries && ageSecs <= 10 * 60) {
                continue; // Still showing as pending close
            }

            // Skip channels that still have outstanding balances — they
            // belong in the pending tab until fully swept/confirmed
            if (hasBalanceEntries) continue;

            // Anything reaching here has no lightning balances and no pending
            // sweeps, so the node considers every claim settled — LDK archives
            // a channel monitor only once it is fully resolved, and reports
            // what remains claimable for as long as the monitor exists.
            //
            // lastLocalBalanceMsat is deliberately NOT consulted: it records
            // the balance at the moment of close and never changes, so using it
            // to infer outstanding funds pinned settled channels in the pending
            // list forever.

            // Calculate capacity and balance
            const balanceSats = cc.lastLocalBalanceMsat
                ? Math.floor(cc.lastLocalBalanceMsat / 1000)
                : 0;

            const capacitySats = cc.channelCapacitySats || balanceSats;

            const closingTxid = '';

            const closeType = isCoop ? 'COOPERATIVE_CLOSE' : 'FORCE_CLOSE';

            closedChannels.push({
                remote_pubkey: cc.counterpartyNodeId || '',
                channel_point: cc.fundingTxo_txid
                    ? `${cc.fundingTxo_txid}:${cc.fundingTxo_vout || 0}`
                    : '',
                capacity: capacitySats.toString(),
                settled_balance: balanceSats.toString(),
                local_balance: balanceSats.toString(),
                remote_balance: '0',
                close_type: closeType,
                closing_txid: closingTxid,
                closing_tx_hash: closingTxid,
                // Only mark as forceClose if there are pending balances
                // (handled in pending list). Fully settled channels in the
                // closed list should not show force-close UI indicators.
                forceClose: false,
                blocks_til_maturity: 0,
                time_locked_balance: '0'
            });
        }

        return { channels: closedChannels };
    };

    /**
     * Open a channel
     */
    openChannelSync = async (data: OpenChannelRequest): Promise<any> => {
        let userChannelId: string;

        const utxoOutpoints =
            data.utxos && data.utxos.length > 0
                ? data.utxos.map((s: string) => {
                      const [utxoTxid, vout] = s.split(':');
                      return { txid: utxoTxid, vout: parseInt(vout) };
                  })
                : null;

        // The fee rate the user set in the UI. Anything unusable becomes the
        // "no rate" sentinel so ldk-node falls back to its own estimation
        // rather than being handed a nonsense FeeRate.
        const satPerKwu = satPerVbyteToSatPerKwu(data.sat_per_vbyte);

        if (data.fundMax) {
            userChannelId = await LdkNodeInjection.channel.openChannelFundMax({
                nodeId: data.node_pubkey_string,
                address: data.host || '',
                pushToCounterpartyMsat: data.push_sat
                    ? Number(data.push_sat) * 1000
                    : undefined,
                announceChannel: !data.privateChannel,
                utxos: utxoOutpoints ?? (await this.getMaxOutpoints()),
                satPerKwu
            });
        } else if (utxoOutpoints) {
            userChannelId = await LdkNodeInjection.channel.openChannelWithUtxos(
                {
                    nodeId: data.node_pubkey_string,
                    address: data.host || '',
                    channelAmountSats: Number(data.local_funding_amount),
                    pushToCounterpartyMsat: data.push_sat
                        ? Number(data.push_sat) * 1000
                        : undefined,
                    announceChannel: !data.privateChannel,
                    utxos: utxoOutpoints,
                    satPerKwu
                }
            );
        } else {
            userChannelId = await LdkNodeInjection.channel.openChannel({
                nodeId: data.node_pubkey_string,
                address: data.host || '',
                channelAmountSats: Number(data.local_funding_amount),
                pushToCounterpartyMsat: data.push_sat
                    ? Number(data.push_sat) * 1000
                    : undefined,
                announceChannel: !data.privateChannel,
                satPerKwu
            });
        }

        // Wait for either channelPending (success) or channelClosed
        // (rejection) event matching this userChannelId
        const CHANNEL_OPEN_TIMEOUT_MS = 60000;
        const result = await new Promise<any>((resolve, reject) => {
            const timeout = setTimeout(() => {
                unsubscribe();
                // Timeout — resolve optimistically since the request
                // was accepted by the local node
                resolve({ user_channel_id: userChannelId });
            }, CHANNEL_OPEN_TIMEOUT_MS);

            const unsubscribe = this.subscribeToEvents(
                (event: LdkNodeEvent) => {
                    if (
                        event.type === 'channelPending' &&
                        event.userChannelId === userChannelId
                    ) {
                        clearTimeout(timeout);
                        unsubscribe();
                        resolve({
                            user_channel_id: userChannelId,
                            funding_txid_str: event.fundingTxo_txid,
                            output_index: event.fundingTxo_vout
                        });
                    } else if (
                        event.type === 'channelClosed' &&
                        event.userChannelId === userChannelId
                    ) {
                        clearTimeout(timeout);
                        unsubscribe();
                        const reason = LdkNode.closureReasonToMessage(
                            event.reason
                        );
                        reject(new Error(reason));
                    }
                }
            );
        });

        return result;
    };

    private static closureReasonToMessage(
        reason: ClosureReason | undefined
    ): string {
        if (!reason) return localeString('views.Channel.closureReason.unknown');
        const peerMsg = reason.peerMessage;
        switch (reason.type) {
            case 'counterpartyForceClosed':
                return peerMsg
                    ? localeString(
                          'views.Channel.closureReason.counterpartyForceClosed',
                          { peerMessage: peerMsg }
                      )
                    : localeString(
                          'views.Channel.closureReason.counterpartyForceClosedDefault'
                      );
            case 'counterpartyCoopClosedUnfundedChannel':
                return localeString(
                    'views.Channel.closureReason.counterpartyCoopClosedUnfunded'
                );
            case 'locallyCoopClosedUnfundedChannel':
                return localeString(
                    'views.Channel.closureReason.locallyCoopClosedUnfunded'
                );
            case 'fundingTimedOut':
                return localeString(
                    'views.Channel.closureReason.fundingTimedOut'
                );
            case 'processingError':
                return peerMsg
                    ? localeString(
                          'views.Channel.closureReason.processingError',
                          { peerMessage: peerMsg }
                      )
                    : localeString(
                          'views.Channel.closureReason.processingErrorDefault'
                      );
            case 'disconnectedPeer':
                return localeString(
                    'views.Channel.closureReason.disconnectedPeer'
                );
            case 'peerFeerateTooLow':
                return peerMsg
                    ? localeString(
                          'views.Channel.closureReason.peerFeerateTooLow',
                          { peerMessage: peerMsg }
                      )
                    : localeString(
                          'views.Channel.closureReason.peerFeerateTooLowDefault'
                      );
            case 'holderForceClosed':
                return peerMsg
                    ? localeString(
                          'views.Channel.closureReason.holderForceClosed',
                          { peerMessage: peerMsg }
                      )
                    : localeString(
                          'views.Channel.closureReason.holderForceClosedDefault'
                      );
            case 'legacyCooperativeClosure':
            case 'counterpartyInitiatedCooperativeClosure':
            case 'locallyInitiatedCooperativeClosure':
                return localeString(
                    'views.Channel.closureReason.cooperativeClosure'
                );
            case 'commitmentTxConfirmed':
                return localeString(
                    'views.Channel.closureReason.commitmentTxConfirmed'
                );
            case 'outdatedChannelManager':
                return localeString(
                    'views.Channel.closureReason.outdatedChannelManager'
                );
            case 'fundingBatchClosure':
                return localeString(
                    'views.Channel.closureReason.fundingBatchClosure'
                );
            case 'htlcsTimedOut':
                return localeString(
                    'views.Channel.closureReason.htlcsTimedOut'
                );
            default:
                return `Channel closed: ${reason.type}`;
        }
    }

    /**
     * Find an open channel by its funding txid
     *
     * The splice and close APIs address channels by userChannelId, which
     * formatChannel does not expose, so callers pass the funding txid.
     */
    private findChannelByFundingTxid = async (
        fundingTxid: string
    ): Promise<ChannelDetails> => {
        const channels = await LdkNodeInjection.channel.listChannels();
        const channel = channels.find((c) => c.fundingTxo_txid === fundingTxid);

        if (!channel) {
            throw new Error(
                localeString('error.channelNotFound', { fundingTxid })
            );
        }

        return channel;
    };

    /**
     * Close a channel
     *
     * urlParams come from ChannelsStore in LND format:
     * [funding_txid_str, output_index, forceClose, satPerVbyte, deliveryAddress]
     * We look up the channel by funding txid to get the userChannelId
     * and counterpartyNodeId that LDK Node's close API requires.
     *
     * LDK Node's close call only starts the close: during a cooperative
     * close the channel stays listed, no longer ready, until the shutdown
     * negotiation ends. Resolve on the channelClosed event instead, so
     * callers that refresh afterwards see the channel as closing.
     *
     * When the shutdown negotiation fails (e.g. the peer asks for a
     * closing fee above our maximum), LDK force closes the channel and
     * reports a non-cooperative closure reason. A cooperative close
     * request then rejects, since the funds are now subject to the force
     * close timelock.
     */
    closeChannel = async (urlParams?: Array<string>): Promise<any> => {
        const fundingTxid = (urlParams && urlParams[0]) || '';
        const forceClose = urlParams && urlParams[2] ? true : false;

        const channel = await this.findChannelByFundingTxid(fundingTxid);

        const CHANNEL_CLOSE_TIMEOUT_MS = 60000;
        let stopWaiting = (_reason?: ClosureReason) => {};
        // Resolves with the closure reason from the channelClosed event,
        // or undefined if there is none
        const closed = new Promise<ClosureReason | undefined>((resolve) => {
            // Timeout: resolve optimistically since the local node
            // accepted the close request
            const timeout = setTimeout(
                () => stopWaiting(),
                CHANNEL_CLOSE_TIMEOUT_MS
            );
            const unsubscribe = this.subscribeToEvents(
                (event: LdkNodeEvent) => {
                    if (
                        event.type === 'channelClosed' &&
                        event.userChannelId === channel.userChannelId
                    ) {
                        stopWaiting(event.reason);
                    }
                }
            );
            stopWaiting = (reason?: ClosureReason) => {
                clearTimeout(timeout);
                unsubscribe();
                resolve(reason);
            };
        });

        try {
            if (forceClose) {
                await LdkNodeInjection.channel.forceCloseChannel({
                    userChannelId: channel.userChannelId,
                    counterpartyNodeId: channel.counterpartyNodeId
                });
            } else {
                await LdkNodeInjection.channel.closeChannel({
                    userChannelId: channel.userChannelId,
                    counterpartyNodeId: channel.counterpartyNodeId
                });
            }
        } catch (error) {
            stopWaiting();
            throw error;
        }

        const reason = await closed;

        // Events without a reason keep the previous behavior of reporting
        // success, as there is nothing to say the close was not cooperative
        if (!forceClose && reason && !LdkNode.isCooperativeReason(reason)) {
            const error: any = new Error(
                localeString('views.Channel.coopCloseBecameForceClose', {
                    reason: LdkNode.closureReasonToMessage(reason)
                })
            );
            // The channel is closed although the request failed, so callers
            // should not offer to close it again
            error.channelClosed = true;
            throw error;
        }

        return { success: true };
    };

    /**
     * Request a splice and wait for its outcome
     *
     * splicePending means the splice transaction was negotiated and
     * broadcast; the channel keeps operating until it confirms, at which
     * point a fresh channelReady event carries the new funding output.
     *
     * The request is only sent once the event subscription is in place:
     * negotiation with a responsive peer can complete in well under a
     * second, and the event would otherwise be missed.
     */
    private spliceAndWait = async (
        userChannelId: string,
        request: () => Promise<void>
    ): Promise<any> => {
        const SPLICE_TIMEOUT_MS = 60000;

        return await new Promise<any>((resolve, reject) => {
            const timeout = setTimeout(() => {
                unsubscribe();
                // Timeout — resolve optimistically since the request
                // was accepted by the local node
                resolve({ success: true });
            }, SPLICE_TIMEOUT_MS);

            const unsubscribe = this.subscribeToEvents(
                (event: LdkNodeEvent) => {
                    if (
                        event.type === 'splicePending' &&
                        event.userChannelId === userChannelId
                    ) {
                        clearTimeout(timeout);
                        unsubscribe();
                        resolve({
                            success: true,
                            funding_txid_str: event.newFundingTxo_txid,
                            output_index: event.newFundingTxo_vout
                        });
                    } else if (
                        event.type === 'spliceFailed' &&
                        event.userChannelId === userChannelId
                    ) {
                        clearTimeout(timeout);
                        unsubscribe();
                        reject(new Error(localeString('error.spliceFailed')));
                    }
                }
            );

            request().catch((error) => {
                clearTimeout(timeout);
                unsubscribe();
                reject(error);
            });
        });
    };

    /**
     * Splice funds from the on-chain wallet into an existing channel
     */
    spliceIn = async ({
        fundingTxid,
        amountSats,
        feeRatePerKw
    }: {
        fundingTxid: string;
        amountSats: number;
        feeRatePerKw?: number;
    }): Promise<any> => {
        const channel = await this.findChannelByFundingTxid(fundingTxid);

        return await this.spliceAndWait(channel.userChannelId, () =>
            LdkNodeInjection.channel.spliceIn({
                userChannelId: channel.userChannelId,
                counterpartyNodeId: channel.counterpartyNodeId,
                spliceAmountSats: Number(amountSats),
                feeRatePerKw
            })
        );
    };

    /**
     * Splice funds out of an existing channel to an on-chain address
     *
     * The splice fee is taken from the channel balance, so the channel
     * loses slightly more than the amount paid out. Without an address it
     * pays a fresh address of our own wallet, taken only now so an
     * abandoned splice doesn't use one up.
     */
    spliceOut = async ({
        fundingTxid,
        amountSats,
        address,
        feeRatePerKw
    }: {
        fundingTxid: string;
        amountSats: number;
        address?: string;
        feeRatePerKw?: number;
    }): Promise<any> => {
        const channel = await this.findChannelByFundingTxid(fundingTxid);
        const destination =
            address || (await LdkNodeInjection.onchain.newOnchainAddress());

        return await this.spliceAndWait(channel.userChannelId, () =>
            LdkNodeInjection.channel.spliceOut({
                userChannelId: channel.userChannelId,
                counterpartyNodeId: channel.counterpartyNodeId,
                address: destination,
                spliceAmountSats: Number(amountSats),
                feeRatePerKw
            })
        );
    };

    /**
     * A splice transaction as the node's own Esplora server sees it: the
     * block it confirmed in, and the value of the channel's new funding
     * output. The node already watches this channel's funding there, and it
     * covers splices that don't touch our wallet
     */
    getSpliceTransactionStatus = async (
        txid: string,
        vout?: number
    ): Promise<{ confirmationHeight?: number; fundingSats?: number }> => {
        const server = (settingsStore.ldkEsploraServer || '').replace(
            /\/+$/,
            ''
        );
        if (!server) throw new Error('No Esplora server set');
        // A server that accepts the connection and never answers would
        // otherwise hold the request open for good
        const controller = new AbortController();
        const timeout = setTimeout(
            () => controller.abort(),
            SPLICE_STATUS_TIMEOUT_MS
        );
        let tx;
        try {
            const response = await fetch(`${server}/tx/${txid}`, {
                signal: controller.signal
            });
            if (!response.ok) {
                throw new Error(`Esplora answered ${response.status}`);
            }
            tx = await response.json();
        } finally {
            clearTimeout(timeout);
        }
        const fundingSats = vout != null ? tx.vout?.[vout]?.value : undefined;
        return {
            confirmationHeight: tx.status?.confirmed
                ? tx.status.block_height
                : undefined,
            fundingSats:
                typeof fundingSats === 'number' ? fundingSats : undefined
        };
    };

    // ========================================================================
    // On-chain Methods
    // ========================================================================

    /**
     * Get new on-chain address
     */
    getNewAddress = async (): Promise<any> => {
        const address = await LdkNodeInjection.onchain.newOnchainAddress();
        return {
            address
        };
    };

    /**
     * List unspent outputs with confirmation counts. WalletUtxo carries no
     * confirmation height, so look it up from the on-chain payment that
     * created each UTXO; outputs whose height is unknown report 0.
     */
    private listUnspentWithConfirmations = async () => {
        const [utxos, payments, status] = await Promise.all([
            LdkNodeInjection.onchain.listUtxos(),
            LdkNodeInjection.payments.listPayments(),
            LdkNodeInjection.node.status()
        ]);
        const bestBlockHeight = status.currentBestBlock_height;

        const confirmationHeights: { [txid: string]: number } = {};
        for (const payment of payments) {
            if (
                payment.kind.type === 'onchain' &&
                payment.kind.txid &&
                payment.kind.confirmationHeight
            ) {
                confirmationHeights[payment.kind.txid] =
                    payment.kind.confirmationHeight;
            }
        }

        return utxos
            .filter((u) => !u.is_spent)
            .map((u) => {
                const confirmationHeight = confirmationHeights[u.txid];
                return {
                    ...u,
                    confirmations: confirmationHeight
                        ? bestBlockHeight - confirmationHeight + 1
                        : 0
                };
            });
    };

    /**
     * The UTXOs to pass for a send all or channel fund max when the user has
     * not selected any. Both show the confirmed balance, but without a list
     * ldk-node also spends unconfirmed outputs, so list the confirmed ones
     * if there are any unconfirmed. Otherwise return null: ldk-node then
     * leaves out the outputs it reserves for a pending channel open or
     * splice-in, while it refuses a list that contains one. Throw rather
     * than return an empty list, which iOS treats as no list.
     */
    private getMaxOutpoints = async () => {
        const utxos = await this.listUnspentWithConfirmations();
        const confirmed = utxos.filter((u) => u.confirmations > 0);
        if (confirmed.length === 0) {
            throw new Error(
                localeString('error.ldk.noConfirmedOnchainBalance')
            );
        }
        if (confirmed.length === utxos.length) return null;
        return confirmed.map(({ txid, vout }) => ({ txid, vout }));
    };

    /**
     * Get UTXOs for coin control
     */
    getUTXOs = async (): Promise<any> => {
        const utxos = await this.listUnspentWithConfirmations();
        return {
            utxos: utxos.map((u) => ({
                outpoint: {
                    txid_str: u.txid,
                    output_index: u.vout
                },
                address: u.address,
                amount_sat: u.value_sats,
                confirmations: u.confirmations.toString()
            }))
        };
    };

    /**
     * Send coins on-chain
     */
    sendCoins = async (data: any): Promise<any> => {
        let txid: string;

        // The fee rate the user set in the UI. Anything unusable becomes the
        // "no rate" sentinel so ldk-node falls back to its own estimation
        // rather than being handed a nonsense FeeRate.
        const satPerKwu = satPerVbyteToSatPerKwu(data.sat_per_vbyte);

        if (data.utxos?.length > 0) {
            const outpoints = data.utxos.map((s: string) => {
                const [utxoTxid, vout] = s.split(':');
                return { txid: utxoTxid, vout: parseInt(vout) };
            });
            if (data.send_all) {
                txid =
                    await LdkNodeInjection.onchain.sendAllToOnchainAddressWithUtxos(
                        {
                            address: data.addr,
                            retainReserve: false,
                            utxos: outpoints,
                            satPerKwu
                        }
                    );
            } else {
                txid =
                    await LdkNodeInjection.onchain.sendToOnchainAddressWithUtxos(
                        {
                            address: data.addr,
                            amountSats: Number(data.amount),
                            utxos: outpoints,
                            satPerKwu
                        }
                    );
            }
        } else if (data.send_all) {
            const outpoints = await this.getMaxOutpoints();
            txid = outpoints
                ? await LdkNodeInjection.onchain.sendAllToOnchainAddressWithUtxos(
                      {
                          address: data.addr,
                          retainReserve: false,
                          utxos: outpoints,
                          satPerKwu
                      }
                  )
                : await LdkNodeInjection.onchain.sendAllToOnchainAddress(
                      data.addr,
                      false,
                      satPerKwu
                  );
        } else {
            txid = await LdkNodeInjection.onchain.sendToOnchainAddress({
                address: data.addr,
                amountSats: Number(data.amount),
                satPerKwu
            });
        }

        return {
            txid
        };
    };

    /**
     * Get on-chain transactions
     */
    getTransactions = async (): Promise<any> => {
        const [payments, status] = await Promise.all([
            LdkNodeInjection.payments.listPayments(),
            LdkNodeInjection.node.status()
        ]);
        const bestBlockHeight = status.currentBestBlock_height;

        // Filter to only on-chain payments
        const onchainPayments = payments.filter(
            (p) => p.kind.type === 'onchain'
        );

        return {
            transactions: onchainPayments.map((payment) =>
                this.formatOnchainTransaction(payment, bestBlockHeight)
            )
        };
    };

    // ========================================================================
    // Invoice Methods
    // ========================================================================

    /**
     * Create a BOLT11 invoice
     */
    createInvoice = async (data: any): Promise<any> => {
        let invoice: string;

        // Ensure expiry is a number (it comes as a string from the UI)
        const expirySecs = Number(data.expiry_seconds) || 3600;

        const amountMsat = data.value_msat
            ? Number(data.value_msat)
            : data.value != null && data.value !== ''
            ? Number(data.value) * 1000
            : 0;

        // the native module converts these to u64 / u32; on iOS a value that
        // does not fit stops the app instead of rejecting, and both can come
        // from an NWC make_invoice request
        if (
            !(expirySecs >= 0 && expirySecs <= 0xffffffff) ||
            !(amountMsat >= 0 && amountMsat <= Number.MAX_SAFE_INTEGER)
        ) {
            throw new Error(localeString('error.invalidInvoiceAmountOrExpiry'));
        }

        // The invoice carries the hash of the description instead of its
        // text. LDK Node takes the hash as lowercase hex.
        const descriptionHash: string | undefined =
            data.description_hash?.toLowerCase();

        if (descriptionHash && amountMsat > 0) {
            invoice =
                await LdkNodeInjection.bolt11.receiveBolt11WithDescriptionHash({
                    amountMsat,
                    descriptionHash,
                    expirySecs
                });
        } else if (descriptionHash) {
            invoice =
                await LdkNodeInjection.bolt11.receiveVariableAmountBolt11WithDescriptionHash(
                    { descriptionHash, expirySecs }
                );
        } else if (amountMsat > 0) {
            invoice = await LdkNodeInjection.bolt11.receiveBolt11({
                amountMsat,
                description: data.memo || '',
                expirySecs
            });
        } else {
            invoice = await LdkNodeInjection.bolt11.receiveVariableAmountBolt11(
                {
                    description: data.memo || '',
                    expirySecs
                }
            );
        }

        // Decode the invoice to get the payment hash
        let paymentHash = '';
        try {
            const decoded = Bolt11Utils.decode(invoice);
            if (decoded.payment_hash) {
                paymentHash = decoded.payment_hash;
            }
        } catch (e) {
            console.error('[LDK] Error decoding invoice for payment hash:', e);
        }

        return {
            payment_request: invoice,
            r_hash: paymentHash,
            add_index: ''
        };
    };

    /**
     * Get invoices (Lightning inbound payments only)
     */
    getInvoices = async (): Promise<any> => {
        const payments = await LdkNodeInjection.payments.listPayments();
        // Filter to inbound Lightning payments only (not on-chain)
        const invoices = payments.filter(
            (p) => p.direction === 'inbound' && p.kind.type !== 'onchain'
        );

        return {
            invoices: invoices.map((payment) =>
                this.formatPaymentAsInvoice(payment)
            )
        };
    };

    /**
     * Lookup invoice by payment hash
     */
    lookupInvoice = async (data: { r_hash: string }): Promise<any> => {
        const payments = await LdkNodeInjection.payments.listPayments();
        // Inbound only — an outbound payment carries the same hash but is not
        // an invoice, and formatting it as one mislabels it as incoming
        const payment = data?.r_hash
            ? payments.find(
                  (p) =>
                      p.kind.hash === data.r_hash && p.direction === 'inbound'
              )
            : undefined;

        if (payment) {
            return this.formatPaymentAsInvoice(payment);
        }

        throw invoiceNotFoundError(
            localeString('stores.NostrWalletConnectStore.error.invoiceNotFound')
        );
    };

    // ========================================================================
    // Payment Methods
    // ========================================================================

    /**
     * Pay a BOLT11 invoice
     */
    payLightningInvoice = async (data: any): Promise<any> => {
        const maxTotalRoutingFeeMsat = feeLimitSatsToMaxRoutingFeeMsat(
            data.fee_limit_sat
        );
        const maxPathCount = data.max_parts
            ? Number(data.max_parts)
            : undefined;
        const paymentTimeoutSecs = data.timeout_seconds
            ? Number(data.timeout_seconds)
            : undefined;

        let paymentId: string;

        // sendBolt11UsingAmount pays the given amount whenever it is at least
        // the invoice amount, so an explicit amount is only used for an
        // invoice known to have none. For a fixed-amount invoice it is
        // dropped and the invoice amount, which is what the payment screen
        // shows, is paid. An invoice that cannot be decoded here is sent
        // without the amount too, so it can never be overpaid: ldk-node pays
        // its own amount or rejects it.
        let invoiceHasNoAmount = false;
        let decoded: DecodedBolt11 | undefined;
        try {
            decoded = Bolt11Utils.decode(data.payment_request);
        } catch (e) {
            // undecodable: leave the invoice for ldk-node to validate
        }
        if (decoded) {
            // Not every caller decodes the invoice through this backend
            // first. ldk-node rejects an invoice it cannot parse, but pays
            // one for another network up to route finding.
            this.checkInvoiceNetwork(decoded);
            invoiceHasNoAmount =
                decoded.satoshis == null && decoded.millisatoshis == null;
        }

        if (data.amt && invoiceHasNoAmount) {
            paymentId = await LdkNodeInjection.bolt11.sendBolt11UsingAmount({
                invoice: data.payment_request,
                amountMsat: Number(data.amt) * 1000,
                maxTotalRoutingFeeMsat,
                maxPathCount,
                paymentTimeoutSecs
            });
        } else {
            paymentId = await LdkNodeInjection.bolt11.sendBolt11({
                invoice: data.payment_request,
                maxTotalRoutingFeeMsat,
                maxPathCount,
                paymentTimeoutSecs
            });
        }

        const { hash, preimage, feeMsat } = await this.awaitPaymentCompletion(
            paymentId,
            paymentTimeoutSecs
        );

        return {
            payment_hash: hash,
            payment_preimage: preimage,
            fee_msat: feeMsat,
            payment_route: {},
            status: 'SUCCEEDED'
        };
    };

    /**
     * Send a keysend (spontaneous) payment
     */
    sendKeysend = async (data: any): Promise<any> => {
        const pubkey = data.pubkey;
        const amountMsat = Number(data.amt) * 1000;
        // ldk-node routes a keysend without maxTotalRoutingFeeMsat with no
        // fee cap, unlike BOLT 11/12 sends, so fall back to LDK's default cap
        const maxTotalRoutingFeeMsat =
            feeLimitSatsToMaxRoutingFeeMsat(data.fee_limit_sat) ??
            defaultMaxRoutingFeeMsat(amountMsat);
        const maxPathCount = data.max_parts
            ? Number(data.max_parts)
            : undefined;
        const paymentTimeoutSecs = data.timeout_seconds
            ? Number(data.timeout_seconds)
            : undefined;

        const paymentId =
            await LdkNodeInjection.spontaneous.sendSpontaneousPayment({
                nodeId: pubkey,
                amountMsat,
                maxTotalRoutingFeeMsat,
                maxPathCount,
                paymentTimeoutSecs
            });

        const { hash, preimage, feeMsat, pending } =
            await this.awaitPaymentCompletion(paymentId, paymentTimeoutSecs, {
                pendingOnTimeout: true
            });

        return {
            payment_hash: hash,
            payment_preimage: preimage,
            fee_msat: feeMsat,
            // SendingLightning would read a payment_route as success
            ...(pending ? {} : { payment_route: {} }),
            status: pending ? 'IN_FLIGHT' : 'SUCCEEDED'
        };
    };

    /**
     * Get payments (Lightning outbound payments only)
     */
    getPayments = async (): Promise<any> => {
        const payments = await LdkNodeInjection.payments.listPayments();
        // Filter to outbound Lightning payments only (not on-chain)
        const outboundPayments = payments.filter(
            (p) => p.direction === 'outbound' && p.kind.type !== 'onchain'
        );

        return {
            payments: outboundPayments.map((payment) =>
                this.formatPayment(payment)
            )
        };
    };

    /**
     * Targeted lookup by payment hash. listPayments is in-memory, so the
     * filter is a local operation. Resolves payments awaitPaymentCompletion's
     * timeout leaves pending.
     */
    lookupPayment = async (data: { payment_hash: string }): Promise<any> => {
        const target = data.payment_hash.toLowerCase();
        const payments = await LdkNodeInjection.payments.listPayments();
        const payment = payments.find(
            (p) =>
                p.direction === 'outbound' &&
                p.kind.type !== 'onchain' &&
                (p.kind.hash || '').toLowerCase() === target
        );
        return payment ? this.formatPayment(payment) : null;
    };

    /**
     * List all payments (raw)
     */
    listPayments = async (): Promise<PaymentDetails[]> => {
        return await LdkNodeInjection.payments.listPayments();
    };

    /**
     * Decode a payment request
     */
    decodePaymentRequest = async (urlParams?: Array<string>): Promise<any> => {
        const paymentRequest = (urlParams && urlParams[0]) || '';
        return this.decodeInvoiceForNetwork(paymentRequest);
    };

    /**
     * Decode a BOLT 11 invoice and reject one issued for another network.
     * ldk-node does not check the invoice's network itself, so on a mainnet
     * wallet a testnet invoice would otherwise go on to route finding.
     *
     * TODO: once ldk-node rejects invoices for another network
     * (https://github.com/lightningdevkit/ldk-node/issues/1271), remove
     * BOLT11_NETWORK_PREFIXES, this method, checkInvoiceNetwork and its call
     * in payLightningInvoice, and the error.ldk.invoiceWrongNetwork string.
     */
    private decodeInvoiceForNetwork = (paymentRequest: string) =>
        this.checkInvoiceNetwork(Bolt11Utils.decode(paymentRequest));

    private checkInvoiceNetwork = (decoded: DecodedBolt11) => {
        const network = (settingsStore.ldkNetwork || 'mainnet').toLowerCase();
        // getNetworkType also falls back to mainnet for unknown values
        const expected = BOLT11_NETWORK_PREFIXES[network] || 'bc';
        if (decoded.network.bech32 !== expected) {
            throw new Error(localeString('error.ldk.invoiceWrongNetwork'));
        }
        return decoded;
    };

    // ========================================================================
    // Peer Methods
    // ========================================================================

    /**
     * Connect to a peer
     */
    connectPeer = async (data: any): Promise<any> => {
        await LdkNodeInjection.peers.connect({
            nodeId: data.addr.pubkey,
            address: data.addr.host,
            persist: data.perm !== false
        });

        return {};
    };

    /**
     * Disconnect from a peer
     */
    disconnectPeer = async (pubkey: string): Promise<boolean | null> => {
        try {
            await LdkNodeInjection.peers.disconnect(pubkey);
            return true;
        } catch (error) {
            console.error(`Error disconnecting peer ${pubkey}:`, error);
            return null;
        }
    };

    /**
     * List peers
     */
    listPeers = async (): Promise<any[]> => {
        const peers = await LdkNodeInjection.peers.listPeers();
        return peers.map((peer) => ({
            pub_key: peer.nodeId,
            address: peer.address,
            inbound: false,
            sync_type: peer.isConnected ? 'ACTIVE_SYNC' : 'UNKNOWN_SYNC'
        }));
    };

    // ========================================================================
    // Event Methods
    // ========================================================================

    /**
     * Get next event (non-blocking)
     */
    nextEvent = async (): Promise<LdkNodeEvent | null> => {
        return await LdkNodeInjection.events.nextEvent();
    };

    /**
     * Mark event as handled
     */
    eventHandled = async (): Promise<void> => {
        await LdkNodeInjection.events.eventHandled();
    };

    // ========================================================================
    // LSPS1 Methods
    // ========================================================================

    /**
     * Request a channel from an LSPS1 liquidity provider
     * Note: Must have configured LSPS1 liquidity source during node initialization
     */
    lsps1RequestChannel = async ({
        lspBalanceSat,
        clientBalanceSat,
        channelExpiryBlocks,
        announceChannel = false
    }: {
        lspBalanceSat: number;
        clientBalanceSat: number;
        channelExpiryBlocks: number;
        announceChannel?: boolean;
    }): Promise<Lsps1OrderResponse> => {
        return await LdkNodeInjection.lsps1.requestChannel({
            lspBalanceSat,
            clientBalanceSat,
            channelExpiryBlocks,
            announceChannel
        });
    };

    /**
     * Check the status of an LSPS1 channel order
     */
    lsps1CheckOrderStatus = async (
        orderId: string
    ): Promise<Lsps1OrderStatus> => {
        return await LdkNodeInjection.lsps1.checkOrderStatus(orderId);
    };

    /**
     * Request inbound liquidity from LSPS1 provider
     * Returns payment info (invoice or on-chain address) to pay for the channel
     */
    requestLsps1Liquidity = async (data: {
        amount_sat: number;
        client_balance_sat?: number;
        expiry_blocks?: number;
        announce_channel?: boolean;
    }): Promise<any> => {
        const response = await this.lsps1RequestChannel({
            lspBalanceSat: data.amount_sat,
            clientBalanceSat: data.client_balance_sat || 0,
            channelExpiryBlocks: data.expiry_blocks || 144 * 365, // ~1 year default
            announceChannel: data.announce_channel || false
        });

        // Extract payment info from bolt11 or onchain payment options
        const paymentInfo = response.paymentInfo || {};
        const bolt11 = paymentInfo.bolt11Invoice;
        const onchain = paymentInfo.onchainPayment;

        return {
            order_id: response.orderId,
            lsp_balance_sat: response.orderParams?.lspBalanceSat,
            client_balance_sat: response.orderParams?.clientBalanceSat,
            funding_confirms_within_blocks:
                response.orderParams?.fundingConfirmsWithinBlocks,
            channel_expiry_blocks: response.orderParams?.channelExpiryBlocks,
            announce_channel: response.orderParams?.announceChannel,
            payment: {
                state: paymentInfo.state || bolt11?.state || onchain?.state,
                fee_total_sat:
                    paymentInfo.feeTotalSat ||
                    bolt11?.feeTotalSat ||
                    onchain?.feeTotalSat,
                order_total_sat:
                    paymentInfo.orderTotalSat ||
                    bolt11?.orderTotalSat ||
                    onchain?.orderTotalSat,
                bolt11_invoice: bolt11?.invoice,
                onchain_address: onchain?.address,
                onchain_total_sat: onchain?.orderTotalSat
            },
            channel: response.channelInfo
                ? {
                      funding_txid: response.channelInfo.fundingTxid,
                      funding_vout: response.channelInfo.fundingTxVout,
                      expires_at: response.channelInfo.expiresAt
                  }
                : null
        };
    };

    /**
     * Check LSPS1 order status with formatted response
     */
    checkLsps1OrderStatus = async (orderId: string): Promise<any> => {
        const response = await this.lsps1CheckOrderStatus(orderId);

        // Extract payment info from bolt11 or onchain payment options
        const paymentInfo = response.paymentInfo || {};
        const bolt11 = paymentInfo.bolt11Invoice;
        const onchain = paymentInfo.onchainPayment;

        return {
            order_id: response.orderId,
            lsp_balance_sat: response.orderParams?.lspBalanceSat,
            client_balance_sat: response.orderParams?.clientBalanceSat,
            payment: {
                state: paymentInfo.state || bolt11?.state || onchain?.state,
                fee_total_sat:
                    paymentInfo.feeTotalSat ||
                    bolt11?.feeTotalSat ||
                    onchain?.feeTotalSat,
                order_total_sat:
                    paymentInfo.orderTotalSat ||
                    bolt11?.orderTotalSat ||
                    onchain?.orderTotalSat,
                bolt11_invoice: bolt11?.invoice,
                bolt11_state: bolt11?.state,
                onchain_address: onchain?.address,
                onchain_state: onchain?.state
            },
            channel: response.channelInfo
                ? {
                      funding_txid: response.channelInfo.fundingTxid,
                      funding_vout: response.channelInfo.fundingTxVout,
                      expires_at: response.channelInfo.expiresAt
                  }
                : null
        };
    };

    // ========================================================================
    // LSPS7 Methods
    // ========================================================================

    lsps7GetExtendableChannels = async (): Promise<any> => {
        return await LdkNodeInjection.lsps7.getExtendableChannels();
    };

    lsps7CreateOrder = async (params: {
        shortChannelId: string;
        channelExtensionExpiryBlocks: number;
        token?: string;
        refundOnchainAddress?: string;
    }): Promise<any> => {
        const response = await LdkNodeInjection.lsps7.createOrder({
            shortChannelId: params.shortChannelId,
            channelExtensionExpiryBlocks: params.channelExtensionExpiryBlocks,
            token: params.token || null,
            refundOnchainAddress: params.refundOnchainAddress || null
        });

        // Transform to match LSPStore expected format
        const paymentInfo = response.paymentInfo || {};
        const bolt11 = paymentInfo.bolt11Invoice;
        const onchain = paymentInfo.onchainPayment;

        return {
            order_id: response.orderId,
            // ldk-node returns lowercase order states ('created' | 'completed' |
            // 'failed'); normalize to the uppercase LSPOrderState the app uses.
            order_state: response.orderState?.toUpperCase(),
            channel_extension_expiry_blocks:
                response.channelExtensionExpiryBlocks,
            new_channel_expiry_block: response.newChannelExpiryBlock,
            payment: {
                state: paymentInfo.state || bolt11?.state || onchain?.state,
                fee_total_sat:
                    paymentInfo.feeTotalSat ||
                    bolt11?.feeTotalSat ||
                    onchain?.feeTotalSat,
                order_total_sat:
                    paymentInfo.orderTotalSat ||
                    bolt11?.orderTotalSat ||
                    onchain?.orderTotalSat,
                bolt11_invoice: bolt11?.invoice,
                onchain_address: onchain?.address,
                onchain_total_sat: onchain?.orderTotalSat
            },
            channel: response.channel
                ? {
                      short_channel_id: response.channel.shortChannelId,
                      max_channel_extension_expiry_blocks:
                          response.channel.maxChannelExtensionExpiryBlocks,
                      expiration_block: response.channel.expirationBlock
                  }
                : null
        };
    };

    lsps7CheckOrderStatus = async (orderId: string): Promise<any> => {
        const response = await LdkNodeInjection.lsps7.checkOrderStatus(orderId);

        const paymentInfo = response.paymentInfo || {};
        const bolt11 = paymentInfo.bolt11Invoice;
        const onchain = paymentInfo.onchainPayment;

        return {
            order_id: response.orderId,
            // ldk-node returns lowercase order states ('created' | 'completed' |
            // 'failed'); normalize to the uppercase LSPOrderState the app uses.
            order_state: response.orderState?.toUpperCase(),
            channel_extension_expiry_blocks:
                response.channelExtensionExpiryBlocks,
            new_channel_expiry_block: response.newChannelExpiryBlock,
            payment: {
                state: paymentInfo.state || bolt11?.state || onchain?.state,
                fee_total_sat:
                    paymentInfo.feeTotalSat ||
                    bolt11?.feeTotalSat ||
                    onchain?.feeTotalSat,
                order_total_sat:
                    paymentInfo.orderTotalSat ||
                    bolt11?.orderTotalSat ||
                    onchain?.orderTotalSat,
                bolt11_invoice: bolt11?.invoice,
                bolt11_state: bolt11?.state,
                onchain_address: onchain?.address,
                onchain_state: onchain?.state
            },
            channel: response.channel
                ? {
                      short_channel_id: response.channel.shortChannelId,
                      max_channel_extension_expiry_blocks:
                          response.channel.maxChannelExtensionExpiryBlocks,
                      expiration_block: response.channel.expirationBlock
                  }
                : null
        };
    };

    // ========================================================================
    // BOLT12 / Offers Methods
    // ========================================================================

    createOffer = async ({
        description,
        label: _label,
        singleUse
    }: {
        description?: string;
        label?: string;
        singleUse?: boolean;
    }): Promise<any> => {
        const result =
            await LdkNodeInjection.bolt12.bolt12ReceiveVariableAmount({
                description: description || '',
                expirySecs: 0
            });

        return {
            bolt12: result.offer,
            offer_id: result.offerId,
            active: true,
            single_use: singleUse || false,
            used: false
        };
    };

    listOffers = async (): Promise<any> => {
        // LDK Node doesn't store offers natively
        return { offers: [] };
    };

    disableOffer = async ({ offer_id }: { offer_id: string }): Promise<any> => {
        // No-op: LDK Node doesn't support disabling offers natively
        return { offer_id, active: false };
    };

    decodeOffer = async ({ offer }: { offer: string }): Promise<any> =>
        LdkNodeInjection.bolt12.bolt12DecodeOffer({ offer });

    // ldk-node has no fetch-invoice-only API for offers: send/sendUsingAmount
    // dispatch the invoice_request and pay the returned invoice internally.
    // This method therefore executes the payment, and must only be reached
    // from the offer review screen (via TransactionsStore), never from a
    // "fetch" call site.
    payOffer = async (data: any): Promise<any> => {
        const paymentTimeoutSecs = data.timeout_seconds
            ? Number(data.timeout_seconds)
            : undefined;

        const maxTotalRoutingFeeMsat = feeLimitSatsToMaxRoutingFeeMsat(
            data.fee_limit_sat
        );

        // Every send to an offer gets a fresh payment id, so LDK would pay
        // the offer again while an earlier payment to it is still pending
        const { offerId } = await LdkNodeInjection.bolt12.bolt12DecodeOffer({
            offer: data.offer
        });
        const payments = await LdkNodeInjection.payments.listPayments();
        if (
            payments.some(
                (p) =>
                    p.direction === 'outbound' &&
                    p.status === 'pending' &&
                    p.kind?.type === 'bolt12Offer' &&
                    p.kind.offerId === offerId
            )
        ) {
            throw new Error(
                localeString('views.Send.payBolt12.paymentPending')
            );
        }

        const paymentId = await LdkNodeInjection.bolt12.bolt12SendUsingAmount({
            offer: data.offer,
            amountMsat: Number(data.amt) * 1000,
            maxTotalRoutingFeeMsat,
            paymentTimeoutSecs
        });

        const { hash, preimage, feeMsat, pending } =
            await this.awaitPaymentCompletion(paymentId, paymentTimeoutSecs, {
                pendingOnTimeout: true
            });

        return {
            payment_hash: hash,
            payment_preimage: preimage,
            fee_msat: feeMsat,
            status: pending ? 'IN_FLIGHT' : 'SUCCEEDED'
        };
    };

    createWithdrawalRequest = async ({
        amount,
        description: _description,
        timeoutSeconds
    }: {
        amount: string;
        description: string;
        timeoutSeconds?: number | string;
    }): Promise<any> => {
        const paymentTimeoutSecs = timeoutSeconds
            ? Number(timeoutSeconds)
            : undefined;

        const refundStr = await LdkNodeInjection.bolt12.bolt12InitiateRefund({
            amountMsat: Number(amount) * 1000,
            expirySecs: 3600,
            paymentTimeoutSecs
        });

        return { bolt12: refundStr };
    };

    redeemWithdrawalRequest = async ({
        invreq,
        label: _label
    }: {
        invreq: string;
        label: string;
    }): Promise<any> => {
        const { invoice, paymentHash } =
            await LdkNodeInjection.bolt12.bolt12RequestRefundPayment(invreq);

        // requestRefundPayment only creates the invoice and sends it to the
        // payer; nothing has been received yet. Callers treat a resolved
        // result as paid (CLN's sendinvoice resolves once the invoice is
        // paid), so wait for the inbound payment, as long as sendinvoice
        // waits by default. ldk-node stores a refund payment under its
        // payment hash, so the invoice's hash is the payment id.
        const { hash, pending } = await this.awaitPaymentCompletion(
            paymentHash,
            90,
            { pendingOnTimeout: true }
        );
        if (pending) {
            throw new Error(
                localeString('backends.LdkNode.withdrawalRequestNotPaid')
            );
        }

        return { bolt12: invoice, payment_hash: hash };
    };

    // ========================================================================
    // Message Signing Methods
    // ========================================================================

    signMessage = async (msg: string) => {
        const signature = await LdkNodeInjection.signing.signMessage(msg);
        return { signature };
    };

    verifyMessage = async (data: {
        msg: string;
        signature: string;
        pubkey: string;
    }) => {
        const { msg, signature, pubkey } = data;
        const valid = await LdkNodeInjection.signing.verifySignature({
            message: msg,
            signature,
            publicKey: pubkey
        });
        return { valid, pubkey };
    };

    lnurlAuth = async (r_hash: string) => {
        const signed = await this.signMessage(r_hash);
        return {
            signature: sha256Bytes(
                Base64Utils.stringToUint8Array(signed.signature)
            )
        };
    };

    // ========================================================================
    // Helper Methods
    // ========================================================================

    /**
     * Poll listPayments until the given payment succeeds or fails.
     * Captures failure reason from events for better error messages.
     * Returns the payment's hash, preimage, and fee paid, or throws on
     * failure/timeout.
     *
     * With `pendingOnTimeout`, a payment that has neither succeeded nor
     * failed when polling ends is returned with `pending: true` instead of
     * throwing.
     */
    private awaitPaymentCompletion = async (
        paymentId: string,
        paymentTimeoutSecs?: number,
        { pendingOnTimeout = false }: { pendingOnTimeout?: boolean } = {}
    ): Promise<{
        hash: string;
        preimage: string;
        feeMsat: string;
        pending: boolean;
    }> => {
        const delayMs = 1000;
        // Size polling to LDK's timeout plus a small grace period so the
        // terminal PaymentFailed/PaymentSuccessful event can land before we
        // give up — otherwise the UI can show failure while LDK is still
        // routing, risking a double-pay on keysend/BOLT12.
        const timeoutSecs = paymentTimeoutSecs ?? 60;
        const maxAttempts = timeoutSecs + 5;
        let payment = null;
        let failureReason: PaymentFailureReason | undefined;

        // Subscribe to events to capture the failure reason
        const unsubscribe = this.subscribeToEvents((event: LdkNodeEvent) => {
            if (
                event.type === 'paymentFailed' &&
                event.paymentId === paymentId
            ) {
                failureReason = event.reason;
            }
        });

        try {
            for (let i = 0; i < maxAttempts; i++) {
                const payments = await LdkNodeInjection.payments.listPayments();
                payment = payments.find((p) => p.id === paymentId);

                if (payment?.status === 'succeeded') {
                    break;
                }
                if (payment?.status === 'failed') {
                    throw new Error(failureReason || 'PAYMENT_FAILED_UNKNOWN');
                }

                await new Promise((resolve) => setTimeout(resolve, delayMs));
            }

            if (payment?.status !== 'succeeded') {
                // Keysend and BOLT 12 sends get a fresh payment id on every
                // attempt, so LDK can't reject a retry as a duplicate.
                // Reporting a timeout as a failure there lets the user send
                // again while this payment can still complete: LDK keeps
                // in-flight HTLCs after its retry timeout, and waits for a
                // BOLT 12 invoice for one to two timer ticks regardless of
                // it. Those callers report the payment as in flight instead.
                if (pendingOnTimeout) {
                    return {
                        hash: payment?.kind.hash || '',
                        preimage: '',
                        feeMsat: '0',
                        pending: true
                    };
                }
                // the app's own timeout, not LDK's answer: tagged so it is
                // read as one in every locale
                throw markRequestTimeout(
                    new Error(localeString('error.paymentTimedOut'))
                );
            }

            return {
                hash: payment?.kind.hash || paymentId,
                preimage: payment?.kind.preimage || '',
                // Without this the success screen and NWC fee accounting
                // read the fee as 0 for every LDK payment.
                feeMsat: (payment?.feePaidMsat || 0).toString(),
                pending: false
            };
        } finally {
            unsubscribe();
        }
    };

    /**
     * Our side of an open channel as LDK accounts for it. Used when outbound
     * capacity is 0 (we are at or below the reserve). Deriving it from the
     * inbound capacity instead would count inbound HTLCs that are still in
     * flight, and may be failed back, as our balance.
     */
    private claimableOnChannelClose(
        channel: ChannelDetails,
        balances: BalanceDetails
    ): BigNumber {
        const balance = balances.lightningBalances.find(
            (lb) =>
                lb.type === 'claimableOnChannelClose' &&
                lb.channelId === channel.channelId
        );
        return new BigNumber(balance?.amountSatoshis || 0);
    }

    /**
     * Format a channel for Zeus compatibility
     */
    private formatChannel(
        channel: ChannelDetails,
        balances: BalanceDetails
    ): any {
        const localReserveSats = channel.unspendablePunishmentReserve || 0;

        const outboundSats = new BigNumber(
            channel.outboundCapacityMsat
        ).dividedBy(1000);

        let localBalanceSats: BigNumber;
        if (outboundSats.gt(0)) {
            // Normal case: outbound + our reserve = local balance
            localBalanceSats = outboundSats.plus(localReserveSats);
        } else {
            // Below reserve: outbound is 0, use LDK's own figure
            localBalanceSats = this.claimableOnChannelClose(channel, balances);
        }
        // Inbound + their reserve, mirroring outbound + our reserve above.
        // Subtracting local from the capacity would count in-flight HTLCs,
        // the commit fee and anchors as theirs.
        // LDK reports inbound 0 while the peer is at or below its reserve,
        // which includes a peer that holds nothing, so the reserve is only
        // added when there is inbound capacity.
        const inboundSats = new BigNumber(
            channel.inboundCapacityMsat
        ).dividedBy(1000);
        const remoteBalanceSats = inboundSats.gt(0)
            ? inboundSats.plus(
                  channel.counterpartyUnspendablePunishmentReserve || 0
              )
            : new BigNumber(0);

        return {
            active: channel.isUsable,
            remote_pubkey: channel.counterpartyNodeId,
            channel_point: channel.fundingTxo_txid
                ? `${channel.fundingTxo_txid}:${channel.fundingTxo_vout}`
                : '',
            // chan_id is the numeric SCID (formatted as NNNxNNNxNNN by formatScid)
            chan_id: channel.shortChannelId || '',
            // channel_id is the 32-byte hex channel ID
            channel_id: channel.channelId,
            capacity: channel.channelValueSats.toString(),
            local_balance: localBalanceSats.toString(),
            remote_balance: remoteBalanceSats.toString(),
            commit_fee: '0',
            commit_weight: '0',
            fee_per_kw: channel.feerateSatPer1000Weight?.toString() || '0',
            unsettled_balance: '0',
            total_satoshis_sent: '0',
            total_satoshis_received: '0',
            num_updates: '0',
            pending_htlcs: [],
            csv_delay: channel.forceCloseSpendDelay || 0,
            private: !channel.isAnnounced,
            initiator: channel.isOutbound,
            local_chan_reserve_sat:
                channel.unspendablePunishmentReserve?.toString(),
            remote_chan_reserve_sat:
                channel.counterpartyUnspendablePunishmentReserve?.toString(),
            // LDK Node specific
            user_channel_id: channel.userChannelId,
            is_channel_ready: channel.isChannelReady,
            is_usable: channel.isUsable,
            confirmations: channel.confirmations,
            confirmations_required: channel.confirmationsRequired
        };
    }

    /**
     * Format a payment for Zeus compatibility
     */
    private formatPayment(payment: PaymentDetails): any {
        // For Lightning payments, hash and preimage are in the kind object
        const hash = payment.kind.hash || payment.id;
        // LDK lists a keysend with the preimage the sender chose, also while
        // it is pending and after it failed. Payment.isIncomplete reads a
        // preimage as settled, so only pass it on for a succeeded payment.
        const preimage =
            payment.status === 'succeeded' ? payment.kind.preimage || '' : '';
        const bolt11 = payment.kind.bolt11Invoice || '';
        const feeMsat = payment.feePaidMsat || 0;

        return {
            payment_hash: hash,
            payment_request: bolt11,
            value: payment.amountMsat
                ? new BigNumber(payment.amountMsat).dividedBy(1000).toString()
                : '0',
            value_sat: payment.amountMsat
                ? new BigNumber(payment.amountMsat).dividedBy(1000).toString()
                : '0',
            value_msat: payment.amountMsat?.toString() || '0',
            creation_date: payment.latestUpdateTimestamp.toString(),
            fee: new BigNumber(feeMsat).dividedBy(1000).toString(),
            fee_sat: new BigNumber(feeMsat).dividedBy(1000).toFixed(0),
            fee_msat: feeMsat.toString(),
            payment_preimage: preimage,
            status: this.mapPaymentStatus(payment.status),
            failure_reason:
                payment.status === 'failed' ? 'FAILURE_REASON_ERROR' : ''
        };
    }

    /**
     * Format a payment as an invoice for Zeus compatibility
     */
    private formatPaymentAsInvoice(payment: PaymentDetails): any {
        const isSettled = payment.status === 'succeeded';
        // For Lightning payments, hash and preimage are in the kind object
        const hash = payment.kind.hash || '';
        const preimage = payment.kind.preimage || '';
        const bolt11 = payment.kind.bolt11Invoice || '';
        const description = payment.kind.description || '';

        return {
            memo: description,
            description,
            r_preimage: preimage,
            r_hash: hash,
            value: payment.amountMsat
                ? new BigNumber(payment.amountMsat).dividedBy(1000).toString()
                : '0',
            value_msat: payment.amountMsat?.toString() || '0',
            settled: isSettled,
            creation_date: payment.latestUpdateTimestamp.toString(),
            settle_date: isSettled
                ? payment.latestUpdateTimestamp.toString()
                : '0',
            payment_request: bolt11,
            expiry: '3600',
            cltv_expiry: '40',
            private: false,
            add_index: '',
            settle_index: '',
            amt_paid: payment.amountMsat
                ? new BigNumber(payment.amountMsat).dividedBy(1000).toString()
                : '0',
            amt_paid_sat: payment.amountMsat
                ? new BigNumber(payment.amountMsat).dividedBy(1000).toString()
                : '0',
            amt_paid_msat: payment.amountMsat?.toString() || '0',
            state: isSettled
                ? 'SETTLED'
                : payment.status === 'pending'
                ? 'OPEN'
                : 'CANCELED'
        };
    }

    /**
     * Format an on-chain payment as a transaction for Zeus compatibility
     */
    private formatOnchainTransaction(
        payment: PaymentDetails,
        bestBlockHeight: number
    ): any {
        const isInbound = payment.direction === 'inbound';
        const amount = payment.amountMsat
            ? new BigNumber(payment.amountMsat).dividedBy(1000).toString()
            : '0';

        // For on-chain payments, txid is in the kind object
        const txid = payment.kind.txid || payment.id;
        const confirmationStatus = payment.kind.status;
        const isConfirmed =
            confirmationStatus === 'confirmed' ||
            payment.status === 'succeeded';

        const confirmationHeight = payment.kind.confirmationHeight;
        const numConfirmations =
            isConfirmed && confirmationHeight
                ? bestBlockHeight - confirmationHeight + 1
                : 0;

        return {
            tx_hash: txid,
            amount: isInbound ? amount : `-${amount}`,
            num_confirmations: numConfirmations,
            block_height: confirmationHeight || 0,
            time_stamp:
                payment.kind.confirmationTimestamp?.toString() ||
                payment.latestUpdateTimestamp.toString(),
            dest_addresses: [],
            total_fees: '0',
            status: isConfirmed ? 'confirmed' : 'pending'
        };
    }

    /**
     * Map LDK Node payment status to LND status
     */
    private mapPaymentStatus(status: string): string {
        switch (status) {
            case 'succeeded':
                return 'SUCCEEDED';
            case 'pending':
                return 'IN_FLIGHT';
            case 'failed':
                return 'FAILED';
            default:
                return 'UNKNOWN';
        }
    }

    // ========================================================================
    // Capability Flags
    // ========================================================================

    supportsMessageSigning = () => true;
    supportsMessageVerification = () => true;
    requiresVerifyPubkey = () => true;
    supportsLnurlAuth = () => true;
    supportsOnchainBalance = () => true;
    supportsOnchainSends = () => true;
    supportsOnchainReceiving = () => true;
    supportsUnconfirmedTransactionOrigin = () => true;
    supportsLightningSends = () => true;
    supportsKeysend = () => true;
    supportsPaymentLookup = () => true;
    supportsChannelManagement = () => true;
    supportsCircularRebalancing = () => false;
    supportsForceClose = () => true;
    supportsSplicing = () => true;
    supportsSpliceOutToAddress = () => true;
    supportsSpliceFeeRate = () => true;
    supportsPendingChannels = () => true;
    supportsClosedChannels = () => true;
    supportsMPP = () => true;
    supportsAMP = () => false;
    supportsCoinControl = () => true;
    supportsChannelCoinControl = () => true;
    supportsHopPicking = () => false;
    supportsAccounts = () => false;
    supportsRouting = () => false;
    supportsNodeInfo = () => true;
    supportsWithdrawalRequests = () => true;
    singleFeesEarnedTotal = () => false;
    supportsAddressTypeSelection = () => false;
    supportsNestedSegWit = () => false;
    supportsTaproot = () => false; // LDK Node's BDK wallet uses BIP-84 descriptors, so it can only hand out P2WPKH addresses
    supportsBumpFee = () => false;
    supportsOnchainSendFeeRate = () => true;
    // with no fee rate set, ldk-node estimates one itself
    supportsOnchainSendAutoFeeRate = () => true;
    // the bridge carries sat/kwu, so rates below 1 sat/vB are kept
    supportsOnchainSendSubSatFeeRate = () => true;
    supportsChannelOpenFeeRate = () => true;
    // ldk-node's channel open calls take no min confs, and fund max
    // only counts trusted funds
    supportsChannelOpenMinConfs = () => false;
    supportsFlowLSP = () => true;
    supportsNetworkInfo = () => true;
    supportsSimpleTaprootChannels = () => false;
    supportsCustomPreimages = () => false;
    supportsDescriptionHashInvoices = () => true;
    supportsDescriptionHashOnlyInvoices = () => true;
    supportsSweep = () => false;
    supportsOnchainSendMax = () => true;
    supportsChannelMemo = () => false;
    supportsOnchainBatching = () => false;
    supportsChannelBatching = () => false;
    supportsChannelFundMax = () => true;
    supportsLSPScustomMessage = () => false;
    supportsLSPS1rest = () => true; // Use REST API for LSPS1 (Olympus supports this)
    supportsLSPS1native = () => false; // Disabled - Olympus doesn't support native LSPS1 over custom messages
    supportsLSPS7native = () => true;
    supportsOffers = () => true;
    // Paying an offer dispatches the payment directly (no invoice is handed
    // back), so the UI must route it through the offer review screen
    supportsOffersDirectPay = () => true;
    supportsListingOffers = () => false;
    supportsBolt12Address = () => false;
    supportsBolt11BlindedRoutes = () => false;
    supportsAddressesWithDerivationPaths = () => false;
    supportsCustomFeeLimit = () => true;
    isLNDBased = () => false;
    supportsForwardingHistory = () => false;
    supportInboundFees = () => false;
    supportsCashuWallet = () => true;
    supportsAddressMessageSigning = () => false;
    supportsSettingInvoiceExpiration = () => true;
    supportsWatchtowerClient = () => false;
    supportsPeers = () => true;
    supportsNostrWalletConnectService = () => true;
    supportsActivityPaging = () => false;
    supportsActivityDateFilter = () => false;
}
