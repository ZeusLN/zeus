import { settingsStore } from '../stores/Stores';
import { parseLdkNodeError } from './ErrorUtils';
import { isReservedSigningMessage } from './LnurlAuthUtils';
// Type-only imports keep unused backends (and their heavy transitive trees
// like lndmobile/proto, ldknode, lnc-rn, and @getalby/sdk) out of cold start.
import type LND from '../backends/LND';
import type LightningNodeConnect from '../backends/LightningNodeConnect';
import type EmbeddedLND from '../backends/EmbeddedLND';
import type LdkNode from '../backends/LdkNode';
import type CLNRest from '../backends/CLNRest';
import type LndHub from '../backends/LndHub';
import type NostrWalletConnect from '../backends/NostrWalletConnect';

export type BackendMethodName =
    | keyof LND
    | keyof LightningNodeConnect
    | keyof EmbeddedLND
    | keyof LdkNode
    | keyof CLNRest
    | keyof LndHub
    | keyof NostrWalletConnect;

class BackendUtils {
    private _lnd?: LND;
    private _lightningNodeConnect?: LightningNodeConnect;
    private _embeddedLND?: EmbeddedLND;
    private _ldkNode?: LdkNode;
    private _clnRest?: CLNRest;
    private _lndHub?: LndHub;
    private _nostrWalletConnect?: NostrWalletConnect;

    get lnd(): LND {
        if (!this._lnd) {
            const Ctor = require('../backends/LND').default;
            this._lnd = new Ctor();
        }
        return this._lnd!;
    }

    get lightningNodeConnect(): LightningNodeConnect {
        if (!this._lightningNodeConnect) {
            const Ctor = require('../backends/LightningNodeConnect').default;
            this._lightningNodeConnect = new Ctor();
        }
        return this._lightningNodeConnect!;
    }

    get embeddedLND(): EmbeddedLND {
        if (!this._embeddedLND) {
            const Ctor = require('../backends/EmbeddedLND').default;
            this._embeddedLND = new Ctor();
        }
        return this._embeddedLND!;
    }

    get ldkNode(): LdkNode {
        if (!this._ldkNode) {
            const Ctor = require('../backends/LdkNode').default;
            this._ldkNode = new Ctor();
        }
        return this._ldkNode!;
    }

    get clnRest(): CLNRest {
        if (!this._clnRest) {
            const Ctor = require('../backends/CLNRest').default;
            this._clnRest = new Ctor();
        }
        return this._clnRest!;
    }

    get lndHub(): LndHub {
        if (!this._lndHub) {
            const Ctor = require('../backends/LndHub').default;
            this._lndHub = new Ctor();
        }
        return this._lndHub!;
    }

    get nostrWalletConnect(): NostrWalletConnect {
        if (!this._nostrWalletConnect) {
            const Ctor = require('../backends/NostrWalletConnect').default;
            this._nostrWalletConnect = new Ctor();
        }
        return this._nostrWalletConnect!;
    }

    getClass = () => {
        const { implementation } = settingsStore;
        switch (implementation) {
            case 'lnd':
                return this.lnd;
            case 'lightning-node-connect':
                return this.lightningNodeConnect;
            case 'embedded-lnd':
                return this.embeddedLND;
            case 'ldk-node':
                return this.ldkNode;
            case 'cln-rest':
                return this.clnRest;
            case 'lndhub':
                return this.lndHub;
            case 'nostr-wallet-connect':
                return this.nostrWalletConnect;
            default:
                return this.lnd;
        }
    };

    private dispatch = <K extends BackendMethodName>(funcName: K, args?: any) =>
        this.call(funcName, args);

    call = (funcName: string, args?: any) => {
        const cls: any = this.getClass();
        // return false if function is not defined in backend, as a fallback
        if (!cls[funcName]) return false;
        const result = cls[funcName].apply(cls, args);
        // Parse LDK Node native error strings into clean messages
        if (
            settingsStore.implementation === 'ldk-node' &&
            result &&
            typeof result.catch === 'function'
        ) {
            return result.catch((error: any) => {
                const parsed = parseLdkNodeError(error);
                const cleanError: any = new Error(parsed);
                // Keep properties the backend set on the error, such as
                // channelClosed, which callers check after a failed close
                if (typeof error === 'object') {
                    Object.assign(cleanError, error);
                }
                cleanError.message = parsed;
                cleanError.name = error?.name || 'Error';
                throw cleanError;
            });
        }
        return result;
    };

    getTransactions = (...args: any[]) =>
        this.dispatch('getTransactions', args);
    getChannels = (...args: any[]) => this.dispatch('getChannels', args);
    getPendingChannels = (...args: any[]) =>
        this.dispatch('getPendingChannels', args);
    getClosedChannels = (...args: any[]) =>
        this.dispatch('getClosedChannels', args);
    getChannelInfo = (...args: any[]) => this.dispatch('getChannelInfo', args);
    getBlockchainBalance = (...args: any[]) =>
        this.dispatch('getBlockchainBalance', args);
    getLightningBalance = (...args: any[]) =>
        this.dispatch('getLightningBalance', args);
    sendCoins = (...args: any[]) => this.dispatch('sendCoins', args);
    sendCustomMessage = (...args: any[]) =>
        this.dispatch('sendCustomMessage', args);
    subscribeCustomMessages = (...args: any[]) =>
        this.dispatch('subscribeCustomMessages', args);
    getMyNodeInfo = (...args: any[]) => this.dispatch('getMyNodeInfo', args);
    getNetworkInfo = (...args: any[]) => this.dispatch('getNetworkInfo', args);
    getRecoveryInfo = (...args: any[]) =>
        this.dispatch('getRecoveryInfo', args);
    getInvoices = (...args: any[]) => this.dispatch('getInvoices', args);
    createInvoice = (...args: any[]) => this.dispatch('createInvoice', args);
    getPayments = (...args: any[]) => this.dispatch('getPayments', args);
    lookupPayment = (...args: any[]) => this.dispatch('lookupPayment', args);
    getNewAddress = (...args: any[]) => this.dispatch('getNewAddress', args);
    getNewChangeAddress = (...args: any[]) =>
        this.dispatch('getNewChangeAddress', args);
    openChannelSync = (...args: any[]) =>
        this.dispatch('openChannelSync', args);
    openChannelStream = (...args: any[]) =>
        this.dispatch('openChannelStream', args);
    connectPeer = (...args: any[]) => this.dispatch('connectPeer', args);
    listPeers = (...args: any[]) => this.dispatch('listPeers', args);
    disconnectPeer = (...args: any[]) => this.dispatch('disconnectPeer', args);
    decodePaymentRequest = (...args: any[]) =>
        this.dispatch('decodePaymentRequest', args);
    payLightningInvoice = (...args: any[]) =>
        this.dispatch('payLightningInvoice', args);
    payLightningInvoiceStreaming = (...args: any[]) =>
        this.call('payLightningInvoiceStreaming', args);
    sendKeysend = (...args: any[]) => this.dispatch('sendKeysend', args);
    closeChannel = (...args: any[]) => this.dispatch('closeChannel', args);
    spliceIn = (...args: any[]) => this.dispatch('spliceIn', args);
    spliceOut = (...args: any[]) => this.dispatch('spliceOut', args);
    getSpliceTransactionStatus = (...args: any[]) =>
        this.dispatch('getSpliceTransactionStatus', args);
    getSpliceHistory = (...args: any[]) =>
        this.dispatch('getSpliceHistory', args);
    getNodeInfo = (...args: any[]) => this.dispatch('getNodeInfo', args);
    getFees = (...args: any[]) => this.dispatch('getFees', args);
    setFees = (...args: any[]) => this.dispatch('setFees', args);
    updateChannelPolicy = (...args: any[]) =>
        this.dispatch('updateChannelPolicy', args);
    getRoutes = (...args: any[]) => this.dispatch('getRoutes', args);
    getForwardingHistory = (...args: any[]) =>
        this.dispatch('getForwardingHistory', args);
    getUTXOs = (...args: any[]) => this.dispatch('getUTXOs', args);
    listAccounts = (...args: any[]) => this.dispatch('listAccounts', args);
    importAccount = (...args: any[]) => this.dispatch('importAccount', args);
    listAddresses = (...args: any[]) => this.dispatch('listAddresses', args);
    // Backstop for every caller that signs with the node key through
    // BackendUtils. Each backend's lnurlAuth calls its own signMessage
    // directly, so LNURL-auth is not affected. The Olympus restore flow in
    // ChannelMigrationUtils signs through lndmobile and checks separately.
    signMessage = (...args: any[]) =>
        isReservedSigningMessage(args[0])
            ? Promise.reject(
                  new Error(
                      'Refusing to sign the LNURL-auth key derivation phrase'
                  )
              )
            : this.dispatch('signMessage', args);
    verifyMessage = (...args: any[]) => this.dispatch('verifyMessage', args);
    signMessageWithAddr = (...args: any[]) =>
        this.dispatch('signMessageWithAddr', args);
    verifyMessageWithAddr = (...args: any[]) =>
        this.dispatch('verifyMessageWithAddr', args);
    lnurlAuth = (...args: any[]) => this.dispatch('lnurlAuth', args);

    fundPsbt = (...args: any[]) => this.dispatch('fundPsbt', args);
    releaseOutput = (...args: any[]) => this.dispatch('releaseOutput', args);
    abandonChannel = (...args: any[]) => this.dispatch('abandonChannel', args);
    signPsbt = (...args: any[]) => this.dispatch('signPsbt', args);
    finalizePsbt = (...args: any[]) => this.dispatch('finalizePsbt', args);
    publishTransaction = (...args: any[]) =>
        this.dispatch('publishTransaction', args);
    fundingStateStep = (...args: any[]) =>
        this.dispatch('fundingStateStep', args);
    bumpFee = (...args: any[]) => this.dispatch('bumpFee', args);
    bumpForceCloseFee = (...args: any[]) =>
        this.dispatch('bumpForceCloseFee', args);
    lookupInvoice = (...args: any[]) => this.dispatch('lookupInvoice', args);
    // return an unsubscribe function, or false on backends
    // with no real-time payment detection
    watchInvoicePaid = (...args: any[]) =>
        this.dispatch('watchInvoicePaid', args);
    watchOnchainReceived = (...args: any[]) =>
        this.dispatch('watchOnchainReceived', args);
    // return an unsubscribe function, or false on backends that report
    // splices in their channel data instead of as events
    watchSpliceEvents = (...args: any[]) =>
        this.dispatch('watchSpliceEvents', args);
    subscribeInvoice = (...args: any[]) =>
        this.dispatch('subscribeInvoice', args);
    subscribeInvoices = (...args: any[]) =>
        this.dispatch('subscribeInvoices', args);
    subscribeTransactions = (...args: any[]) =>
        this.dispatch('subscribeTransactions', args);
    // returns an unsubscribe function
    watchActivityUpdates = (...args: any[]) =>
        this.dispatch('watchActivityUpdates', args);
    initChanAcceptor = (...args: any[]) =>
        this.dispatch('initChanAcceptor', args);
    rescan = (...args: any[]) => this.dispatch('rescan', args);

    // LSPS1 Native (for embedded LDK Node)
    lsps1RequestChannel = (...args: any[]) =>
        this.dispatch('lsps1RequestChannel', args);
    lsps1CheckOrderStatus = (...args: any[]) =>
        this.dispatch('lsps1CheckOrderStatus', args);
    requestLsps1Liquidity = (...args: any[]) =>
        this.dispatch('requestLsps1Liquidity', args);
    checkLsps1OrderStatus = (...args: any[]) =>
        this.dispatch('checkLsps1OrderStatus', args);

    // LSPS7 Native (for embedded LDK Node)
    lsps7GetExtendableChannels = (...args: any[]) =>
        this.dispatch('lsps7GetExtendableChannels', args);
    lsps7CreateOrder = (...args: any[]) =>
        this.dispatch('lsps7CreateOrder', args);
    lsps7CheckOrderStatus = (...args: any[]) =>
        this.dispatch('lsps7CheckOrderStatus', args);

    // BOLT 12 / Offers
    listOffers = (...args: any[]) => this.dispatch('listOffers', args);
    createOffer = (...args: any[]) => this.dispatch('createOffer', args);
    disableOffer = (...args: any[]) => this.dispatch('disableOffer', args);
    fetchInvoiceFromOffer = (...args: any[]) =>
        this.dispatch('fetchInvoiceFromOffer', args);
    decodeOffer = (...args: any[]) => this.dispatch('decodeOffer', args);
    payOffer = (...args: any[]) => this.dispatch('payOffer', args);
    createWithdrawalRequest = (...args: any[]) =>
        this.dispatch('createWithdrawalRequest', args);
    redeemWithdrawalRequest = (...args: any[]) =>
        this.dispatch('redeemWithdrawalRequest', args);

    // Watchtowers
    listWatchtowers = (...args: any[]) =>
        this.dispatch('listWatchtowers', args);
    addWatchtower = (...args: any[]) => this.dispatch('addWatchtower', args);
    removeWatchtower = (...args: any[]) =>
        this.dispatch('removeWatchtower', args);
    getWatchtowerInfo = (...args: any[]) =>
        this.dispatch('getWatchtowerInfo', args);
    deactivateWatchtower = (...args: any[]) =>
        this.dispatch('deactivateWatchtower', args);
    getWatchtowerStats = (...args: any[]) =>
        this.dispatch('getWatchtowerStats', args);
    getWatchtowerPolicy = (...args: any[]) =>
        this.dispatch('getWatchtowerPolicy', args);
    terminateWatchtowerSession = (...args: any[]) =>
        this.dispatch('terminateWatchtowerSession', args);

    // lndhub
    login = (...args: any[]) => this.dispatch('login', args);

    // services
    supportsNostrWalletConnectService = () =>
        this.dispatch('supportsNostrWalletConnectService');
    supportsActivityPaging = () => this.dispatch('supportsActivityPaging');
    supportsActivityDateFilter = () =>
        this.dispatch('supportsActivityDateFilter');
    supportsWatchtowerClient = () => this.dispatch('supportsWatchtowerClient');
    supportsPeers = () => this.dispatch('supportsPeers');
    supportsFlowLSP = () => this.dispatch('supportsFlowLSP');
    supportsLSPScustomMessage = () =>
        this.dispatch('supportsLSPScustomMessage');
    supportsLSPS1rest = () => this.dispatch('supportsLSPS1rest');
    supportsLSPS1native = () => this.dispatch('supportsLSPS1native');
    supportsLSPS7native = () => this.dispatch('supportsLSPS7native');
    supportsMessageSigning = () => this.dispatch('supportsMessageSigning');
    supportsMessageVerification = () =>
        this.dispatch('supportsMessageVerification');
    requiresVerifyPubkey = () => this.dispatch('requiresVerifyPubkey');
    supportsLnurlAuth = () => this.dispatch('supportsLnurlAuth');
    supportsOnchainBalance = () => this.dispatch('supportsOnchainBalance');
    supportsOnchainSends = () => this.dispatch('supportsOnchainSends');
    supportsOnchainReceiving = () => this.dispatch('supportsOnchainReceiving');
    supportsUnconfirmedTransactionOrigin = () =>
        this.dispatch('supportsUnconfirmedTransactionOrigin');
    supportsLightningSends = () => this.dispatch('supportsLightningSends');
    supportsKeysend = () => this.dispatch('supportsKeysend');
    supportsPaymentLookup = () => this.dispatch('supportsPaymentLookup');
    supportsChannelManagement = () =>
        this.dispatch('supportsChannelManagement');
    supportsCircularRebalancing = () =>
        this.dispatch('supportsCircularRebalancing');
    supportsForceClose = () => this.dispatch('supportsForceClose');
    supportsSplicing = () => this.dispatch('supportsSplicing');
    supportsSpliceOutToAddress = () =>
        this.dispatch('supportsSpliceOutToAddress');
    supportsSpliceFeeRate = () => this.dispatch('supportsSpliceFeeRate');
    supportsPendingChannels = () => this.dispatch('supportsPendingChannels');
    supportsClosedChannels = () => this.dispatch('supportsClosedChannels');
    supportsMPP = () => this.dispatch('supportsMPP');
    supportsAMP = () => this.dispatch('supportsAMP');
    supportsCoinControl = () => this.dispatch('supportsCoinControl');
    supportsChannelCoinControl = () =>
        this.dispatch('supportsChannelCoinControl');
    supportsHopPicking = () => this.dispatch('supportsHopPicking');
    supportsAccounts = () => this.dispatch('supportsAccounts');
    supportsAccountImportRescan = () =>
        this.dispatch('supportsAccountImportRescan');
    supportsRouting = () => this.dispatch('supportsRouting');
    supportsForwardingHistory = () =>
        this.dispatch('supportsForwardingHistory');
    supportsNodeInfo = () => this.dispatch('supportsNodeInfo');
    singleFeesEarnedTotal = () => this.dispatch('singleFeesEarnedTotal');
    supportsAddressTypeSelection = () =>
        this.dispatch('supportsAddressTypeSelection');
    supportsTaproot = () => this.dispatch('supportsTaproot');
    supportsBumpFee = () => this.dispatch('supportsBumpFee');
    supportsOnchainSendFeeRate = () =>
        this.dispatch('supportsOnchainSendFeeRate');
    supportsChannelOpenFeeRate = () =>
        this.dispatch('supportsChannelOpenFeeRate');
    supportsChannelOpenMinConfs = () =>
        this.dispatch('supportsChannelOpenMinConfs');
    supportsNetworkInfo = () => this.dispatch('supportsNetworkInfo');
    supportsSimpleTaprootChannels = () =>
        this.dispatch('supportsSimpleTaprootChannels');
    supportsCustomPreimages = () => this.dispatch('supportsCustomPreimages');
    supportsDescriptionHashInvoices = () =>
        this.dispatch('supportsDescriptionHashInvoices');
    supportsDescriptionHashOnlyInvoices = () =>
        this.dispatch('supportsDescriptionHashOnlyInvoices');
    supportsSweep = () => this.dispatch('supportsSweep');
    supportsOnchainSendMax = () => this.dispatch('supportsOnchainSendMax');
    supportsChannelMemo = () => this.dispatch('supportsChannelMemo');
    supportsWithdrawalRequests = () =>
        this.dispatch('supportsWithdrawalRequests');
    supportsOnchainBatching = () => this.dispatch('supportsOnchainBatching');
    supportsChannelBatching = () => this.dispatch('supportsChannelBatching');
    supportsChannelFundMax = () => this.dispatch('supportsChannelFundMax');
    supportsOffers = () => this.dispatch('supportsOffers');
    supportsOffersDirectPay = () => this.dispatch('supportsOffersDirectPay');
    supportsListingOffers = () => this.dispatch('supportsListingOffers');
    supportsBolt12Address = () => this.dispatch('supportsBolt12Address');
    supportsBolt11BlindedRoutes = () =>
        this.dispatch('supportsBolt11BlindedRoutes');
    supportsAddressesWithDerivationPaths = () =>
        this.dispatch('supportsAddressesWithDerivationPaths');
    supportsCustomFeeLimit = () => this.dispatch('supportsCustomFeeLimit');
    isLNDBased = () => this.dispatch('isLNDBased');
    supportInboundFees = () => this.dispatch('supportInboundFees');
    supportsAddressMessageSigning = () =>
        this.dispatch('supportsAddressMessageSigning');
    supportsDevTools = () => {
        return this.isLNDBased() || this.dispatch('supportsDevTools');
    };
    supportsCashuWallet = () => this.dispatch('supportsCashuWallet');
    supportsLightningAddress = () =>
        this.supportsCustomPreimages() || this.supportsCashuWallet();
    supportsNestedSegWit = () => this.dispatch('supportsNestedSegWit');
    supportsSettingInvoiceExpiration = () =>
        this.dispatch('supportsSettingInvoiceExpiration');
    supportsForwardingHistoryChannelFilter = (nodeInfoVersion?: string) => {
        const VersionUtils = require('./VersionUtils').default;
        return (
            this.isLNDBased() &&
            VersionUtils.isSupportedVersion(nodeInfoVersion, 'v0.20.0')
        );
    };

    // Implementation type checks
    isLocalWallet = () => {
        const { implementation } = settingsStore;
        return (
            implementation === 'embedded-lnd' || implementation === 'ldk-node'
        );
    };

    // LNC
    initLNC = (...args: any[]) => this.dispatch('initLNC', args);
    connect = (...args: any[]) => this.dispatch('connect', args);
    checkPerms = () => this.dispatch('checkPerms');
    isConnected = (...args: any[]) => this.dispatch('isConnected', args);
    disconnect = (...args: any[]) => this.dispatch('disconnect', args);

    // NWC
    initNWC = (...args: any[]) => this.dispatch('initNWC', args);

    // CLN - Routes used for CLN circular rebalancing
    askReneCreateLayer = (...args: any[]) =>
        this.dispatch('askReneCreateLayer', args);
    askReneUpdateChannel = (...args: any[]) =>
        this.dispatch('askReneUpdateChannel', args);
    askReneRemoveLayer = (...args: any[]) =>
        this.dispatch('askReneRemoveLayer', args);
    sendPay = (...args: any[]) => this.dispatch('sendPay', args);
    waitSendPay = (...args: any[]) => this.dispatch('waitSendPay', args);

    clearCachedCalls = (...args: any[]) =>
        this.dispatch('clearCachedCalls', args);
}

const backendUtils = new BackendUtils();
export default backendUtils;
