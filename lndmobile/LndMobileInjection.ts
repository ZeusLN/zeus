import Long from 'long';

import {
    initialize,
    writeConfig,
    subscribeState,
    decodeState,
    checkStatus,
    startLnd,
    stopLnd,
    checkICloudEnabled,
    checkApplicationSupportExists,
    checkLndFolderExists,
    createIOSApplicationSupportAndLndDirectories,
    gossipSync,
    cancelGossipSync,
    TEMP_moveLndToApplicationSupport,
    excludeLndICloudBackup,
    queryRoutes,
    addInvoice,
    cancelInvoice,
    createOffer,
    decodeOffer,
    listOffers,
    disableOffer,
    enableOffer,
    connectPeer,
    disconnectPeer,
    decodePayReq,
    getRecoveryInfo,
    listUnspent,
    resetMissionControl,
    getNodeInfo,
    getNetworkInfo,
    getInfo,
    lookupInvoice,
    listPeers,
    neutrinoKitStatus,
    readLndLog,
    sendPaymentV2Sync,
    trackPaymentV2,
    IReadLndLogResponse,
    listPayments,
    listInvoices,
    subscribeChannelGraph,
    sendKeysendPaymentV2,
    fundingStateStep,
    sendCustomMessage,
    subscribeCustomMessages,
    decodeCustomMessage
} from './index';
import {
    channelBalance,
    closeChannel,
    listChannels,
    openChannel,
    openChannelSync,
    openChannelAll,
    pendingChannels,
    subscribeChannelEvents,
    channelAcceptor,
    channelAcceptorResponse,
    decodeChannelAcceptRequest,
    decodeChannelEvent,
    decodeOpenStatusUpdate,
    decodeCloseStatusUpdate,
    exportAllChannelBackups,
    restoreChannelBackups,
    abandonChannel,
    getChanInfo,
    closedChannels,
    updateChannelPolicy
} from './channel';
import {
    getTransactions,
    newAddress,
    newChangeAddress,
    sendCoins,
    sendCoinsAll,
    walletBalance,
    subscribeTransactions
} from './onchain';
import {
    decodeInvoiceResult,
    genSeed,
    initWallet,
    subscribeInvoices,
    unlockWallet,
    deriveKey,
    derivePrivateKey,
    verifyMessageNodePubkey,
    signMessage,
    signMessageNodePubkey,
    bumpFee,
    bumpForceCloseFee,
    fundPsbt,
    releaseOutput,
    signPsbt,
    finalizePsbt,
    publishTransaction,
    listAccounts,
    listAddresses,
    importAccount,
    rescan
} from './wallet';
import { status, modifyStatus, queryScores, setScores } from './autopilot';
import { checkScheduledSyncWorkStatus } from './scheduled-sync'; // TODO(hsjoberg): This could be its own injection "LndMobileScheduledSync"
import { sweepRemoteClosed } from './chantools';
import {
    // swaps
    createClaimTransaction,
    buildReverseClaimTransaction,
    buildRefundTransaction
} from './swaps';

import {
    lnrpc,
    signrpc,
    invoicesrpc,
    autopilotrpc,
    routerrpc,
    walletrpc,
    wtclientrpc,
    neutrinorpc
} from '../proto/lightning';
import { LndInvoiceListParams, LndPaymentListParams } from '../utils/LndUtils';
// watchtowers
import {
    WatchtowerClientAddTower,
    WatchtowerClientRemoveTower,
    WatchtowerClientListTowers,
    WatchtowerClientGetTowerInfo,
    WatchtowerClientGetStats,
    WatchtowerClientGetPolicy,
    WatchtowerClientDeactivateTower,
    WatchtowerClientTerminateSession
} from './wtclient';
// @ts-ignore:next-line
import type { WorkInfo } from './LndMobile.d.ts';
import { OutPoint } from '../models/TransactionRequest';

export interface ILndMobileInjections {
    index: {
        initialize: () => Promise<{ data: string } | number>;
        writeConfig: ({
            lndDir,
            config
        }: {
            lndDir: string;
            config: string;
        }) => Promise<string>;
        subscribeState: () => Promise<string>;
        decodeState: (data: string) => lnrpc.SubscribeStateResponse;
        checkStatus: () => Promise<number>;
        startLnd: ({
            args,
            lndDir,
            isTorEnabled,
            isTestnet
        }: {
            args: string;
            lndDir: string;
            isTorEnabled?: boolean;
            isTestnet?: boolean;
        }) => Promise<string>;
        stopLnd: () => Promise<string>;
        gossipSync: (serviceUrl: string) => Promise<{ data: string }>;
        cancelGossipSync: () => void;
        checkICloudEnabled: () => Promise<boolean>;
        checkApplicationSupportExists: () => Promise<boolean>;
        checkLndFolderExists: (lndDir?: string) => Promise<boolean>;
        createIOSApplicationSupportAndLndDirectories: (
            lndDir: string
        ) => Promise<boolean>;
        TEMP_moveLndToApplicationSupport: () => Promise<boolean>;
        excludeLndICloudBackup: (lndDir: string) => Promise<boolean>;

        addInvoice: ({
            amount,
            amount_msat,
            memo,
            expiry,
            is_amp,
            is_blinded,
            is_private,
            preimage,
            description_hash,
            route_hints
        }: {
            amount?: number;
            amount_msat?: number;
            memo: string;
            expiry?: number;
            is_amp?: boolean;
            is_blinded?: boolean;
            is_private?: boolean;
            preimage?: string;
            description_hash?: string;
            route_hints?: lnrpc.IRouteHint[] | null;
        }) => Promise<lnrpc.AddInvoiceResponse>;
        cancelInvoice: (
            paymentHash: string
        ) => Promise<invoicesrpc.CancelInvoiceResp>;
        createOffer: (params?: {
            description?: string;
            amount_msat?: number;
            absolute_expiry?: number;
            quantity_max?: number;
            public_node_id?: boolean;
            blinded_path_config?: lnrpc.IBlindedPathConfig;
        }) => Promise<invoicesrpc.CreateOfferResponse>;
        decodeOffer: (
            offer: string
        ) => Promise<invoicesrpc.DecodeOfferResponse>;
        listOffers: (params?: {
            index_offset?: number;
            num_max_offers?: number;
        }) => Promise<invoicesrpc.ListOffersResponse>;
        disableOffer: (
            offerHash: string
        ) => Promise<invoicesrpc.DisableOfferResponse>;
        enableOffer: (
            offerHash: string
        ) => Promise<invoicesrpc.EnableOfferResponse>;
        connectPeer: (
            pubkey: string,
            host: string,
            perm?: boolean
        ) => Promise<lnrpc.ConnectPeerResponse>;
        disconnectPeer: (
            pubkey: string
        ) => Promise<lnrpc.DisconnectPeerResponse>;
        decodePayReq: (bolt11: string) => Promise<lnrpc.PayReq>;
        getRecoveryInfo: () => Promise<lnrpc.GetRecoveryInfoResponse>;
        listUnspent: ({
            account
        }: {
            account?: string;
        }) => Promise<lnrpc.ListUnspentResponse>;
        resetMissionControl: () => Promise<routerrpc.ResetMissionControlResponse>;
        getInfo: () => Promise<lnrpc.GetInfoResponse>;
        getNetworkInfo: () => Promise<lnrpc.NetworkInfo>;
        getNodeInfo: (pubKey: string) => Promise<lnrpc.NodeInfo>;
        lookupInvoice: (rHash: string) => Promise<lnrpc.Invoice>;
        listPeers: () => Promise<lnrpc.ListPeersResponse>;
        neutrinoKitStatus: () => Promise<neutrinorpc.StatusResponse>;
        listInvoices: (
            params?: LndInvoiceListParams
        ) => Promise<lnrpc.ListInvoiceResponse>;
        readLndLog: () => Promise<IReadLndLogResponse>;
        sendPaymentV2Sync: ({
            payment_request,
            amt,
            max_shard_size_msat,
            max_parts,
            fee_limit_sat,
            last_hop_pubkey,
            message,
            cltv_limit,
            outgoing_chan_ids,
            allow_self_payment,
            multi_path,
            route_hints,
            dest_custom_records,
            payment_hash,
            amp,
            dest
        }: {
            payment_request?: string;
            amt?: Long;
            max_shard_size_msat?: string;
            max_parts?: number;
            fee_limit_sat?: number;
            last_hop_pubkey?: string;
            message?: string;
            cltv_limit?: any;
            outgoing_chan_ids?: string[];
            allow_self_payment?: boolean;
            multi_path?: boolean;
            route_hints?: lnrpc.IRouteHint[];
            dest_custom_records?: any;
            payment_hash: string;
            amp: boolean;
            dest: string;
        }) => Promise<lnrpc.Payment>;
        trackPaymentV2: (
            paymentHash: string,
            timeoutMs?: number
        ) => Promise<lnrpc.Payment>;
        queryRoutes: (
            pubkey: string,
            amount?: Long,
            routeHints?: lnrpc.IRouteHint[],
            feeLimitSat?: number | string
        ) => Promise<lnrpc.QueryRoutesResponse>;
        listPayments: (
            params?: LndPaymentListParams
        ) => Promise<lnrpc.ListPaymentsResponse>;
        subscribeChannelGraph: () => Promise<string>;
        sendKeysendPaymentV2: ({
            amt,
            max_shard_size_msat,
            max_parts,
            fee_limit_sat,
            message,
            cltv_limit,
            payment_hash,
            amp,
            dest,
            dest_custom_records,
            timeout_seconds
        }: {
            amt?: Long;
            max_shard_size_msat?: string;
            max_parts?: number;
            fee_limit_sat?: number;
            message?: string;
            cltv_limit?: any;
            payment_hash: string;
            amp: boolean;
            dest: string;
            dest_custom_records?: any;
            timeout_seconds?: number;
        }) => Promise<lnrpc.Payment>;
        fundingStateStep: ({
            shim_register,
            shim_cancel,
            psbt_verify,
            psbt_finalize
        }: any) => Promise<lnrpc.FundingStateStepResp>;
        sendCustomMessage: (
            peer: Uint8Array | null,
            type: number | null,
            data: Uint8Array | null
        ) => Promise<lnrpc.SendCustomMessageResponse>;
        subscribeCustomMessages: () => Promise<lnrpc.CustomMessage>;
        decodeCustomMessage: (data: string) => lnrpc.CustomMessage;
    };
    channel: {
        channelBalance: () => Promise<lnrpc.ChannelBalanceResponse>;
        channelAcceptor: () => Promise<string>;
        decodeChannelAcceptRequest: (data: any) => lnrpc.ChannelAcceptRequest;
        channelAcceptorResponse: (
            pending_chan_id: Uint8Array,
            accept: boolean,
            zero_conf?: boolean
        ) => Promise<void>;
        closeChannel: (
            fundingTxId: string,
            outputIndex: number,
            force?: boolean,
            sat_per_vbyte?: number,
            delivery_address?: string,
            requestId?: string
        ) => Promise<string>;
        listChannels: () => Promise<lnrpc.ListChannelsResponse>;
        openChannel: (
            pubkey: string,
            amount: number,
            privateChannel: boolean,
            feeRateSat?: number,
            scidAlias?: boolean,
            min_confs?: number,
            spend_unconfirmed?: boolean,
            simpleTaprootChannel?: boolean,
            fund_max?: boolean,
            utxos?: Array<string>,
            funding_shim?: any,
            close_address?: string,
            requestId?: string
        ) => Promise<string>;
        openChannelSync: (
            pubkey: string,
            amount: number,
            privateChannel: boolean,
            feeRateSat?: number,
            scidAlias?: boolean,
            min_confs?: number,
            spend_unconfirmed?: boolean,
            simpleTaprootChannel?: boolean,
            fund_max?: boolean,
            utxos?: Array<string>,
            close_address?: string
        ) => Promise<lnrpc.ChannelPoint>;
        openChannelAll: (
            pubkey: string,
            privateChannel: boolean,
            feeRateSat?: number
        ) => Promise<lnrpc.ChannelPoint>;
        pendingChannels: () => Promise<lnrpc.PendingChannelsResponse>;
        closedChannels: () => Promise<lnrpc.ClosedChannelsResponse>;
        getChanInfo: (chanId: string) => Promise<lnrpc.ChannelEdge>;
        subscribeChannelEvents: () => Promise<string>;
        decodeChannelEvent: (data: string) => lnrpc.ChannelEventUpdate;
        decodeOpenStatusUpdate: (data: string) => lnrpc.OpenStatusUpdate;
        decodeCloseStatusUpdate: (data: string) => lnrpc.CloseStatusUpdate;
        exportAllChannelBackups: () => Promise<lnrpc.ChanBackupSnapshot>;
        restoreChannelBackups: (
            data: Uint8Array
        ) => Promise<lnrpc.RestoreBackupResponse>;
        abandonChannel: (
            fundingTxId: string,
            outputIndex: number,
            pendingFundingShimOnly?: boolean,
            iKnowWhatIAmDoing?: boolean
        ) => Promise<lnrpc.AbandonChannelResponse>;
        updateChannelPolicy: (data: {
            base_fee_msat?: string;
            fee_rate_ppm?: number;
            time_lock_delta?: number;
            min_htlc_msat?: string;
            min_htlc_msat_specified?: boolean;
            max_htlc_msat?: string;
            chan_point?: { funding_txid_str: string; output_index: number };
            global?: boolean;
            create_missing_edge?: boolean;
        }) => Promise<lnrpc.PolicyUpdateResponse>;
    };
    onchain: {
        getTransactions: (data?: any) => Promise<lnrpc.TransactionDetails>;
        newAddress: (
            type: lnrpc.AddressType,
            account?: string
        ) => Promise<lnrpc.NewAddressResponse>;
        newChangeAddress: (
            type: walletrpc.AddressType,
            account?: string
        ) => Promise<walletrpc.AddrResponse>;
        sendCoins: (
            address: string,
            sat: number,
            feeRate?: number,
            spend_unconfirmed?: boolean,
            send_all?: boolean,
            outpoints?: Array<OutPoint>,
            label?: string
        ) => Promise<lnrpc.SendCoinsResponse>;
        sendCoinsAll: (
            address: string,
            feeRate?: number
        ) => Promise<lnrpc.SendCoinsResponse>;
        walletBalance: ({
            account
        }: {
            account?: string;
        }) => Promise<lnrpc.WalletBalanceResponse>;
        subscribeTransactions: () => Promise<string>;
    };
    wallet: {
        decodeInvoiceResult: (data: string) => lnrpc.Invoice;
        genSeed: (
            passphrase: string | undefined
        ) => Promise<lnrpc.GenSeedResponse>;
        initWallet: (
            seed: string[],
            password: string,
            recoveryWindow?: number,
            channelBackupsBase64?: string,
            aezeedPassphrase?: string
        ) => Promise<void>;
        subscribeInvoices: () => Promise<string>;
        unlockWallet: (password: string) => Promise<void>;
        deriveKey: (
            keyFamily: number,
            keyIndex: number
        ) => Promise<signrpc.KeyDescriptor>;
        derivePrivateKey: (
            keyFamily: number,
            keyIndex: number
        ) => Promise<signrpc.KeyDescriptor>;
        verifyMessageNodePubkey: (
            signature: string,
            msg: Uint8Array
        ) => Promise<lnrpc.VerifyMessageResponse>;
        signMessage: (
            keyFamily: number,
            keyIndex: number,
            msg: Uint8Array
        ) => Promise<signrpc.SignMessageResp>;
        signMessageNodePubkey: (
            msg: Uint8Array
        ) => Promise<lnrpc.SignMessageResponse>;
        bumpFee: ({
            outpoint,
            immediate,
            sat_per_vbyte,
            budget
        }: {
            outpoint: lnrpc.OutPoint;
            immediate?: boolean;
            sat_per_vbyte?: Long;
            budget?: Long;
        }) => Promise<walletrpc.BumpFeeResponse>;
        bumpForceCloseFee: ({
            chan_point,
            target_conf,
            immediate,
            starting_feerate,
            budget
        }: {
            chan_point: lnrpc.OutPoint;
            target_conf?: number;
            immediate?: boolean;
            starting_feerate?: Long;
            budget?: Long;
        }) => Promise<walletrpc.BumpForceCloseFeeResponse>;
        fundPsbt: ({
            account,
            psbt,
            raw,
            spend_unconfirmed,
            sat_per_vbyte
        }: {
            account?: string;
            psbt?: Uint8Array;
            raw: walletrpc.TxTemplate;
            spend_unconfirmed?: boolean;
            sat_per_vbyte?: Long;
        }) => Promise<walletrpc.FundPsbtResponse>;
        releaseOutput: (
            request: walletrpc.IReleaseOutputRequest
        ) => Promise<walletrpc.ReleaseOutputResponse>;
        signPsbt: ({
            funded_psbt
        }: {
            funded_psbt?: Uint8Array;
        }) => Promise<walletrpc.SignPsbtResponse>;
        finalizePsbt: ({
            funded_psbt
        }: {
            funded_psbt: Uint8Array;
        }) => Promise<walletrpc.FinalizePsbtResponse>;
        publishTransaction: ({
            tx_hex
        }: {
            tx_hex: Uint8Array;
        }) => Promise<walletrpc.PublishResponse>;
        listAccounts: () => Promise<walletrpc.ListAccountsResponse>;
        listAddresses: () => Promise<walletrpc.ListAddressesResponse>;
        importAccount: ({
            name,
            extended_public_key,
            master_key_fingerprint,
            address_type,
            dry_run
        }: {
            name: string;
            extended_public_key: string;
            master_key_fingerprint?: Uint8Array;
            address_type?: number;
            dry_run: boolean;
        }) => Promise<walletrpc.ImportAccountResponse>;
        rescan: ({
            start_height
        }: {
            start_height: number;
        }) => Promise<walletrpc.RescanResponse>;
    };
    autopilot: {
        status: () => Promise<autopilotrpc.StatusResponse>;
        modifyStatus: (
            enable: boolean
        ) => Promise<autopilotrpc.ModifyStatusResponse>;
        queryScores: () => Promise<autopilotrpc.QueryScoresResponse>;
        setScores: (scores: any) => Promise<autopilotrpc.SetScoresResponse>;
    };
    scheduledSync: {
        checkScheduledSyncWorkStatus: () => Promise<WorkInfo>;
    };
    chantools: {
        sweepRemoteClosed: ({
            seed,
            apiUrl,
            sweepAddr,
            recoveryWindow,
            feeRate,
            sleepSeconds,
            publish,
            isTestNet
        }: {
            seed: string;
            apiUrl: string;
            sweepAddr: string;
            recoveryWindow: number;
            feeRate: number;
            sleepSeconds: number;
            publish: boolean;
            isTestNet: boolean;
        }) => Promise<string>;
    };
    swaps: {
        createClaimTransaction: ({
            endpoint,
            swapId,
            claimLeaf,
            refundLeaf,
            privateKey,
            servicePubKey,
            transactionHash,
            pubNonce
        }: {
            endpoint: string;
            swapId: string;
            claimLeaf: string;
            refundLeaf: string;
            privateKey: string;
            servicePubKey: string;
            transactionHash: string;
            pubNonce: string;
        }) => Promise<string>;
        buildReverseClaimTransaction: (args: {
            endpoint: string;
            swapId: string;
            claimLeaf: string;
            refundLeaf: string;
            privateKey: string;
            servicePubKey: string;
            preimageHex: string;
            transactionHex: string;
            lockupAddress: string;
            destinationAddress: string;
            feeRate: number;
            minerFee: number;
            network: string;
        }) => Promise<string>;
        buildRefundTransaction: (args: {
            endpoint: string;
            swapId: string;
            claimLeaf: string;
            refundLeaf: string;
            transactionHex: string;
            privateKey: string;
            servicePubKey: string;
            feeRate: number;
            minerFee?: number;
            timeoutBlockHeight: number;
            destinationAddress: string;
            lockupAddress: string;
            cooperative?: boolean;
            network: string;
        }) => Promise<string>;
    };
    wtclient: {
        WatchtowerClientAddTower: (
            pubkey: string,
            address: string
        ) => Promise<wtclientrpc.AddTowerResponse>;
        WatchtowerClientRemoveTower: (
            pubkey: string,
            address?: string
        ) => Promise<wtclientrpc.RemoveTowerResponse>;
        WatchtowerClientListTowers: (
            includeSessions?: boolean
        ) => Promise<wtclientrpc.ListTowersResponse>;
        WatchtowerClientGetTowerInfo: (
            pubkey: string,
            includeSessions?: boolean
        ) => Promise<wtclientrpc.Tower>;
        WatchtowerClientGetStats: () => Promise<wtclientrpc.StatsResponse>;
        WatchtowerClientGetPolicy: (
            policyType?: wtclientrpc.PolicyType
        ) => Promise<wtclientrpc.PolicyResponse>;
        WatchtowerClientDeactivateTower: (
            pubkey: string
        ) => Promise<wtclientrpc.DeactivateTowerResponse>;
        WatchtowerClientTerminateSession: (
            sessionId: string
        ) => Promise<wtclientrpc.TerminateSessionResponse>;
    };
}

// @ts-ignore:next-line
export default {
    index: {
        initialize,
        writeConfig,
        checkStatus,
        subscribeState,
        decodeState,
        startLnd,
        stopLnd,
        gossipSync,
        cancelGossipSync,
        checkICloudEnabled,
        checkApplicationSupportExists,
        checkLndFolderExists,
        createIOSApplicationSupportAndLndDirectories,
        TEMP_moveLndToApplicationSupport,
        excludeLndICloudBackup,

        addInvoice,
        cancelInvoice,
        createOffer,
        decodeOffer,
        listOffers,
        disableOffer,
        enableOffer,
        connectPeer,
        disconnectPeer,
        decodePayReq,
        getRecoveryInfo,
        listUnspent,
        resetMissionControl,
        getNodeInfo,
        getNetworkInfo,
        getInfo,
        lookupInvoice,
        listPeers,
        neutrinoKitStatus,
        readLndLog,
        sendPaymentV2Sync,
        trackPaymentV2,
        queryRoutes,
        listPayments,
        listInvoices,
        subscribeChannelGraph,
        sendKeysendPaymentV2,
        fundingStateStep,
        sendCustomMessage,
        subscribeCustomMessages,
        decodeCustomMessage
    },
    channel: {
        channelBalance,
        closeChannel,
        listChannels,
        openChannel,
        openChannelSync,
        openChannelAll,
        pendingChannels,
        subscribeChannelEvents,
        decodeChannelEvent,
        decodeOpenStatusUpdate,
        decodeCloseStatusUpdate,
        exportAllChannelBackups,
        restoreChannelBackups,
        abandonChannel,
        channelAcceptor,
        decodeChannelAcceptRequest,
        channelAcceptorResponse,
        getChanInfo,
        closedChannels,
        updateChannelPolicy
    },
    onchain: {
        getTransactions,
        newAddress,
        newChangeAddress,
        sendCoins,
        sendCoinsAll,
        walletBalance,
        subscribeTransactions
    },
    wallet: {
        decodeInvoiceResult,
        genSeed,
        initWallet,
        subscribeInvoices,
        unlockWallet,
        deriveKey,
        derivePrivateKey,
        verifyMessageNodePubkey,
        signMessage,
        signMessageNodePubkey,
        bumpFee,
        bumpForceCloseFee,
        fundPsbt,
        releaseOutput,
        signPsbt,
        finalizePsbt,
        publishTransaction,
        listAccounts,
        listAddresses,
        importAccount,
        rescan
    },
    autopilot: {
        status,
        modifyStatus,
        queryScores,
        setScores
    },
    scheduledSync: {
        checkScheduledSyncWorkStatus
    },
    chantools: {
        sweepRemoteClosed
    },
    swaps: {
        createClaimTransaction,
        buildReverseClaimTransaction,
        buildRefundTransaction
    },
    wtclient: {
        WatchtowerClientAddTower,
        WatchtowerClientRemoveTower,
        WatchtowerClientListTowers,
        WatchtowerClientGetTowerInfo,
        WatchtowerClientGetStats,
        WatchtowerClientGetPolicy,
        WatchtowerClientDeactivateTower,
        WatchtowerClientTerminateSession
    }
} as ILndMobileInjections;
