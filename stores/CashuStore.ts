import { action, computed, observable, runInAction } from 'mobx';
import { Alert, Platform } from 'react-native';
import Bolt11Utils from '../utils/Bolt11Utils';
import url from 'url';
import querystring from 'querystring-es3';

// CDK Bridge - Native Cashu Development Kit bindings
import CashuDevKit, {
    CDKMintInfo,
    CDKMintQuote,
    CDKMeltQuote,
    CDKMelted,
    CDKToken,
    CDKTransaction,
    CDKSendKind,
    CDKSpendingConditions,
    CDKP2PKCondition,
    CDKProofWithY
} from '../cashu-cdk';

import { LNURLWithdrawParams } from 'js-lnurl';
import NDK, {
    NDKEvent,
    NDKFilter,
    NDKKind,
    normalizeRelayUrl
} from '@nostr-dev-kit/ndk';
import * as bip39scure from '@scure/bip39';
import {
    generateSecretKey,
    getPublicKey,
    finalizeEvent,
    Relay
} from 'nostr-tools';
import { schnorr } from '@noble/curves/secp256k1.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';

import NostrUtils from '../utils/NostrUtils';
import {
    deriveMintBackupKeypair,
    backupMintsToNostr,
    restoreMintsFromNostr,
    MintBackupRelaysUnreachableError
} from '../utils/NostrMintBackup';

import Invoice from '../models/Invoice';
import CashuInvoice from '../models/CashuInvoice';
import CashuPayment from '../models/CashuPayment';
import CashuToken from '../models/CashuToken';

import Storage, { getRawItem, removeRawItem, KEY_PREFIX } from '../storage';

import { activityStore, connectivityStore, nodeInfoStore } from './Stores';
import InvoicesStore from './InvoicesStore';
import ChannelsStore from './ChannelsStore';
import SettingsStore, { DEFAULT_NOSTR_RELAYS } from './SettingsStore';
import ModalStore from './ModalStore';

import Base64Utils from '../utils/Base64Utils';
import { BIP39_WORD_LIST } from '../utils/Bip39Utils';
import CashuUtils, {
    isMeltPaid,
    isMeltSettledUnpaid,
    meltQuoteOutcome,
    MintPaymentStatus,
    MintProgressInfo,
    MultimintProgressCallback,
    MultinutPaymentStep,
    normalizeMeltState,
    PendingMelt,
    selectUntrackedCdkMelts
} from '../utils/CashuUtils';
import { cashuErrorForDisplay, errorToUserFriendly } from '../utils/ErrorUtils';
import { isLnurlCallbackAllowed } from '../utils/LnurlPayUtils';
import { fetchLnurlUrl } from '../utils/LnurlFetchUtils';
import { localeString } from '../utils/LocaleUtils';
import MigrationsUtils from '../utils/MigrationUtils';
import { themeColor, getUpgradeBackgroundColor } from '../utils/ThemeUtils';
import { RATING_MODAL_TRIGGER_DELAY } from '../utils/RatingUtils';
import { runWhenIdle } from '../utils/SchedulingUtils';

import NavigationService from '../NavigationService';

const RESTORE_PROOFS_EVENT_NAME = 'RESTORING_PROOF_EVENT';

const UPGRADE_THRESHOLDS = [10000, 25000, 50000, 100000];
const UPGRADE_MESSAGES: { [key: number]: string } = {
    10000: 'cashu.upgradePrompt.message10k',
    25000: 'cashu.upgradePrompt.message25k',
    50000: 'cashu.upgradePrompt.message50k',
    100000: 'cashu.upgradePrompt.message100k'
};
const UPGRADE_TITLES: { [key: number]: string } = {
    10000: 'cashu.upgradePrompt.title10k',
    25000: 'cashu.upgradePrompt.title25k',
    50000: 'cashu.upgradePrompt.title50k',
    100000: 'cashu.upgradePrompt.title100k'
};

// NDK's pool connect resolves only once EVERY relay reports CONNECTED, or once
// this timeout elapses. Without a timeout it waits forever, and our default
// relay set is never fully reachable (some require auth, some are often down).
//
// We also opt out of NDK's outbox model, which defaults to on. Mint discovery
// subscribes with hundreds of authors, and outbox tracking resolves each
// author's relay list and reconnects the subscription as those arrive, growing
// the pool past 40 relays and starving the JS thread for minutes.
const NDK_CONNECT_TIMEOUT_MS = 2000;
// If no relay is connected when connect() returns, wait this long for a
// first one before giving up, so slow or proxied networks still work.
const NDK_FIRST_RELAY_TIMEOUT_MS = 8000;
// Upper bound for a single fetchEvents call, which otherwise has no timeout.
const NDK_FETCH_TIMEOUT_MS = 15000;

// How long a melt quote check waits for the mint to answer. CDK sets no
// timeout of its own. One reconcilePendingMelts pass runs at a time, and the
// pay path keeps its quote from reconcile until it has checked it, so a mint
// that accepts the connection and never answers would hold either until
// restart. Same bound as the mint info fetch.
const MELT_QUOTE_CHECK_TIMEOUT_MS = 10000;
const MELT_QUOTE_CHECK_TIMEOUT = 'MeltQuoteCheckTimeout';
const isMeltQuoteCheckTimeout = (error: any) =>
    error?.name === MELT_QUOTE_CHECK_TIMEOUT;

// How long the single-mint pay path waits for CDK's melt call before it
// reports the payment as in flight. CDK sets no timeout on the call either:
// with the mint gone mid-melt it was still waiting after 3 minutes (#5090).
// Same as the default Lightning payment timeout (timeoutSeconds).
const MELT_TIMEOUT_MS = 60000;
const MELT_TIMEOUT = 'MeltTimeout';
const isMeltTimeout = (error: any) => error?.name === MELT_TIMEOUT;

const MELT_QUOTE_EXPIRY_MARGIN_SECONDS = 5;

const isMeltQuoteStale = (expiry?: number): boolean => {
    // A missing expiry is treated as not stale so we don't re-quote
    // what the mint gave no expiry for.
    if (!expiry) return false;
    return (
        expiry <=
        Math.floor(Date.now() / 1000) + MELT_QUOTE_EXPIRY_MARGIN_SECONDS
    );
};

// How long an offline-token sweep waits for the sweep reset() stopped on the
// same wallet. CDK sets no request timeout, and a swap only gets one when the
// mint lists it under NUT-19, so a claim the mint never answers would hold the
// wallet's sweeps until restart. Past this the sweep claims the stored queue,
// the stopped sweep's token included, as before #5579.
const OFFLINE_SWEEP_WAIT_MS = 30000;

// The message of CDK's Error::Timeout, which a claim gets when the mint does
// not answer in time (for a swap, within the mint's NUT-19 window). It has no
// protocol code (50000 over the FFI), so the native modules reject it as
// GENERIC_ERROR and mapCDKError maps it to Generic. Checked against CDK
// 0.18.8. Recheck on a CDK bump: an exact-text match breaks silently if
// Error::Timeout is reworded
const CDK_TIMEOUT_MESSAGE = 'Operation timeout';
const isNetworkOrTimeoutError = (error: any) =>
    error?.type === 'Network' || error?.message === CDK_TIMEOUT_MESSAGE;

// Saga recovery runs per mint once each time the wallet loads; a mint where
// it throws or leaves failed or skipped sagas is tried this many times in all,
// at least this far apart (Activity checks pending items more than once on
// opening)
const SAGA_RECOVERY_MAX_ATTEMPTS = 3;
const SAGA_RECOVERY_RETRY_MS = 60 * 1000;

// How long initializeCDK waits for receives still running on the open CDK
// wallet before it opens the next one. CDK sets no timeout of its own, and
// the next wallet's connect waits here, so a mint that never answers must
// not hold it forever.
const RECEIVE_DRAIN_TIMEOUT_MS = 30000;

// ZEUS official npub for trusted mint recommendations
const ZEUS_NPUB =
    'npub1xnf02f60r9v0e5kty33a404dm79zr7z2eepyrk5gsq3m7pwvsz2sazlpr5';

interface Wallet {
    walletId: string;
    pubkey: string;
    errorConnecting: boolean;
}

interface MintRecommendation {
    count: number;
    url: string;
}

export type NostrMintBackupOutcome = 'published' | 'heldBack' | 'noSeed';

export interface ScoredMint {
    url: string;
    count: number;
    score: number;
    avgRating: number;
    reviewCount: number;
}

export interface MintReviewRating {
    score: number;
    max: number;
}

export interface MintReview {
    pubkey: string;
    content: string;
    createdAt: number;
    mintUrl: string;
    rating?: MintReviewRating;
}

/**
 * Parses a rating from review content in format [n/m] at the beginning.
 * Returns the rating object and the remaining content with the rating stripped.
 */
const parseReviewRating = (
    content: string
): { rating?: MintReviewRating; cleanContent: string } => {
    if (!content) {
        return { cleanContent: '' };
    }

    const ratingRegex = /^\s*\[(\d+)\/(\d+)\]\s*/;
    const match = content.match(ratingRegex);

    if (match) {
        const score = parseInt(match[1], 10);
        const max = parseInt(match[2], 10);

        if (score >= 0 && max > 0 && score <= max) {
            return {
                rating: { score, max },
                cleanContent: content.replace(ratingRegex, '').trim()
            };
        }
    }

    return { cleanContent: content.trim() };
};

export interface ReviewerProfile {
    pubkey: string;
    npub: string;
    name?: string;
    picture?: string;
}

interface ClaimTokenResponse {
    success: boolean;
    errorMessage: string;
    warningMessage?: string;
}

// Reason a mint was excluded by the multi-mint planner. 'selfSend' marks
// the mint as the destination of the invoice (e.g. Nutshell's "internal
// mpp not allowed") — the user can act on this by selecting a different
// mint to cover the shortfall.
type MultimintSkipReason =
    | 'selfSend'
    | 'mppRejected'
    | 'noBalance'
    | 'addFailed'
    | 'feeOverBalance'
    | 'requoteFailed'
    | 'networkError';

type PlannerSkip = { mintUrl: string; reason: MultimintSkipReason };

type PlannedMeltQuote = {
    mintUrl: string;
    meltQuote: CDKMeltQuote;
    // When true, this entry is a regular (non-MPP) melt quote and the
    // executor must use CashuDevKit.melt(mintUrl, quote.id) rather than
    // meltPartial. Used when the multi-mint planner falls back to a
    // single mint (only one selected mint had funds, or MPP was
    // rejected by the destination mint).
    useRegularMelt?: boolean;
};

// What getPayReq prepared for one invoice: its decode and the melt quotes
// to pay it with. It belongs to the caller that asked for it and is handed
// back to payLnInvoiceFromEcash, so the invoice reviewed, the quotes shown
// and what is melted can't come from different requests.
export interface CashuPaymentPlan {
    paymentRequest: string; // bolt11 invoice
    // undefined when the invoice could not be decoded
    payReq?: Invoice;
    // the single mint quote, when one mint pays
    meltQuote?: {
        quote: string;
        amount: number;
        fee_reserve: number;
        state: string;
        expiry: number;
        payment_preimage?: string | null;
    };
    // the mint that issued meltQuote, which is the only mint that can
    // melt it
    mintUrl?: string;
    // one quote per mint, when several mints pay
    meltQuotes: PlannedMeltQuote[];
    // whether the invoice was planned for several mints. The plan is paid
    // the way it was quoted, even if the mint selection changes before
    // the payment starts
    multiMint: boolean;
    feeEstimate?: number;
    // why the invoice can't be paid as planned, if it can't
    error?: string;
    // Mints the multi-mint planner left out for this invoice, with a
    // classified reason, so a not enough funds message can name the mint
    // that couldn't take part (e.g. the invoice's own mint)
    plannerSkips: PlannerSkip[];
    // Inputs of the sufficiency check, so the payment views can extend it
    // with the donation that is sent from the same mints right after the
    // invoice is paid: the balance the payment can be drawn from (the one
    // mint, or every mint the multi-mint planner can use) and the amount
    // quoted for the invoice. Both stay 0 when the invoice was not quoted.
    mintBalance: number;
    amount: number;
}

export default class CashuStore {
    // Bumped by each createInvoice call and by clearInvoice, so a quote that
    // arrives after a newer request or after the invoice was cleared does
    // not replace the invoice on screen
    private createInvoiceRequestId = 0;

    // Payment hashes of the invoices payLnInvoiceFromEcash is paying now
    private paymentHashesInFlight = new Set<string>();

    @observable public mintUrls: Array<string> = [];
    @observable public selectedMintUrl: string;
    @observable public randomizeMintSelection: boolean = false;
    @observable public selectedMintUrls: string[] = [];
    @observable public cashuWallets: { [key: string]: Wallet } = {};
    @observable public multiMintSelectedUrls: string[] = [];
    @observable public totalBalanceSats: number;
    // Per-mint data fetched from CDK
    @observable public mintBalances: { [key: string]: number } = {};
    @observable public mintInfos: { [key: string]: CDKMintInfo } = {};
    @observable public invoices?: Array<CashuInvoice>;
    @observable public payments?: Array<CashuPayment>;
    @observable public receivedTokens?: Array<CashuToken>;
    @observable public sentTokens?: Array<CashuToken>;
    // Melts the mint has taken ecash for but has not settled, re-checked by
    // reconcilePendingMelts
    @observable public pendingMelts: Array<PendingMelt> = [];
    // Quotes whose melt call has not returned yet, plus the single-mint pay
    // path's quote until it has recorded the outcome (trackAndMelt
    // keepHeld). reconcilePendingMelts leaves these to the caller.
    private meltsInProgress = new Set<string>();
    // The reconcilePendingMelts pass in progress, joined by later callers
    private reconcileRun?: Promise<void>;
    // Mints (normalized) whose interrupted CDK operations have been
    // recovered since the wallet loaded, and recovery attempts per mint
    private sagaRecoveryDone = new Set<string>();
    private sagaRecoveryAttempts = new Map<string, number>();
    private sagaRecoveryLastAttempt = new Map<string, number>();
    // Mints CDK held when the wallet loaded that are not in mintUrls: added
    // through ensureMintAdded to sweep a token (claimToken to self-custody,
    // sweepOfflinePendingTokens), or re-added after the user removed them.
    // recoverIncompleteSagas removes each from CDK once nothing is left on
    // it. Removing one earlier strands its interrupted operations and hides
    // its balance, because CDK only loads proofs and sagas for mints it has
    private onDemandMintUrls: string[] = [];
    // CDK transactions loaded from history (CashuInvoice for incoming, CashuPayment for outgoing)
    @observable public cdkInvoices: Array<CashuInvoice> = [];
    // Outgoing CDK transactions from the last loadTransactions
    @observable public cdkTransactions: Array<CDKTransaction> = [];
    @observable public seedVersion?: string;
    @observable public seedPhrase?: Array<string>;
    @observable public seed?: Uint8Array;
    @observable public invoice?: string;
    @observable public quoteId?: string;
    @observable public lastInvoiceMintUrl?: string;

    @observable public loading = false;
    @observable public initializing = false;
    @observable public creatingInvoice = false;
    @observable public creatingInvoiceError = false;
    @observable public mintingToken = false;
    @observable public mintingTokenError = false;
    @observable public watchedInvoicePaid = false;
    @observable public watchedInvoicePaidAmt?: number | string;
    @observable public restorationProgress?: number;
    @observable public restorationKeyset?: number;
    @observable public loadingMsg?: string;
    @observable public error = false;
    @observable public error_msg?: string;
    @observable public errorAddingMint = false;

    @observable public paymentPreimage?: string;
    @observable public paymentSuccess?: boolean; // true when payment completed successfully
    @observable public paymentError?: boolean;
    @observable public paymentErrorMsg?: string;
    // Set alongside paymentError when the mint took the melt but has not
    // settled it, so callers can tell an in-flight payment from a failure
    @observable public inFlightPayment?: CashuPayment;
    @observable public noteKey?: string;
    @observable public paymentStartTime?: number;
    @observable public paymentDuration?: number;
    @observable public paymentFee?: number;

    @observable public mintRecommendations?: MintRecommendation[];
    @observable public trustedMintRecommendations?: MintRecommendation[];
    @observable public cachedRecommendations: Map<
        string,
        {
            recommendations: MintRecommendation[];
            reviews: Map<string, MintReview[]>;
        }
    > = new Map();
    @observable public mintReviews: Map<string, MintReview[]> = new Map();
    @observable public reviewerProfiles: Map<string, ReviewerProfile> =
        new Map();
    @observable public mintInfoCache: Map<string, any> = new Map();
    @observable public loadingTrustedMints = false;
    @observable public loadingReviews = false;
    @observable public submittingReview = false;
    @observable public reviewSubmitSuccess = false;
    @observable public reviewSubmitError = false;
    @observable shownThresholdModals: number[] = [];
    @observable dismissedUpgradeThreshold: number = 0;
    @observable public nostrMintBackupTimestamp?: number;
    // Set while the restore of this wallet's mint list from Nostr is owed
    // (no mint list stored, or <nodeDir>-cashu-nostrMintRestorePending
    // stored) and has not started, is running, has mints that are not in
    // mintUrls yet, or reached no relay. A restore that reached no relay
    // stores that key, so the next initializeWallets() tries it again even
    // if a mint was added or removed in between. No backup is published
    // over the one that has not been read.
    private nostrMintRestorePending = false;

    // CDK integration state
    @observable public cdkInitialized: boolean = false;
    // Cache of mints that have been added to CDK this session
    private addedMintsCache: Set<string> = new Set();
    // Original seed version before CDK migration (preserved for v1 P2PK derivation)
    private originalSeedVersion: string | undefined;
    // Set when initializeCDK stopped because a seed is stored for this
    // wallet that it could not read or use, rather than replace it
    private storedSeedBlockReason?: 'unusable' | 'legacyV1';
    // Background retry of interrupted mint restores, and the session it
    // was started for
    private pendingRestoreRetry?: Promise<void>;
    private pendingRestoreRetrySession?: number;
    // Per normalized mint URL, settles once the retry is done with that mint
    private pendingRestoreRetryMints = new Map<string, Promise<void>>();
    // Normalized URLs of mints removeMint is removing
    private removingMints = new Set<string>();
    // Serializes the read-modify-write updates of the pending restore list
    private pendingRestoreWrites: Promise<void> = Promise.resolve();

    // Offline support
    public get isOffline(): boolean {
        return connectivityStore.isOffline;
    }
    @observable public offlinePendingTokens: Array<CashuToken> = [];
    @observable public offlinePendingBalance: number = 0;
    @observable public offlineSpentTokens: Array<CashuToken> = [];
    @observable public showOfflineSpentAlert: boolean = false;
    private isSweeping: boolean = false;
    // The reconnect callback outlives reset(), so it is registered once
    // per store rather than on every initializeWallets()
    private reconnectCallbackRegistered: boolean = false;
    // Bumped by reset() so background work started for one wallet session
    // can tell that the wallet changed while it ran
    private walletSession = 0;
    // Scopes initializeWallets's loading state so an older run exiting
    // after reset() or a newer init cannot clear the newer run's progress
    private initializeRunId = 0;
    // The offline-token sweep in flight for each wallet (node dir), or the
    // last one reset() stopped. reset() also runs when the same wallet
    // reconnects, and a sweep started then waits for this one and reads the
    // stored queue it leaves instead of submitting its tokens again (#5579)
    private offlineSweeps = new Map<
        string,
        { run: Promise<void>; session: number }
    >();
    // Sessions of stopped sweeps a later sweep stopped waiting for. That
    // sweep submits their tokens again, so when the stopped claim ends
    // with "already spent" the token may be in this wallet already
    private takenOverSweeps = new Set<number>();
    // The node dir initializeWallets() loaded the offline queues from. A
    // wallet switch points getNodeDir() at the next wallet before reset()
    // runs, and the store holds this wallet's queues until then
    private walletNodeDir: string | undefined;
    // receiveTokenCDK and restoreCutOffClaim calls that have not settled.
    // Kept across reset(): one started on the previous wallet is still
    // running on its CDK handles, which the next initializeCDK replaces
    private receivesInFlight: Set<Promise<unknown>> = new Set();
    // Bumped right before initializeWallet swaps the native CDK handles, so
    // a restore that outlived the drain wait knows its balance read may
    // belong to another wallet
    private cdkWalletGeneration = 0;

    settingsStore: SettingsStore;
    invoicesStore: InvoicesStore;
    channelsStore: ChannelsStore;
    modalStore: ModalStore;

    private ndk?: NDK;
    private ndkConnect?: Promise<void>;
    // Discovery calls currently using each NDK instance.
    private ndkUsers = new Map<NDK, number>();

    constructor(
        settingsStore: SettingsStore,
        invoicesStore: InvoicesStore,
        channelsStore: ChannelsStore,
        modalStore: ModalStore
    ) {
        this.settingsStore = settingsStore;
        this.invoicesStore = invoicesStore;
        this.channelsStore = channelsStore;
        this.modalStore = modalStore;
    }

    // =========================================================================
    // CDK Integration Methods
    // =========================================================================

    /**
     * Set loading state
     */
    @action
    public setLoading = (loading: boolean) => {
        this.loading = loading;
    };

    /**
     * Reset payment state before starting a new payment
     */
    @action
    public resetPaymentState = () => {
        this.paymentPreimage = '';
        this.paymentSuccess = false;
        this.paymentError = false;
        this.paymentErrorMsg = '';
        this.inFlightPayment = undefined;
        this.paymentStartTime = undefined;
        this.noteKey = undefined;
    };

    /**
     * Initialize CDK wallet with mnemonic
     * Call this after seed phrase is available
     */
    @action
    public initializeCDK = async (): Promise<boolean> => {
        this.storedSeedBlockReason = undefined;
        if (!CashuDevKit.isAvailable()) {
            console.log('CDK: Not available');
            return false;
        }

        // Read before any awaits (storage reads, seed persistence, wait for
        // receives) so a wallet switch or reset stops this run from mutating
        // or writing under the next wallet
        const session = this.walletSession;
        const sessionNodeDir = this.getNodeDir();

        try {
            let mnemonic: string | null;
            try {
                // initializeWallets is the only other reader of the stored
                // seed and does not run for remote nodes, so claimToken can
                // get here with the stored seed not loaded. Load it first so
                // it is used rather than replaced: remote nodes share the
                // 'lnd' namespace with embedded LND wallets created without
                // an lndDir.
                await this.loadStoredSeed(session, sessionNodeDir);
                if (this.walletChangedSince(session, sessionNodeDir)) {
                    console.log(
                        'CDK: wallet changed during seed load, not opening'
                    );
                    return false;
                }

                // Get mnemonic from seed derivation
                mnemonic = this.getCDKMnemonic();
                if (
                    !mnemonic &&
                    this.seedPhrase &&
                    this.seedPhrase.length > 0
                ) {
                    // A seed is stored for this wallet but CDK can't use
                    // it. Never write a generated seed over it.
                    throw new Error(
                        'Stored cashu seed is not usable, not generating a new one'
                    );
                }
                if (!mnemonic) {
                    // Remote nodes have no wallet seed to derive from, so a
                    // missing stored seed normally means a fresh wallet. But
                    // on iOS it can also mean keychainDesyncMigration failed
                    // for this key and the real seed still sits in the
                    // synchronizable partition; generating a new one here
                    // would permanently shadow it under copy-if-missing.
                    // Check there before generating.
                    mnemonic = await this.recoverSeedFromSyncPartition(
                        session,
                        sessionNodeDir
                    );
                    if (this.walletChangedSince(session, sessionNodeDir)) {
                        console.log(
                            'CDK: wallet changed during seed recovery, not opening'
                        );
                        return false;
                    }
                }
                if (!mnemonic) {
                    const legacySeed = await this.hasLegacySeed(sessionNodeDir);
                    if (this.walletChangedSince(session, sessionNodeDir)) {
                        console.log(
                            'CDK: wallet changed during legacy seed check, not opening'
                        );
                        return false;
                    }
                    if (legacySeed) {
                        // A v1 wallet keeps only its seed bytes and version
                        // until its first CDK start derives a phrase from its
                        // LND seed, which a remote node sharing the namespace
                        // does not have. A generated seed would replace it and
                        // mark it v2-bip39, so the v1 restore would never run.
                        this.storedSeedBlockReason = 'legacyV1';
                        throw new Error(
                            'Stored v1 cashu seed has no phrase yet, not generating a new one'
                        );
                    }
                }
            } catch (e) {
                if (this.walletChangedSince(session, sessionNodeDir)) {
                    return false;
                }
                if (!this.storedSeedBlockReason) {
                    this.storedSeedBlockReason = 'unusable';
                }
                throw e;
            }
            if (!mnemonic) {
                // Generate and persist a mnemonic so CDK can operate
                // and recover funds if a flow is interrupted.
                mnemonic = bip39scure.generateMnemonic(BIP39_WORD_LIST, 128);
                const derivedSeedPhrase = mnemonic.split(' ');

                // Do not initialize with a seed that is not persisted: ecash
                // received under it would be unrecoverable after a restart
                try {
                    const seedStored = await Storage.setItem(
                        sessionNodeDir + '-cashu-seed-phrase',
                        derivedSeedPhrase
                    );
                    if (!seedStored) {
                        throw new Error('Seed phrase write returned false');
                    }
                    const versionStored = await Storage.setItem(
                        sessionNodeDir + '-cashu-seed-version',
                        'v2-bip39'
                    );
                    if (!versionStored) {
                        throw new Error('Seed version write returned false');
                    }
                } catch (storageErr) {
                    console.error(
                        'CDK: Failed to persist generated mnemonic, not initializing:',
                        storageErr
                    );
                    return false;
                }

                if (this.walletChangedSince(session, sessionNodeDir)) {
                    console.log(
                        'CDK: wallet changed while persisting generated seed, not opening'
                    );
                    return false;
                }

                runInAction(() => {
                    this.seedPhrase = derivedSeedPhrase;
                    this.seedVersion = 'v2-bip39';
                });

                console.log(
                    'CDK: Generated and stored mnemonic for remote node'
                );
            }

            // A receive is several native calls (addMint, then receive,
            // which can first wait for saga recovery on the mint), and each
            // one runs on the wallet that is open when it arrives. Opening
            // the next wallet now would send the rest of a running receive
            // to it, on both platforms. On Android initializeWallet also
            // destroys the open wallet's database: a receive the mint has
            // already answered would fail to store the new proofs, and the
            // token would later show as spent by its sender
            await this.waitForReceivesInFlight();
            // The user picked another wallet during the wait, or this
            // wallet's connect started over. The newer connect opens its own
            // wallet, and native initializeWallet builds both at once, so
            // whichever build finishes last would stay open
            if (this.walletChangedSince(session, sessionNodeDir)) {
                console.log('CDK: wallet changed during the wait, not opening');
                return false;
            }
            this.cdkWalletGeneration++;
            await CashuDevKit.initializeWallet(mnemonic, 'sat');

            runInAction(() => {
                this.cdkInitialized = true;
            });

            console.log('CDK: Initialized successfully');
            return true;
        } catch (e) {
            console.error('CDK: Initialization failed:', e);
            return false;
        }
    };

    /**
     * Whether the wallet changed since session and nodeDir were read.
     * reset() bumps walletSession, and selecting another wallet points
     * getNodeDir() at it before its connect runs reset()
     */
    private walletChangedSince = (session: number, nodeDir: string) =>
        session !== this.walletSession || nodeDir !== this.getNodeDir();

    /**
     * Normalize mint URL for consistent comparison
     */
    private normalizeMintUrl = (url: string): string => {
        // Remove trailing slash for consistent format
        return url.replace(/\/+$/, '');
    };

    /**
     * CDK's wallet list (getMintUrls) also holds mints that flows such as
     * sweeping a token or checking proofs added on demand through
     * ensureMintAdded. mintUrls is the list of mints the user approved
     * (Add Mint, onboarding, Nostr restore), and ZEUS Pay redeems trust it,
     * so take only CDK's spelling of the approved mints instead of the
     * whole wallet list. CDK canonicalizes scheme and host casing, so
     * those are folded for the comparison; the path stays case-sensitive.
     */
    private approvedCdkMintUrls = async (
        approvedMintUrls: string[]
    ): Promise<string[]> => {
        const approved = new Set(approvedMintUrls.map(this.mintUrlKey));
        const cdkMintUrls: string[] = (await CashuDevKit.getMintUrls()) || [];
        return cdkMintUrls.filter((url) => approved.has(this.mintUrlKey(url)));
    };

    private mintUrlKey = (url: string): string =>
        this.normalizeMintUrl(url).replace(
            /^[a-z][a-z0-9+.-]*:\/\/[^/]*/i,
            (schemeAndHost) => schemeAndHost.toLowerCase()
        );

    private isApprovedMint = (mintUrl: string): boolean => {
        const key = this.mintUrlKey(mintUrl);
        return this.mintUrls.some((url) => this.mintUrlKey(url) === key);
    };

    /**
     * Balances CDK holds at mints that are not in mintUrls, which no send
     * or pay flow draws from. They come from a token swept to self-custody
     * whose melt did not complete. totalBalanceSats includes them.
     */
    public get unlistedMintBalances(): {
        mintUrl: string;
        balance: number;
    }[] {
        return Object.entries(this.mintBalances)
            .filter(
                ([mintUrl, balance]) =>
                    balance > 0 && !this.isApprovedMint(mintUrl)
            )
            .map(([mintUrl, balance]) => ({ mintUrl, balance }));
    }

    /**
     * The part of totalBalanceSats that send and pay flows can draw from:
     * the balances at mints in mintUrls. Spend checks use it; balance
     * displays keep totalBalanceSats. It sums mintBalances rather than
     * subtracting unlistedMintBalances from totalBalanceSats: removeMint
     * updates totalBalanceSats but not mintBalances, so until the next
     * sync the removed mint's old balance is still in mintBalances.
     * Computed, so observers run again only when the sum changes, not on
     * every sync that replaces mintBalances.
     */
    @computed public get spendableBalanceSats(): number {
        return Object.entries(this.mintBalances)
            .filter(([mintUrl]) => this.isApprovedMint(mintUrl))
            .reduce((sum, [, balance]) => sum + balance, 0);
    }

    /**
     * Ensure a mint is added to CDK, using cache to avoid redundant calls.
     * This is an optimization since addMint is called frequently before operations.
     */
    private ensureMintAdded = async (mintUrl: string): Promise<void> => {
        const normalizedUrl = this.normalizeMintUrl(mintUrl);
        if (this.addedMintsCache.has(normalizedUrl)) {
            return;
        }
        // reset() clears the cache for the next wallet, whose CDK database
        // this addMint did not reach
        const session = this.walletSession;

        try {
            await CashuDevKit.addMint(normalizedUrl);
            if (session !== this.walletSession) return;
            this.addedMintsCache.add(normalizedUrl);
            runInAction(() => {
                if (this.cashuWallets[normalizedUrl]) {
                    this.cashuWallets[normalizedUrl].errorConnecting = false;
                }
            });
        } catch (e) {
            // Don't cache failures - allow retries on subsequent calls.
            // Rethrow so callers fail at the first broken step instead of
            // a later, more confusing one.
            console.error(`CDK: Failed to add mint ${normalizedUrl}:`, e);
            runInAction(() => {
                if (
                    session === this.walletSession &&
                    this.cashuWallets[normalizedUrl]
                ) {
                    this.cashuWallets[normalizedUrl].errorConnecting = true;
                }
            });
            throw e;
        }
    };

    /**
     * Get the raw Cashu seed bytes, deriving from seedPhrase if needed.
     * For v1 users, derives from LND seed bytes [32:64] to preserve the
     * original P2PK key. For v2-bip39, derives from the cashu seed phrase.
     */
    private ensureSeed = (): Uint8Array | null => {
        if (this.seed) return this.seed;

        if (this.originalSeedVersion === 'v1') {
            const lndSeedPhrase = this.settingsStore.seedPhrase;
            if (lndSeedPhrase && lndSeedPhrase.length > 0) {
                const lndMnemonic = lndSeedPhrase.join(' ');
                this.seed = bip39scure
                    .mnemonicToSeedSync(lndMnemonic)
                    .slice(32, 64);
                return this.seed;
            }
        }

        if (this.seedPhrase && this.seedPhrase.length > 0) {
            const mnemonic = this.seedPhrase.join(' ');
            const seed = bip39scure.mnemonicToSeedSync(mnemonic);
            this.seed = seed;
            return this.seed;
        }

        return null;
    };

    /**
     * Get the seed-derived private key hex string for P2PK operations.
     * Uses the same derivation as the original cashu-ts implementation:
     * seed[0:32] bytes → base64 → hex
     */
    private getSeedString = (): string | null => {
        const seed = this.ensureSeed();
        if (!seed) return null;
        return Base64Utils.base64ToHex(
            Base64Utils.bytesToBase64(seed.slice(0, 32))
        );
    };

    /**
     * Get mnemonic string for CDK from existing seed
     */
    private getCDKMnemonic = (): string | null => {
        // First check for stored cashu seed phrase
        if (this.seedPhrase && this.seedPhrase.length > 0) {
            const mnemonic = this.seedPhrase.join(' ');
            // Validate it's a proper BIP-39 mnemonic
            if (bip39scure.validateMnemonic(mnemonic, BIP39_WORD_LIST)) {
                return mnemonic;
            }
            console.warn('CDK: Stored cashu seed is not valid BIP-39');
        }

        // No valid stored cashu seed - derive from wallet seed
        // LDK Node stores mnemonic as a single string; LND as a word array
        const ldkMnemonic = this.settingsStore.ldkMnemonic;
        const lndSeedPhrase = this.settingsStore.seedPhrase;

        let cashuSeedPhrase: string;
        if (ldkMnemonic) {
            const ldkWordCount = ldkMnemonic.trim().split(/\s+/).length;
            if (ldkWordCount === 12) {
                // A 12-word LDK mnemonic already has exactly 128 bits of
                // entropy - use it directly as the cashu seed
                cashuSeedPhrase = ldkMnemonic;
            } else {
                // Larger LDK mnemonics (e.g. 24 words) derive a 12-word cashu
                // seed from bytes [48:64] of the BIP-39 seed (v2-bip39 style)
                const seedFromMnemonic =
                    bip39scure.mnemonicToSeedSync(ldkMnemonic);
                const entropy = seedFromMnemonic.slice(48, 64);
                cashuSeedPhrase = bip39scure.entropyToMnemonic(
                    entropy,
                    BIP39_WORD_LIST
                );
            }
        } else if (lndSeedPhrase && lndSeedPhrase.length > 0) {
            // LND uses a 24-word mnemonic - derive a 12-word cashu seed
            // from bytes [48:64] of the BIP-39 seed (v2-bip39 style)
            const lndMnemonic = lndSeedPhrase.join(' ');
            const seedFromMnemonic = bip39scure.mnemonicToSeedSync(lndMnemonic);
            const entropy = seedFromMnemonic.slice(48, 64);
            cashuSeedPhrase = bip39scure.entropyToMnemonic(
                entropy,
                BIP39_WORD_LIST
            );
        } else {
            console.warn('CDK: No wallet seed phrase available');
            return null;
        }

        // Store derived seed for future use
        const derivedSeedPhrase = cashuSeedPhrase.split(' ');
        Storage.setItem(
            `${this.getNodeDir()}-cashu-seed-phrase`,
            derivedSeedPhrase
        );
        this.seedPhrase = derivedSeedPhrase;
        this.seedVersion = 'v2-bip39';
        Storage.setItem(`${this.getNodeDir()}-cashu-seed-version`, 'v2-bip39');

        console.log('CDK: Derived and stored cashu seed from wallet seed');
        return cashuSeedPhrase;
    };

    /**
     * Whether this wallet has a v1 cashu seed: seed bytes, or the v1
     * version, stored without a seed phrase.
     */
    private hasLegacySeed = async (nodeDir: string): Promise<boolean> => {
        if (this.seed || this.seedVersion === 'v1') return true;
        const [storedSeedVersion, storedSeed] = await Promise.all([
            Storage.getItem(`${nodeDir}-cashu-seed-version`),
            Storage.getItem(`${nodeDir}-cashu-seed`)
        ]);
        return storedSeedVersion === 'v1' || !!storedSeed;
    };

    private storedSeedErrorMessage = (): string | undefined => {
        if (this.storedSeedBlockReason === 'legacyV1') {
            return localeString('stores.CashuStore.storedLegacySeed');
        }
        if (this.storedSeedBlockReason === 'unusable') {
            return localeString('stores.CashuStore.storedSeedUnusable');
        }
        return undefined;
    };

    private cdkNotInitializedError = () =>
        new Error(
            this.storedSeedErrorMessage() ?? 'CDK wallet not initialized'
        );

    /**
     * Loads the cashu seed from Storage when none is in memory, so that
     * initializeCDK only generates a seed after a confirmed miss. A failed
     * or malformed read throws, since the entry may be the wallet's only
     * seed.
     */
    private loadStoredSeed = async (
        session: number,
        nodeDir: string
    ): Promise<void> => {
        if (this.seedPhrase && this.seedPhrase.length > 0) return;
        const [storedSeedVersion, storedSeedPhrase] = await Promise.all([
            Storage.getItem(`${nodeDir}-cashu-seed-version`),
            Storage.getItem(`${nodeDir}-cashu-seed-phrase`)
        ]);
        if (this.walletChangedSince(session, nodeDir)) return;
        if (!storedSeedPhrase) return;
        const words = JSON.parse(storedSeedPhrase);
        if (
            !Array.isArray(words) ||
            words.length === 0 ||
            !words.every((word) => typeof word === 'string')
        ) {
            throw new Error('Invalid stored cashu seed');
        }
        runInAction(() => {
            this.seedPhrase = words;
            this.seedVersion = storedSeedVersion || undefined;
        });
    };

    /**
     * Last-resort read of the cashu seed from the synchronizable keychain
     * partition, for the case where keychainDesyncMigration failed for this
     * key (oblador/react-native-keychain#800; ZeusLN/zeus#4403). Adopts and
     * persists the recovered seed device-locally so subsequent boots read it
     * through Storage.
     */
    private recoverSeedFromSyncPartition = async (
        session: number,
        nodeDir: string
    ): Promise<string | null> => {
        if (Platform.OS !== 'ios') return null;
        try {
            const syncJson = await getRawItem(
                `${KEY_PREFIX}${nodeDir}-cashu-seed-phrase`,
                true
            );
            if (this.walletChangedSince(session, nodeDir)) return null;
            // Only a confirmed miss permits initializeCDK to generate a seed.
            // An unreadable or malformed entry may be the wallet's only seed.
            if (syncJson === null) return null;
            const words = JSON.parse(syncJson);
            if (
                !Array.isArray(words) ||
                words.length === 0 ||
                !words.every((word) => typeof word === 'string')
            ) {
                throw new Error('Invalid synchronizable-partition cashu seed');
            }
            const mnemonic = words.join(' ');
            if (!bip39scure.validateMnemonic(mnemonic, BIP39_WORD_LIST)) {
                throw new Error(
                    'Synchronizable-partition cashu seed is not valid BIP-39'
                );
            }

            // Mirror the generate path: in-memory state first, persistence
            // failures retry via the desync migration on the next launch
            runInAction(() => {
                this.seedPhrase = words;
                this.seedVersion = 'v2-bip39';
            });
            try {
                await Storage.setItem(`${nodeDir}-cashu-seed-phrase`, words);
                await Storage.setItem(
                    `${nodeDir}-cashu-seed-version`,
                    'v2-bip39'
                );
            } catch (storageErr) {
                console.warn(
                    'CDK: Failed to persist recovered mnemonic to Keychain:',
                    storageErr
                );
            }

            console.log(
                'CDK: Recovered cashu seed from synchronizable keychain partition'
            );
            return mnemonic;
        } catch (e) {
            console.warn('CDK: Synchronizable-partition seed check failed:', e);
            // Abort initialization without shadowing the original seed with
            // a replacement that a later desync/purge would trust as its copy.
            throw e;
        }
    };

    /**
     * Reads the persisted list of mints whose seed restore has not completed.
     * Storage read errors propagate so update callers do not overwrite an
     * existing list with an empty fallback on a transient keychain failure.
     */
    private readPendingRestoreMints = async (
        nodeDir: string
    ): Promise<string[]> => {
        const stored = await Storage.getItem(
            `${nodeDir}-cashu-pendingRestoreMints`
        );
        if (!stored) return [];
        try {
            const parsed = JSON.parse(stored);
            return Array.isArray(parsed) ? parsed : [];
        } catch (e) {
            console.warn('CDK: Failed to parse pending mint restores:', e);
            return [];
        }
    };

    /**
     * Mints whose seed restore has not completed yet. CDK stores a mint
     * partway through its first restore, so being listed by CDK does not
     * mean the restore finished; initializeWallets retries these in the
     * background.
     */
    private getPendingRestoreMints = async (
        nodeDir: string = this.getNodeDir()
    ): Promise<string[]> => {
        try {
            return await this.readPendingRestoreMints(nodeDir);
        } catch (e) {
            console.warn('CDK: Failed to read pending mint restores:', e);
            return [];
        }
    };

    /**
     * Updates are queued so that two of them running at once (the
     * background retry, removeMint, initializeWallets) cannot each read the
     * list before the other writes it and drop the other's entry.
     */
    private setRestorePending = (
        mintUrl: string,
        pending: boolean,
        nodeDir: string = this.getNodeDir()
    ): Promise<void> => {
        const write = this.pendingRestoreWrites.then(() =>
            this.writeRestorePending(mintUrl, pending, nodeDir)
        );
        // A failed write must not block the ones queued after it
        this.pendingRestoreWrites = write.catch(() => {});
        return write;
    };

    private writeRestorePending = async (
        mintUrl: string,
        pending: boolean,
        nodeDir: string
    ) => {
        const normalizedUrl = this.normalizeMintUrl(mintUrl);
        const current = await this.readPendingRestoreMints(nodeDir);
        if (current.includes(normalizedUrl) === pending) return;
        const updated = pending
            ? [...current, normalizedUrl]
            : current.filter((url) => url !== normalizedUrl);
        const key = `${nodeDir}-cashu-pendingRestoreMints`;
        if (updated.length === 0) {
            await Storage.removeItem(key);
        } else {
            await Storage.setItem(key, JSON.stringify(updated));
        }
    };

    /**
     * Records that the restore of the mint list from Nostr reached no relay
     * (pending) or that a relay answered (not pending). Throws if the write
     * fails or is refused.
     */
    private setNostrRestorePending = async (
        nodeDir: string,
        pending: boolean
    ) => {
        const key = `${nodeDir}-cashu-nostrMintRestorePending`;
        if (pending) {
            const written = await Storage.setItem(key, 'true');
            if (!written) {
                throw new Error(
                    'Failed to store Nostr mint restore pending state'
                );
            }
        } else {
            await Storage.removeItem(key);
        }
    };

    /**
     * Stores this.mintUrls. While the restore from Nostr is owed, the
     * pending key is stored first: a stored list without it tells the next
     * start that no restore is owed, and the next backup would replace the
     * one that was never read. Throws if either write fails or is refused,
     * leaving the list unstored when the pending key could not be written.
     */
    private storeMintUrls = async (
        nodeDir: string = this.getNodeDir(),
        mintUrls: string[] = this.mintUrls
    ) => {
        const serialized = JSON.stringify(mintUrls);
        if (this.nostrMintRestorePending) {
            await this.setNostrRestorePending(nodeDir, true);
        }
        const written = await Storage.setItem(
            `${nodeDir}-cashu-mintUrls`,
            serialized
        );
        if (!written) {
            throw new Error('Failed to store Cashu mint list');
        }
    };

    /**
     * Adds a mint to CDK and restores its funds from the seed. Failures are
     * non-fatal: the mint stays in the pending list and is retried on the
     * next start. The pending marker is persisted before adding the mint or
     * restoring it, with one retry for transient storage failures; if
     * persistence still fails, the mint is skipped so it is not left in CDK
     * without a retry path. isCurrent is checked after each step so a
     * background retry or stale initialization stops once the wallet
     * changes. Returns true once the mint has been added to CDK.
     */
    private addMintAndRestore = async (
        mintUrl: string,
        nodeDir: string,
        isCurrent: () => boolean = () => true,
        showProgress: boolean = true
    ): Promise<boolean> => {
        let pendingRecorded = false;
        for (let attempt = 0; attempt < 2; attempt++) {
            try {
                await this.setRestorePending(mintUrl, true, nodeDir);
                pendingRecorded = true;
                break;
            } catch (e) {
                console.warn(
                    `CDK: Failed to record pending restore for ${mintUrl}:`,
                    e
                );
            }
            if (!isCurrent()) return false;
        }
        if (!pendingRecorded) {
            return false;
        }
        if (!isCurrent()) return false;

        try {
            await CashuDevKit.addMint(mintUrl);
            if (!isCurrent()) return false;
            this.addedMintsCache.add(this.normalizeMintUrl(mintUrl));
            if (__DEV__) {
                console.log(
                    `CDK: Migrated mint from local storage: ${mintUrl}`
                );
            }
        } catch (e) {
            console.warn(`CDK: Failed to add mint ${mintUrl}:`, e);
            return false;
        }

        // A failed v1 restore keeps the mint pending even when the CDK
        // restore below succeeds. The one-time v1 pass in initializeWallets
        // skips mints without a local counter, which a recovered wallet
        // does not have, so this is the only v1 attempt for them.
        let v1Failed = false;
        if (this.originalSeedVersion === 'v1') {
            if (showProgress) {
                runInAction(() => {
                    this.loadingMsg = localeString(
                        'stores.CashuStore.restoringV1Funds'
                    );
                });
            }
            let v1Restored = 0;
            try {
                v1Restored = await this.restoreV1Proofs(mintUrl);
            } catch (v1Err) {
                v1Failed = true;
                console.warn(`CDK: v1 restore failed for ${mintUrl}:`, v1Err);
            }
            if (!isCurrent()) return true;
            if (v1Restored > 0) {
                await this.syncCDKBalances(false, isCurrent);
                if (__DEV__) {
                    console.log(
                        `CDK: v1 restore recovered ${v1Restored} sats from ${mintUrl}`
                    );
                }
            }
        }
        if (!isCurrent()) return true;

        try {
            // Also run CDK restore (picks up any v2-bip39 proofs, e.g. from
            // a partially migrated state)
            const restored = await CashuDevKit.restore(mintUrl);
            if (!isCurrent()) return true;
            if (restored > 0 && __DEV__) {
                console.log(`CDK: Restored ${restored} sats from ${mintUrl}`);
            }
            if (!v1Failed) {
                await this.setRestorePending(mintUrl, false, nodeDir);
            }
        } catch (e) {
            console.warn(`CDK: Restore failed for ${mintUrl}:`, e);
        }
        return true;
    };

    /**
     * Retries the restores of mints that CDK already lists but whose
     * restore did not complete, in the background so startup does not wait
     * on them. One retry runs at a time: a second initializeWallets in the
     * same session leaves the running one alone, and a retry started after
     * reset() waits for the stale one to stop first. A stale retry stops at
     * its next step and writes nothing. A mint that is removed stops being
     * retried at its next step too, so the retry does not add it back to
     * CDK.
     */
    private startPendingRestoreRetry = (
        mintUrls: string[],
        session: number = this.walletSession,
        nodeDir: string = this.getNodeDir()
    ) => {
        if (this.walletChangedSince(session, nodeDir)) {
            return;
        }
        if (
            this.pendingRestoreRetry &&
            this.pendingRestoreRetrySession === session
        ) {
            return;
        }
        const isCurrent = () => !this.walletChangedSince(session, nodeDir);
        let attempted = false;
        let steps = this.pendingRestoreRetry || Promise.resolve();
        const retryMints = new Map<string, Promise<void>>();
        for (const mintUrl of mintUrls) {
            const normalizedUrl = this.normalizeMintUrl(mintUrl);
            const isConfigured = () =>
                !this.removingMints.has(normalizedUrl) &&
                this.mintUrls.some(
                    (url) => this.normalizeMintUrl(url) === normalizedUrl
                );
            steps = steps
                .then(async () => {
                    if (!isCurrent() || !isConfigured()) return;
                    if (
                        await this.addMintAndRestore(
                            mintUrl,
                            nodeDir,
                            () => isCurrent() && isConfigured(),
                            false
                        )
                    ) {
                        attempted = true;
                    }
                })
                .catch((e) =>
                    console.warn(
                        `CDK: Background restore retry failed for ${mintUrl}:`,
                        e
                    )
                );
            retryMints.set(normalizedUrl, steps);
        }
        const retry: Promise<void> = steps
            .then(async () => {
                if (attempted && isCurrent()) {
                    await this.syncCDKBalances(false, isCurrent);
                }
            })
            .catch((e) =>
                console.warn('CDK: Background restore retry failed:', e)
            )
            .finally(() => {
                if (this.pendingRestoreRetry === retry) {
                    this.pendingRestoreRetry = undefined;
                    this.pendingRestoreRetrySession = undefined;
                    this.pendingRestoreRetryMints = new Map();
                }
            });
        this.pendingRestoreRetry = retry;
        this.pendingRestoreRetrySession = session;
        this.pendingRestoreRetryMints = retryMints;
    };

    /**
     * Waits until the background restore retry is done with this mint, if
     * it is queued or running. A mint removed while its restore runs would
     * be added back to CDK. CDK (0.18.5 and later) does not restore over
     * proofs it already stores, but it checks the store before it writes
     * each restored batch, so a proof that a send or melt on the same mint
     * stores in between would be written back as unspent. Aborts if the
     * wallet changes while waiting so the caller does not reach CDK on the
     * next wallet.
     */
    private waitForRestoreRetry = async (mintUrl: string) => {
        const wait = this.pendingRestoreRetryMints.get(
            this.normalizeMintUrl(mintUrl)
        );
        if (!wait) return;
        const session = this.walletSession;
        const nodeDir = this.getNodeDir();
        await wait;
        if (this.walletChangedSince(session, nodeDir)) {
            throw new Error('Wallet changed while waiting for mint restore');
        }
    };

    /**
     * Restore v1 legacy proofs from a mint using CDK's restoreFromSeed.
     * This passes the raw v1 seed bytes (lndSeed[32:64]) to CDK's native
     * Rust implementation, which handles all EC crypto natively. Throws when
     * the mint could not be scanned, so that addMintAndRestore keeps the
     * mint's restore pending.
     */
    private restoreV1Proofs = async (mintUrl: string): Promise<number> => {
        const lndSeedPhrase = this.settingsStore.seedPhrase;
        if (!lndSeedPhrase || lndSeedPhrase.length === 0) return 0;

        const lndMnemonic = lndSeedPhrase.join(' ');
        const legacySeed = new Uint8Array(
            bip39scure.mnemonicToSeedSync(lndMnemonic).slice(32, 64)
        );
        const seedHex = bytesToHex(legacySeed);

        await this.ensureMintAdded(mintUrl);
        const amount = await CashuDevKit.restoreFromSeed(mintUrl, seedHex);
        if (__DEV__ && amount > 0) {
            console.log(
                `CDK: v1 restore recovered ${amount} sats from ${mintUrl}`
            );
        }
        return amount;
    };

    /**
     * Sync balances from CDK to local state
     * @param includeTransactions - Whether to also reload transaction history (default: false)
     */
    @action
    public syncCDKBalances = async (
        includeTransactions: boolean = false,
        isCurrent: () => boolean = () => true
    ) => {
        if (!this.cdkInitialized) return;

        try {
            const [balances, totalBalance] = await Promise.all([
                CashuDevKit.getBalances(),
                CashuDevKit.getTotalBalance()
            ]);
            if (!isCurrent()) return;

            runInAction(() => {
                this.mintBalances = { ...balances };
                this.totalBalanceSats = totalBalance;
            });

            // Only load transactions when explicitly requested
            if (includeTransactions) {
                await this.loadTransactions();
            }
        } catch (e) {
            console.error('CDK: Failed to sync balances:', e);
        }
    };

    /**
     * Load transaction history from CDK
     * Converts to CashuInvoice (incoming) or CashuPayment (outgoing)
     */
    @action
    public loadTransactions = async () => {
        if (!this.cdkInitialized) return;

        try {
            const cdkTransactions =
                (await CashuDevKit.listTransactions()) || [];
            runInAction(() => {
                this.cdkInvoices = cdkTransactions
                    .filter((tx) => tx.direction === 'incoming')
                    .map((tx) => CashuInvoice.fromCDKTransaction(tx));
                this.cdkTransactions = cdkTransactions.filter(
                    (tx) => tx.direction === 'outgoing'
                );
            });
        } catch (e) {
            console.error('CDK: Failed to load transactions:', e);
        }
    };

    // CDK melts, settled or in flight, not in locally persisted payments.
    // Derived on each read so a payment recorded locally after the last
    // loadTransactions does not also show as its CDK copy. Sweeps and
    // self-custody claims, which pay an invoice from the own node, are left
    // out.
    @computed public get cdkPayments(): Array<CashuPayment> {
        return selectUntrackedCdkMelts(
            this.cdkTransactions,
            this.payments || [],
            nodeInfoStore?.nodeInfo?.nodeId
        ).map((tx) => CashuPayment.fromCDKTransaction(tx));
    }

    /**
     * Fetch mint info from CDK for a specific mint
     */
    @action
    public fetchMintInfo = async (mintUrl: string) => {
        try {
            if (this.mintInfos[mintUrl]) {
                return this.mintInfos[mintUrl];
            }
            const mintInfo = await Promise.race([
                CashuDevKit.fetchMintInfo(mintUrl),
                new Promise<never>((_, reject) =>
                    setTimeout(
                        () => reject(new Error(`Timeout: ${mintUrl}`)),
                        10000
                    )
                )
            ]);
            if (mintInfo) {
                runInAction(() => {
                    this.mintInfos[mintUrl] = mintInfo;
                    if (this.cashuWallets[mintUrl]) {
                        this.cashuWallets[mintUrl].errorConnecting = false;
                    }
                });
            }
            return mintInfo;
        } catch (e) {
            console.error(`CDK: Failed to fetch mint info for ${mintUrl}:`, e);
            runInAction(() => {
                if (this.cashuWallets[mintUrl]) {
                    this.cashuWallets[mintUrl].errorConnecting = true;
                }
            });
            return null;
        }
    };

    /**
     * CDK: Create mint quote (receive ecash via Lightning)
     */
    public createMintQuoteCDK = async (
        mintUrl: string,
        amount: number,
        description?: string
    ): Promise<CDKMintQuote> => {
        if (!this.cdkInitialized) {
            throw new Error('CDK not initialized');
        }

        await this.ensureMintAdded(mintUrl);
        return await CashuDevKit.createMintQuote(mintUrl, amount, description);
    };

    /**
     * CDK: Store a paid quote fetched from the mint, with the P2PK secret
     * key ZEUS Pay locks it to, and mint it. Returns the amount minted.
     */
    private reseedAndMintExternalQuote = async (
        mintUrl: string,
        quoteId: string,
        externalQuote: any
    ): Promise<number> => {
        // Derive the secret key for P2PK-locked quotes
        // This is needed because ZeusPay locks quotes to our cashu pubkey
        const secretKey = this.deriveCashuSecretKey();
        if (secretKey && __DEV__) {
            console.log(
                'CDK checkAndMintCDK: Using P2PK secret key for minting'
            );
        }

        // NUT-04 GET response may omit amount; fall back to bolt11
        let amount = externalQuote.amount || 0;
        if (!amount && externalQuote.request) {
            try {
                const decoded = Bolt11Utils.decode(externalQuote.request);
                amount = decoded.satoshis || 0;
            } catch (decodeErr) {
                console.warn('Failed to decode bolt11 for amount:', decodeErr);
            }
        }

        // First, add the external quote to CDK's database
        // with the secret key
        await CashuDevKit.addExternalMintQuote(
            mintUrl,
            quoteId,
            amount,
            externalQuote.request || '',
            externalQuote.state || 'PAID',
            externalQuote.expiry || 0,
            secretKey || undefined
        );
        if (__DEV__) {
            console.log(
                `CDK checkAndMintCDK: Added quote ${quoteId} to database`
            );
        }

        // Now mint - the quote is in the database
        await CashuDevKit.mintExternal(mintUrl, quoteId, amount);
        await this.syncCDKBalances();
        if (__DEV__) {
            console.log(
                `CDK checkAndMintCDK: External mint succeeded for ${quoteId}`
            );
        }
        return amount;
    };

    /**
     * CDK: Check mint quote status and mint proofs if paid
     *
     * lockedQuote marks a ZEUS Pay quote, locked to this wallet's P2PK key,
     * which may be re-seeded from the mint if minting the stored copy fails.
     */
    public checkAndMintCDK = async (
        mintUrl: string,
        quoteId: string,
        lockedQuote?: boolean
    ): Promise<{
        isPaid: boolean;
        // true only when this call minted the quote's proofs. An already
        // issued quote is paid but mints nothing new.
        minted?: boolean;
        amount?: number;
        quote?: CDKMintQuote;
        isLegacy?: boolean;
        externalQuote?: any;
    }> => {
        if (!this.cdkInitialized) {
            throw new Error('CDK not initialized');
        }

        await this.ensureMintAdded(mintUrl);

        if (__DEV__) {
            console.log('CDK checkAndMintCDK: Checking quote', {
                mintUrl,
                quoteId,
                quoteIdLength: quoteId?.length,
                quoteIdType: typeof quoteId
            });
        }

        try {
            const quote = await CashuDevKit.checkMintQuote(mintUrl, quoteId);
            if (__DEV__) {
                console.log('CDK checkAndMintCDK: Quote state', {
                    quoteId,
                    state: quote.state,
                    amount: quote.amount
                });
            }

            if (quote.state === 'Paid') {
                // Mint the proofs - CDK handles storage internally
                console.log(
                    'CDK checkAndMintCDK: Quote is paid, minting proofs'
                );
                try {
                    await CashuDevKit.mint(mintUrl, quoteId);
                } catch (mintError: any) {
                    // A ZEUS Pay quote stored by an earlier failed attempt
                    // can be left in a state that fails every mint. Re-seed
                    // it from the mint, as the first attempt does, and mint
                    // again; if the mint no longer reports it paid, keep
                    // the original error
                    if (!lockedQuote) throw mintError;
                    if (__DEV__) {
                        console.log(
                            `CDK checkAndMintCDK: Mint failed for locked quote ${quoteId}, re-seeding: ${mintError?.message}`
                        );
                    }
                    const externalQuote =
                        await CashuDevKit.checkExternalMintQuote(
                            mintUrl,
                            quoteId
                        );
                    if (externalQuote.state?.toUpperCase() !== 'PAID') {
                        throw mintError;
                    }
                    const amount = await this.reseedAndMintExternalQuote(
                        mintUrl,
                        quoteId,
                        externalQuote
                    );
                    return { isPaid: true, minted: true, amount, quote };
                }
                await this.syncCDKBalances();

                return {
                    isPaid: true,
                    minted: true,
                    amount: quote.amount,
                    quote
                };
            }

            // Also check for 'Issued' state (proofs already minted)
            if (quote.state === 'Issued') {
                console.log('CDK checkAndMintCDK: Quote already issued');
                await this.syncCDKBalances();
                return {
                    isPaid: true,
                    minted: false,
                    amount: quote.amount,
                    quote
                };
            }

            // Handle 'Pending' state - payment in progress, try to mint anyway
            // Some mints may allow minting while payment is pending
            if (quote.state === 'Pending') {
                console.log(
                    'CDK checkAndMintCDK: Quote is pending, attempting to mint'
                );
                try {
                    await CashuDevKit.mint(mintUrl, quoteId);
                    await this.syncCDKBalances();
                    return {
                        isPaid: true,
                        minted: true,
                        amount: quote.amount,
                        quote
                    };
                } catch (mintError: any) {
                    console.log(
                        'CDK checkAndMintCDK: Mint failed while pending:',
                        mintError?.message
                    );
                    // Return pending state info for better error message
                    return { isPaid: false, quote };
                }
            }

            console.log(
                `CDK checkAndMintCDK: Quote state is ${quote.state}, not redeemable`
            );
            return { isPaid: false, quote };
        } catch (e: any) {
            // Handle "Unknown quote" error - this is likely an external quote
            const errorMsg = e?.message || '';
            if (__DEV__) {
                console.log('CDK checkAndMintCDK: checkMintQuote error:', {
                    message: errorMsg,
                    type: e?.type,
                    fullError: JSON.stringify(e)
                });
            }

            if (errorMsg.includes('Unknown quote')) {
                if (__DEV__) {
                    console.log(
                        `CDK checkAndMintCDK: Quote ${quoteId} not in local DB, checking external...`
                    );
                }

                // Check external quote status directly from mint's HTTP API
                try {
                    const externalQuote =
                        await CashuDevKit.checkExternalMintQuote(
                            mintUrl,
                            quoteId
                        );
                    if (__DEV__) {
                        console.log(
                            'CDK checkAndMintCDK: External quote status:',
                            externalQuote
                        );
                    }

                    // NUT-04 states are uppercase: "UNPAID", "PAID", "PENDING", "ISSUED"
                    const state = externalQuote.state?.toUpperCase();

                    if (state === 'PAID') {
                        if (__DEV__) {
                            console.log(
                                `CDK checkAndMintCDK: External quote ${quoteId} is PAID, adding to database and minting...`
                            );
                        }

                        try {
                            const amount =
                                await this.reseedAndMintExternalQuote(
                                    mintUrl,
                                    quoteId,
                                    externalQuote
                                );
                            return {
                                isPaid: true,
                                minted: true,
                                amount,
                                externalQuote
                            };
                        } catch (mintError: any) {
                            if (__DEV__) {
                                console.log(
                                    `CDK checkAndMintCDK: External mint failed: ${mintError?.message}`
                                );
                            }

                            // Return info for the UI
                            return {
                                isPaid: false,
                                isLegacy: true,
                                externalQuote,
                                amount: externalQuote.amount
                            };
                        }
                    } else if (state === 'ISSUED') {
                        if (__DEV__) {
                            console.log(
                                `CDK checkAndMintCDK: External quote ${quoteId} already ISSUED`
                            );
                        }
                        // Proofs were already minted, try restore to claim them
                        try {
                            const restored = await CashuDevKit.restore(mintUrl);
                            if (__DEV__) {
                                console.log(
                                    `CDK checkAndMintCDK: Restored ${restored} sats`
                                );
                            }
                            await this.syncCDKBalances();
                            if (restored > 0) {
                                return {
                                    isPaid: true,
                                    minted: false,
                                    amount: restored,
                                    externalQuote
                                };
                            }
                        } catch (restoreError: any) {
                            if (__DEV__) {
                                console.log(
                                    `CDK checkAndMintCDK: Restore failed: ${restoreError?.message}`
                                );
                            }
                        }
                        return {
                            isPaid: true,
                            minted: false,
                            amount: externalQuote.amount,
                            externalQuote
                        };
                    } else {
                        if (__DEV__) {
                            console.log(
                                `CDK checkAndMintCDK: External quote state is ${state}, not redeemable yet`
                            );
                        }
                        return { isPaid: false, externalQuote };
                    }
                } catch (externalError: any) {
                    if (__DEV__) {
                        console.log(
                            `CDK checkAndMintCDK: External quote check failed: ${externalError?.message}`
                        );
                    }
                    // Quote truly doesn't exist
                    return { isPaid: false, isLegacy: true };
                }
            }
            throw e;
        }
    };

    /**
     * CDK: Create melt quote (pay Lightning invoice with ecash)
     */
    public createMeltQuoteCDK = async (
        mintUrl: string,
        bolt11Invoice: string,
        options?: any
    ): Promise<CDKMeltQuote> => {
        if (!this.cdkInitialized) {
            throw new Error('CDK not initialized');
        }

        await this.ensureMintAdded(mintUrl);
        return await CashuDevKit.createMeltQuote(
            mintUrl,
            bolt11Invoice,
            options
        );
    };

    /**
     * CDK: Execute melt (pay Lightning invoice)
     */
    public meltCDK = async (
        mintUrl: string,
        bolt11: string
    ): Promise<CDKMelted> => {
        if (!this.cdkInitialized) {
            throw new Error('CDK not initialized');
        }

        await this.ensureMintAdded(mintUrl);

        // Create melt quote first, then execute melt with quote ID
        const quote = await CashuDevKit.createMeltQuote(mintUrl, bolt11);
        const result = await this.trackAndMelt({
            quote: quote.id,
            mintUrl,
            source: 'claim',
            amount: quote.amount,
            feeReserve: quote.fee_reserve,
            request: bolt11,
            expiry: quote.expiry,
            createdAt: Date.now()
        });
        await this.syncCDKBalances();

        // A resolved melt is not a paid one. Callers treat a returned result
        // as a completed payment, so refuse to hand one back for an invoice
        // the mint has not settled. It stays tracked unless the mint settled
        // it without paying, so a late settlement is still reconciled.
        if (!isMeltPaid(result.state)) {
            if (isMeltSettledUnpaid(result.state)) {
                await this.untrackPendingMelt(quote.id);
            }
            throw new Error(
                localeString('stores.CashuStore.errorPayingInvoice')
            );
        }

        await this.untrackPendingMelt(quote.id);

        return result;
    };

    /**
     * Whether an invoice created on our own node was paid. A melt result
     * alone only says the mint reported it paid; the preimage proves it,
     * since only our node knows it until the invoice is settled.
     */
    private isOwnInvoicePaid = async (
        paymentRequest: string,
        preimage?: string
    ): Promise<boolean> => {
        const paymentHash = Bolt11Utils.decode(paymentRequest).payment_hash;
        if (!paymentHash) return false;

        if (
            preimage &&
            /^[0-9a-fA-F]{64}$/.test(preimage) &&
            bytesToHex(sha256(hexToBytes(preimage))) ===
                paymentHash.toLowerCase()
        ) {
            return true;
        }

        // NUT-05 lets mints omit the preimage, so ask the node itself
        return await this.invoicesStore.isInvoicePaid(paymentHash);
    };

    /**
     * Upper bound on the NUT-02 input fees CDK pays to melt
     * `inputsNeeded` sats (quote amount + fee reserve) from a mint. CDK
     * either spends an exact proof set or first swaps unspent proofs
     * into exact denominations and then melts those, so the bound is the
     * fee on every unspent proof plus the fee on one proof per bit of
     * `inputsNeeded`. The swap and the melt are separate mint requests
     * and CDK rounds each one's fee up to a whole sat, so round them
     * separately too. Only sat keysets count: the bridges return every
     * keyset at the mint, including other units.
     */
    public estimateMeltInputFee = async (
        mintUrl: string,
        inputsNeeded: number
    ): Promise<number> => {
        const keysets = await CashuDevKit.getMintKeysets(mintUrl);
        const feePpkById: Record<string, number> = {};
        let maxActivePpk = 0;
        for (const keyset of keysets) {
            if (keyset.unit !== 'sat') continue;
            const ppk = Number(keyset.input_fee_ppk) || 0;
            feePpkById[keyset.id] = ppk;
            if (keyset.active && ppk > maxActivePpk) maxActivePpk = ppk;
        }
        if (Object.values(feePpkById).every((ppk) => ppk === 0)) return 0;

        const proofs = await CashuDevKit.getUnspentProofs(mintUrl);
        const swapPpk = proofs.reduce(
            (sum, proof) => sum + (feePpkById[proof.keyset_id] ?? maxActivePpk),
            0
        );
        const meltProofCount = Math.max(
            1,
            Math.ceil(inputsNeeded).toString(2).length
        );
        return (
            Math.ceil(swapPpk / 1000) +
            Math.ceil((maxActivePpk * meltProofCount) / 1000)
        );
    };

    public getMintName = (mintUrl: string): string => {
        const normalizedMintUrl = this.normalizeMintUrl(mintUrl);
        return (
            this.mintInfos[normalizedMintUrl]?.name ||
            this.mintInfos[mintUrl]?.name ||
            normalizedMintUrl
        );
    };

    private mintSupportsMpp = (mintUrl: string): boolean => {
        const url = this.normalizeMintUrl(mintUrl);
        const mintInfo = this.mintInfos[url] || this.mintInfos[mintUrl];

        const nut15 = mintInfo?.nuts?.['15'] || mintInfo?.nuts?.[15];
        // NUT-15 in mint info is an array of supported methods directly,
        // not an object with a `methods` key
        const methods = Array.isArray(nut15) ? nut15 : nut15?.methods || [];

        return methods.some((m: any) => {
            return (
                m.method?.toLowerCase() === 'bolt11' &&
                m.unit?.toLowerCase() === 'sat'
            );
        });
    };

    // The balance a multi-mint payment and the donation after it can be
    // drawn from: the mints in the payment's plan, and every other funded
    // selected mint that supports MPP. With two or more funded mints the
    // planner splits only across MPP mints, but its regular melt fallback
    // can put a mint without MPP into the plan.
    private multiMintSpendableBalance = (plannedMintUrls: string[]): number => {
        const planned = new Set(
            plannedMintUrls.map((mintUrl) => this.normalizeMintUrl(mintUrl))
        );
        const uniqueSelectedMints = Array.from(
            new Set(
                this.multiMintSelectedUrls.map((mintUrl) =>
                    this.normalizeMintUrl(mintUrl)
                )
            )
        );

        return uniqueSelectedMints
            .filter(
                (mintUrl) =>
                    planned.has(mintUrl) || this.mintSupportsMpp(mintUrl)
            )
            .reduce(
                (sum, mintUrl) => sum + Number(this.mintBalances[mintUrl] || 0),
                0
            );
    };

    // Builds the user-facing "not enough funds" message, augmenting it
    // with context when the planner classified a skip the user can act on
    // (e.g. the destination mint refused MPP for its own invoice).
    private notEnoughFundsMessage = (plannerSkips: PlannerSkip[]): string => {
        const selfSend = plannerSkips.find((s) => s.reason === 'selfSend');
        if (selfSend) {
            return localeString('stores.CashuStore.notEnoughFundsSelfSend', {
                mintName: this.getMintName(selfSend.mintUrl)
            });
        }
        return localeString('stores.CashuStore.notEnoughFunds');
    };

    private normalizeMultimintPaymentAmount = (
        amount: unknown,
        min: number = 1
    ): number | undefined => {
        const value = Number(
            typeof amount === 'string' ? amount.trim() : amount
        );
        return Number.isInteger(value) && value >= min ? value : undefined;
    };

    private getTotalAllocatedFromMeltQuotes = (
        quotes: { mintUrl: string; meltQuote: CDKMeltQuote }[]
    ): number => {
        return quotes.reduce(
            (sum, { meltQuote }) => sum + (Number(meltQuote.amount) || 0),
            0
        );
    };

    private classifyMppRejection = (body: string): MultimintSkipReason => {
        const lower = (body || '').toLowerCase();
        // Mints refuse MPP for invoices they themselves issued. Nutshell
        // returns "internal mpp not allowed"; cdk-mintd returns
        // "Multi-Part Internal Melt Quotes are not supported"; other
        // implementations may phrase it as a self-payment.
        if (
            lower.includes('internal mpp not allowed') ||
            lower.includes('internal melt quote') ||
            lower.includes('self payment') ||
            lower.includes('self-payment')
        ) {
            return 'selfSend';
        }
        return 'mppRejected';
    };

    private queryMeltQuoteMpp = async (
        normalizedMintUrl: string,
        invoice: string,
        amountSats: number
    ): Promise<
        | { ok: true; quote: any }
        | {
              ok: false;
              reason: MultimintSkipReason;
              status?: number;
              body?: string;
          }
    > => {
        try {
            const response = await fetch(
                `${normalizedMintUrl}/v1/melt/quote/bolt11`,
                {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({
                        request: invoice,
                        unit: 'sat',
                        options: {
                            mpp: { amount: amountSats * 1000 }
                        }
                    })
                }
            );
            if (!response.ok) {
                let bodyText = '';
                try {
                    bodyText = await response.text();
                } catch {}
                return {
                    ok: false,
                    reason: this.classifyMppRejection(bodyText),
                    status: response.status,
                    body: bodyText
                };
            }
            const json = await response.json();
            return { ok: true, quote: json };
        } catch {
            return { ok: false, reason: 'networkError' };
        }
    };

    // Fallback for the multi-mint planner when MPP can't be used (only one
    // selected mint has funds, or the destination mint refuses MPP for its
    // own invoice). Creates a regular non-MPP melt quote and flags it so the
    // executor uses CashuDevKit.melt instead of meltPartial.
    private prepareSingleMintRegularQuote = async (
        mintUrl: string,
        balance: number,
        invoice: string,
        amountToPay: number
    ): Promise<
        {
            mintUrl: string;
            meltQuote: CDKMeltQuote;
            useRegularMelt?: boolean;
        }[]
    > => {
        try {
            const quote = await this.createMeltQuoteCDK(mintUrl, invoice);
            const fee = Number(quote.fee_reserve) || 0;
            const quoteAmount = Number(quote.amount) || amountToPay;
            if (quoteAmount + fee > balance) {
                return [];
            }
            return [
                {
                    mintUrl,
                    meltQuote: {
                        ...quote,
                        amount: quoteAmount,
                        fee_reserve: fee
                    },
                    useRegularMelt: true
                }
            ];
        } catch {
            return [];
        }
    };

    private prepareMultiMintMeltQuotesCDK = async ({
        invoice,
        amountToPay,
        mintUrls,
        plannerSkips
    }: {
        invoice: string;
        amountToPay: number;
        mintUrls?: string[];
        // filled with the mints this pass leaves out, and why
        plannerSkips?: PlannerSkip[];
    }): Promise<
        {
            mintUrl: string;
            meltQuote: CDKMeltQuote;
            useRegularMelt?: boolean;
        }[]
    > => {
        const selectedMints =
            mintUrls && mintUrls.length > 0
                ? mintUrls
                : this.multiMintSelectedUrls.length > 0
                ? this.multiMintSelectedUrls
                : this.selectedMintUrl
                ? [this.selectedMintUrl]
                : [];
        const uniqueSelectedMints = Array.from(
            new Set(selectedMints.map((mint) => this.normalizeMintUrl(mint)))
        );

        const supportedMints = uniqueSelectedMints.filter((mintUrl) =>
            this.mintSupportsMpp(mintUrl)
        );

        const balances = await CashuDevKit.getBalances();
        const normalizedBalances = Object.entries(balances).reduce(
            (acc, [mintUrl, balance]) => {
                acc[this.normalizeMintUrl(mintUrl)] = balance;
                return acc;
            },
            {} as Record<string, number>
        );

        if (amountToPay <= 0) {
            return [];
        }

        // All selected mints with positive balance (regardless of MPP
        // support). This is what determines whether MPP is even possible.
        const fundedSelectedMints = uniqueSelectedMints
            .map((mintUrl) => ({
                mintUrl,
                balance: normalizedBalances[mintUrl] || 0
            }))
            .filter(({ balance }) => balance > 0)
            .sort((a, b) => b.balance - a.balance);

        // Only one selected mint has funds — MPP isn't possible (and would
        // be rejected by the mint when paying its own invoice with
        // "internal mpp not allowed"). Use a regular melt quote.
        if (fundedSelectedMints.length === 1) {
            const only = fundedSelectedMints[0];
            return await this.prepareSingleMintRegularQuote(
                only.mintUrl,
                only.balance,
                invoice,
                amountToPay
            );
        }

        if (fundedSelectedMints.length === 0) {
            return [];
        }

        // Probe each mint at min(balance, amountToPay) so the
        // proportional split below works against usable capacity
        // (balance net of fee), not raw balance. This avoids biasing
        // the denominator with mints that will be skipped later.
        type Candidate = {
            mintUrl: string;
            normalizedMintUrl: string;
            balance: number;
            probeAmount: number;
            probeQuote: any;
            probeFee: number;
            usable: number;
        };

        type Allocation = {
            mintUrl: string;
            normalizedMintUrl: string;
            balance: number;
            amount: number;
            fee: number;
            quote: any;
        };

        const skipped: { mintUrl: string; reason: MultimintSkipReason }[] = [];
        const candidates: Candidate[] = [];
        const probed = new Set<string>();

        const probeMint = async (
            mintUrl: string,
            amount: number
        ): Promise<Candidate | undefined> => {
            probed.add(mintUrl);
            const balance = normalizedBalances[mintUrl] || 0;
            if (balance <= 0) {
                skipped.push({ mintUrl, reason: 'noBalance' });
                return;
            }
            const normalizedMintUrl = this.normalizeMintUrl(mintUrl);
            try {
                await this.ensureMintAdded(mintUrl);
            } catch {
                skipped.push({ mintUrl, reason: 'addFailed' });
                return;
            }
            const probeAmount = Math.min(balance, amount);
            const probeResult = await this.queryMeltQuoteMpp(
                normalizedMintUrl,
                invoice,
                probeAmount
            );
            if (!probeResult.ok) {
                skipped.push({ mintUrl, reason: probeResult.reason });
                return;
            }
            const probeQuote = probeResult.quote;
            const probeFee = Number(probeQuote.fee_reserve) || 0;
            const usable = Math.max(0, balance - probeFee);
            if (usable <= 0) {
                skipped.push({ mintUrl, reason: 'feeOverBalance' });
                return;
            }
            return {
                mintUrl,
                normalizedMintUrl,
                balance,
                probeAmount,
                probeQuote,
                probeFee,
                usable
            };
        };

        // Quote targetAmount on the candidate, shrinking it when the
        // re-quoted fee would overdraw the mint. Failures are recorded as
        // skips unless recordSkips is false (a top-up that fails keeps the
        // mint's earlier allocation).
        const allocate = async (
            c: Candidate,
            targetAmount: number,
            recordSkips = true
        ): Promise<Allocation | undefined> => {
            const skip = (reason: MultimintSkipReason) => {
                if (recordSkips) skipped.push({ mintUrl: c.mintUrl, reason });
            };

            // Reuse the probe quote when the target matches; otherwise
            // re-query for the actual amount (fees may scale with amount).
            let quote = c.probeQuote;
            let fee = c.probeFee;
            if (targetAmount !== c.probeAmount) {
                const reResult = await this.queryMeltQuoteMpp(
                    c.normalizedMintUrl,
                    invoice,
                    targetAmount
                );
                if (!reResult.ok) {
                    skip('requoteFailed');
                    return;
                }
                quote = reResult.quote;
                fee = Number(reResult.quote.fee_reserve) || 0;
            }

            let amount = targetAmount;
            // Re-quoted fee may have pushed us over balance — shrink.
            if (amount + fee > c.balance) {
                const reduced = Math.min(targetAmount, c.balance - fee);
                if (reduced <= 0) {
                    skip('feeOverBalance');
                    return;
                }
                const reResult = await this.queryMeltQuoteMpp(
                    c.normalizedMintUrl,
                    invoice,
                    reduced
                );
                if (!reResult.ok) {
                    skip('requoteFailed');
                    return;
                }
                const reFee = Number(reResult.quote.fee_reserve) || 0;
                if (reduced + reFee > c.balance) {
                    skip('feeOverBalance');
                    return;
                }
                quote = reResult.quote;
                fee = reFee;
                amount = reduced;
            }

            return {
                mintUrl: c.mintUrl,
                normalizedMintUrl: c.normalizedMintUrl,
                balance: c.balance,
                amount,
                fee,
                quote
            };
        };

        // Probe in descending balance order and stop once probed usable
        // capacity covers the payment. A melt quote request contains the
        // full invoice (payee, amount, payment hash), so every probe
        // discloses the payment's destination to that mint. Don't send
        // it to mints that can't end up participating. If coverage is
        // never reached, every mint still gets probed, so skip
        // diagnostics on failure are unchanged.
        const probeOrder = [...supportedMints].sort(
            (a, b) =>
                (normalizedBalances[b] || 0) - (normalizedBalances[a] || 0)
        );
        let probedUsable = 0;

        for (const mintUrl of probeOrder) {
            if (probedUsable >= amountToPay) break;
            const candidate = await probeMint(mintUrl, amountToPay);
            if (!candidate) continue;
            probedUsable += candidate.usable;
            candidates.push(candidate);
        }

        // Sort by largest usable capacity first: high-capacity mints
        // carry the bulk and we can short-circuit when one can cover
        // the whole payment.
        candidates.sort((a, b) => b.usable - a.usable);

        const totalUsable = candidates.reduce((sum, c) => sum + c.usable, 0);

        const allocations: { candidate: Candidate; allocation: Allocation }[] =
            [];
        let remainingAmount = amountToPay;

        // Greedy proportional allocation against usable capacity. With
        // mints sorted by usable capacity desc, a single mint can short-
        // circuit when it covers the whole amount; otherwise each mint
        // takes its proportional share, capped by its own usable balance.
        for (const c of candidates) {
            if (remainingAmount <= 0) break;

            const canCover = c.usable >= remainingAmount;
            const share = canCover
                ? remainingAmount
                : Math.ceil(amountToPay * (c.usable / totalUsable));
            const targetAmount = Math.min(remainingAmount, share, c.usable);
            if (targetAmount <= 0) continue;

            const allocation = await allocate(c, targetAmount);
            if (!allocation) continue;
            allocations.push({ candidate: c, allocation });
            remainingAmount = Math.max(0, remainingAmount - allocation.amount);
        }

        // A mint dropped out above (failed re-quote, or its fee grew past
        // its balance), so the proportional shares no longer add up. Let
        // the mints already in the plan take more, up to their usable
        // balance, before showing the invoice to any new mint.
        for (const entry of allocations) {
            if (remainingAmount <= 0) break;
            const spare = entry.candidate.usable - entry.allocation.amount;
            if (spare <= 0) continue;
            const before = entry.allocation.amount;
            const topUp = await allocate(
                entry.candidate,
                before + Math.min(remainingAmount, spare),
                false
            );
            if (!topUp || topUp.amount <= before) continue;
            entry.allocation = topUp;
            remainingAmount = Math.max(
                0,
                remainingAmount - (topUp.amount - before)
            );
        }

        // Still short: probe the mints the coverage check above stopped
        // before, for the remaining amount only.
        for (const mintUrl of probeOrder) {
            if (remainingAmount <= 0) break;
            if (probed.has(mintUrl)) continue;
            const candidate = await probeMint(mintUrl, remainingAmount);
            if (!candidate) continue;
            const allocation = await allocate(
                candidate,
                Math.min(remainingAmount, candidate.usable)
            );
            if (!allocation) continue;
            allocations.push({ candidate, allocation });
            remainingAmount = Math.max(0, remainingAmount - allocation.amount);
        }

        // Surface skip reasons so the error-message layer can name the
        // mint that couldn't participate (e.g. invoice destination).
        plannerSkips?.push(...skipped);

        const totalAllocated = allocations.reduce(
            (s, { allocation }) => s + allocation.amount,
            0
        );

        // MPP couldn't cover the amount: no selected mint could be probed
        // (none advertises NUT-15, or the only one that does is the
        // invoice's own mint), or the destination mint rejects MPP for its
        // own invoice ("internal mpp not allowed"). Fall back to a regular
        // melt on the highest-balance funded mint that can cover the whole
        // amount on its own. If its quote fails or its fee exceeds its
        // balance, try the next one. A mint is sent the invoice only after
        // every mint before it has failed.
        if (totalAllocated < amountToPay) {
            const fallbackMints = fundedSelectedMints.filter(
                ({ balance }) => balance >= amountToPay
            );
            for (const fallbackMint of fallbackMints) {
                const fallback = await this.prepareSingleMintRegularQuote(
                    fallbackMint.mintUrl,
                    fallbackMint.balance,
                    invoice,
                    amountToPay
                );
                if (fallback.length > 0) {
                    return fallback;
                }
            }
        }

        return allocations.map(({ allocation: a }) => ({
            mintUrl: a.mintUrl,
            meltQuote: {
                ...a.quote,
                amount: a.amount,
                fee_reserve: a.fee
            }
        }));
    };

    // meltQuotes: the quotes of the plan about to be paid, if any
    @action
    public getMultimintInfo = (
        meltQuotes: { mintUrl: string }[] = []
    ): MintProgressInfo[] => {
        const mintUrls =
            meltQuotes.length > 0
                ? meltQuotes.map(({ mintUrl }) => mintUrl)
                : this.multiMintSelectedUrls.length > 0
                ? this.multiMintSelectedUrls
                : this.selectedMintUrl
                ? [this.selectedMintUrl]
                : [];

        const uniqueMintUrls = Array.from(
            new Set(mintUrls.map((mintUrl) => this.normalizeMintUrl(mintUrl)))
        );

        const selectedMintSet = new Set(
            (this.multiMintSelectedUrls || []).map((mintUrl) =>
                this.normalizeMintUrl(mintUrl)
            )
        );

        return uniqueMintUrls.map((mintUrl) => ({
            mintUrl,
            mintName: this.getMintName(mintUrl),
            balance: Number(
                this.mintBalances[mintUrl] ||
                    this.mintBalances[this.normalizeMintUrl(mintUrl)] ||
                    0
            ),
            selected: selectedMintSet.has(mintUrl),
            status: MintPaymentStatus.IDLE,
            allocatedAmount: 0
        }));
    };

    /**
     * Enrich tokens with value if missing (migration for old tokens)
     */
    private enrichTokensWithProofs = async () => {
        const lndDir = this.getNodeDir();
        let updated = false;

        // Enrich sent tokens
        if (this.sentTokens) {
            for (const token of this.sentTokens) {
                if (!token.value && token.encodedToken) {
                    try {
                        const decoded = await CashuDevKit.decodeToken(
                            token.encodedToken
                        );
                        if (decoded.value) {
                            token.value = decoded.value;
                            updated = true;
                        }
                    } catch (e) {
                        console.warn(
                            'Failed to decode token for enrichment:',
                            e
                        );
                    }
                }
            }
            if (updated) {
                await Storage.setItem(
                    `${lndDir}-cashu-sent-tokens`,
                    this.sentTokens
                );
            }
        }

        // Enrich received tokens
        updated = false;
        if (this.receivedTokens) {
            for (const token of this.receivedTokens) {
                if (!token.value && token.encodedToken) {
                    try {
                        const decoded = await CashuDevKit.decodeToken(
                            token.encodedToken
                        );
                        if (decoded.value) {
                            token.value = decoded.value;
                            updated = true;
                        }
                    } catch (e) {
                        console.warn(
                            'Failed to decode token for enrichment:',
                            e
                        );
                    }
                }
            }
            if (updated) {
                await Storage.setItem(
                    `${lndDir}-cashu-received-tokens`,
                    this.receivedTokens
                );
            }
        }
    };

    /**
     * Select proofs to cover a requested amount using a greedy algorithm.
     * Sorts proofs by amount descending and accumulates until sum >= amount.
     */
    private selectProofsForAmount = (
        proofs: CDKProofWithY[],
        amount: number
    ): { selected: CDKProofWithY[]; total: number; overpay: number } => {
        const sorted = [...proofs].sort((a, b) => b.amount - a.amount);
        const selected: CDKProofWithY[] = [];
        let total = 0;
        for (const proof of sorted) {
            if (total >= amount) break;
            selected.push(proof);
            total += proof.amount;
        }
        if (total < amount) {
            throw new Error(
                `Insufficient proofs: need ${amount} but only have ${total}`
            );
        }
        return { selected, total, overpay: total - amount };
    };

    /**
     * Build a cashu v3 token string from proofs.
     * Format: cashuA + base64url(JSON)
     */
    private buildCashuToken = (
        mintUrl: string,
        proofs: CDKProofWithY[],
        memo?: string
    ): string => {
        const tokenData: any = {
            token: [
                {
                    mint: mintUrl,
                    proofs: proofs.map((p) => ({
                        amount: p.amount,
                        secret: p.secret,
                        C: p.c,
                        id: p.keyset_id
                    }))
                }
            ],
            unit: 'sat'
        };
        if (memo) {
            tokenData.memo = memo;
        }
        const jsonStr = JSON.stringify(tokenData);
        const b64 = Base64Utils.utf8ToBase64(jsonStr);
        const b64url = Base64Utils.base64ToBase64Url(b64);
        return 'cashuA' + b64url;
    };

    /**
     * CDK: Send ecash token
     */
    public sendTokenCDK = async (
        mintUrl: string,
        amount: number,
        memo?: string,
        p2pkPubkey?: string,
        locktime?: number,
        sendKind?: CDKSendKind,
        tolerance?: number
    ): Promise<CDKToken> => {
        if (!this.cdkInitialized) {
            throw new Error('CDK not initialized');
        }
        await this.waitForRestoreRetry(mintUrl);

        let conditions: CDKSpendingConditions | undefined;
        if (p2pkPubkey && p2pkPubkey.trim().length > 0) {
            const conditionData: CDKP2PKCondition = {
                pubkey: p2pkPubkey.trim()
            };
            // Only forward a locktime that is actually set: a `["locktime", "0"]`
            // tag marks the lock as already expired and is rejected by mints.
            if (locktime !== undefined && locktime !== null && locktime > 0) {
                conditionData.locktime = locktime;
            }
            conditions = {
                kind: 'P2PK',
                data: conditionData
            };
        }

        // Offline path: bypass CDK's send flow (which requires network)
        // and construct the token directly from DB proofs.
        // P2PK locking requires the mint to generate new proofs with
        // appropriate secrets, so it cannot work offline.
        if (this.isOffline) {
            if (p2pkPubkey) {
                throw new Error(
                    localeString('cashu.offlineSend.p2pkNotSupported')
                );
            }
            if (__DEV__) {
                console.log(
                    'sendTokenCDK: offline path via direct proof access',
                    {
                        mintUrl,
                        amount
                    }
                );
            }
            const allProofs = await CashuDevKit.getUnspentProofs(mintUrl);
            const { selected, total } = this.selectProofsForAmount(
                allProofs,
                amount
            );
            const encoded = this.buildCashuToken(mintUrl, selected, memo);
            await CashuDevKit.removeProofs(selected.map((p) => p.y));
            await this.syncCDKBalances();

            return {
                encoded,
                value: total,
                mint_url: mintUrl,
                memo: memo || '',
                unit: 'sat',
                proofs: selected.map((p) => ({
                    amount: p.amount,
                    secret: p.secret,
                    c: p.c,
                    keyset_id: p.keyset_id
                }))
            };
        }

        // Online path: use CDK's normal send flow
        const effectiveSendKind: CDKSendKind = sendKind || 'OnlineExact';

        if (__DEV__) {
            console.log('sendTokenCDK: calling CashuDevKit.send', {
                mintUrl,
                amount,
                effectiveSendKind
            });
        }
        const token = await CashuDevKit.send(
            mintUrl,
            amount,
            memo,
            conditions,
            effectiveSendKind,
            tolerance
        );
        if (__DEV__) {
            console.log('sendTokenCDK: send succeeded', {
                encoded: token.encoded?.substring(0, 30)
            });
        }
        await this.syncCDKBalances();

        return token;
    };

    /**
     * CDK: Receive ecash token.
     *
     * Always offers CDK our P2PK key. A token from a mint that is not in
     * the wallet is decoded without proofs, so a caller can't tell whether
     * it is locked. CDK only uses the key for proofs locked to it.
     */
    public receiveTokenCDK = async (
        encodedToken: string,
        { mintUrl }: { mintUrl?: string } = {}
    ): Promise<number> => {
        if (!this.cdkInitialized) {
            throw new Error('CDK not initialized');
        }

        const signingKey = this.deriveCashuSecretKey();

        // Tracked from here, not only around CashuDevKit.receive, so a
        // switch during ensureMintAdded still waits for this receive and it
        // reaches the wallet it was started on
        const receive = (async () => {
            // Ensure the token's mint is added so CDK knows its keysets
            if (mintUrl) {
                await this.ensureMintAdded(mintUrl);
            }

            const options: { p2pk_signing_keys: string[] } = {
                p2pk_signing_keys: signingKey ? [signingKey] : []
            };

            const amount = await CashuDevKit.receive(encodedToken, options);
            await this.syncCDKBalances();

            return amount;
        })();
        this.receivesInFlight.add(receive);
        const settle = () => this.receivesInFlight.delete(receive);
        receive.then(settle, settle);

        return await receive;
    };

    /**
     * Wait, at most RECEIVE_DRAIN_TIMEOUT_MS, until no receiveTokenCDK or
     * restoreCutOffClaim call is running
     */
    private waitForReceivesInFlight = async () => {
        const deadline = Date.now() + RECEIVE_DRAIN_TIMEOUT_MS;
        while (this.receivesInFlight.size > 0) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) {
                console.warn(
                    `CDK: ${this.receivesInFlight.size} receive/restore(s) still in flight, opening the wallet anyway`
                );
                // They run on the handles initializeWallet now replaces, so
                // waiting for them again at a later init protects nothing.
                // A receive whose mint never answers never settles, and
                // would otherwise add the full wait to every later switch
                this.receivesInFlight.clear();
                return;
            }
            let capTimeoutId: ReturnType<typeof setTimeout> | undefined;
            const cap = new Promise<void>((resolve) => {
                capTimeoutId = setTimeout(resolve, remaining);
            });
            await Promise.race([
                Promise.allSettled(Array.from(this.receivesInFlight)),
                cap
            ]);
            clearTimeout(capTimeoutId);
        }
    };

    /**
     * CDK: Restore proofs from seed
     */
    public restoreCDK = async (mintUrl: string): Promise<number> => {
        if (!this.cdkInitialized) {
            throw new Error('CDK not initialized');
        }

        const normalizedUrl = this.normalizeMintUrl(mintUrl);
        await this.ensureMintAdded(normalizedUrl);

        const amount = await CashuDevKit.restore(normalizedUrl);
        await this.syncCDKBalances();

        return amount;
    };

    /**
     * CDK: Decode token without receiving
     */
    public decodeTokenCDK = async (encodedToken: string): Promise<CDKToken> => {
        return await CashuDevKit.decodeToken(encodedToken);
    };

    // =========================================================================
    // End CDK Integration Methods
    // =========================================================================

    public startConnectivityMonitoring = () => {
        connectivityStore.start();
        if (this.reconnectCallbackRegistered) return;
        this.reconnectCallbackRegistered = true;
        connectivityStore.onReconnect(() => {
            // delay briefly to let the network stabilize
            if (!this.isSweeping) {
                setTimeout(() => {
                    this.sweepOfflinePendingTokens();
                    this.checkPendingItems();
                }, 3000);
            }
        });
    };

    public stopConnectivityMonitoring = () => {
        connectivityStore.stop();
    };

    @action
    public reset = () => {
        // Native CDK keeps the previous wallet's handles until the next
        // wallet's initializeCDK succeeds, so gated methods must not run
        // against it in between, or at all if that init fails
        this.cdkInitialized = false;
        this.walletSession++;
        this.initializeRunId++;
        this.initializing = false;
        this.loading = false;
        this.loadingMsg = undefined;
        this.cashuWallets = {};
        this.totalBalanceSats = 0;
        this.mintBalances = {};
        this.cdkInvoices = [];
        this.mintUrls = [];
        this.selectedMintUrl = '';
        this.selectedMintUrls = [];
        this.multiMintSelectedUrls = [];
        this.invoices = undefined;
        this.payments = undefined;
        this.cdkTransactions = [];
        this.receivedTokens = undefined;
        this.sentTokens = undefined;
        this.pendingMelts = [];
        this.sagaRecoveryDone.clear();
        this.sagaRecoveryAttempts.clear();
        this.sagaRecoveryLastAttempt.clear();
        this.onDemandMintUrls = [];
        this.seedVersion = undefined;
        this.seedPhrase = undefined;
        this.seed = undefined;
        this.clearInvoice();
        this.clearPaymentResult();
        this.shownThresholdModals = [];
        this.addedMintsCache.clear();
        this.mintInfos = {};
        this.mintInfoCache.clear();
        this.originalSeedVersion = undefined;
        this.storedSeedBlockReason = undefined;
        this.nostrMintBackupTimestamp = undefined;
        this.offlinePendingTokens = [];
        this.offlinePendingBalance = 0;
        this.offlineSpentTokens = [];
        this.showOfflineSpentAlert = false;
        this.isSweeping = false;
        // A pass still waiting on the previous wallet's mint would otherwise
        // be joined by this wallet's first sweep, which then skips its melts
        this.reconcileRun = undefined;
        this.walletNodeDir = undefined;
        this.nostrMintRestorePending = false;
        this.stopConnectivityMonitoring();
        // Mint discovery reads public Nostr events, not wallet data, and each
        // discovery call releases the NDK instance when it ends. Disconnecting
        // it here would only cut off a discovery that is still running, which
        // then times out and writes a partial result or an error into the
        // next wallet's state.
    };

    @action
    public clearToken = () => {
        this.errorAddingMint = false;
        this.mintingTokenError = false;
        this.error_msg = undefined;
    };

    @action
    public clearInvoice = () => {
        // a pending createInvoice no longer updates the state, so it cannot
        // end the loading state either
        this.createInvoiceRequestId++;
        this.creatingInvoice = false;
        this.invoice = undefined;
        this.watchedInvoicePaid = false;
        this.watchedInvoicePaidAmt = undefined;
        this.quoteId = undefined;
        this.lastInvoiceMintUrl = undefined;
        this.error = false;
    };

    @action
    private clearPaymentResult = () => {
        this.paymentPreimage = undefined;
        this.noteKey = undefined;
        this.error = false;
        this.paymentError = false;
        this.paymentErrorMsg = undefined;
        this.inFlightPayment = undefined;
        this.paymentStartTime = undefined;
        this.paymentDuration = undefined;
        this.paymentFee = undefined;
    };

    // Returns a unique directory key for Cashu storage namespacing.
    // LDK nodes don't set lndDir, so keying on lndDir alone would put every
    // LDK wallet under 'lnd' and mix their Cashu data. Use ldkNodeDir instead.
    getNodeDir = () => {
        const { implementation, ldkNodeDir, lndDir } = this.settingsStore;
        if (implementation === 'ldk-node') {
            return ldkNodeDir || 'ldk';
        }
        return lndDir || 'lnd';
    };

    get selectedMintPubkey() {
        return this.cashuWallets[this.selectedMintUrl]?.pubkey;
    }

    public isProperlyConfigured(): boolean {
        return (
            this.mintUrls.length > 0 &&
            !!this.selectedMintUrl &&
            this.selectedMintUrl.trim() !== '' &&
            !!this.cashuWallets[this.selectedMintUrl]
        );
    }

    calculateTotalBalance = async () => {
        if (this.cdkInitialized) {
            try {
                this.totalBalanceSats = await CashuDevKit.getTotalBalance();
            } catch (e) {
                console.error('CDK: Failed to calculate total balance:', e);
            }
        }
        return this.totalBalanceSats;
    };

    /**
     * Returns the shared NDK instance, creating and connecting it on first
     * use. Concurrent callers wait on the same connect. A failed connect, or
     * one that ends with no relay connected, is dropped so the next call
     * starts over.
     *
     * With countUser, the call is counted against the instance it gets, in
     * the same synchronous step that picks the instance, and released again
     * if the connect fails (see acquireNdk()).
     */
    private getNdk = async (countUser = false): Promise<NDK> => {
        if (!this.ndk || !this.ndkConnect) {
            const ndk = new NDK({
                // NDK 3.0.3 uses these URLs as given for a filter without
                // authors, but compares them with its normalized relay URLs
                // to decide whether enough relays sent EOSE. Unless they
                // match, such a subscription only emits 'eose' once every
                // relay answered.
                explicitRelayUrls: DEFAULT_NOSTR_RELAYS.map(normalizeRelayUrl),
                enableOutboxModel: false
            });
            this.ndk = ndk;
            this.ndkConnect = ndk
                .connect(NDK_CONNECT_TIMEOUT_MS)
                .then(() => this.waitForFirstRelay(ndk))
                .catch((e: any) => {
                    this.disconnectNdk(ndk);
                    throw e;
                });
        }
        const ndk = this.ndk;
        const connecting = this.ndkConnect;
        if (!countUser) {
            await connecting;
            return ndk;
        }
        this.ndkUsers.set(ndk, (this.ndkUsers.get(ndk) ?? 0) + 1);
        try {
            await connecting;
            return ndk;
        } catch (e) {
            this.releaseNdk(ndk);
            throw e;
        }
    };

    /**
     * connect() also resolves when its timeout elapses, even if no relay
     * connected yet. Waits a little longer for a first relay, then fails so
     * that callers do not fetch from an instance that can never answer.
     */
    private waitForFirstRelay = async (ndk: NDK): Promise<void> => {
        if (ndk.pool.connectedRelays().length > 0) return;
        await new Promise<void>((resolve) => {
            const done = () => {
                clearTimeout(timeout);
                ndk.pool.off('relay:connect', done);
                resolve();
            };
            const timeout = setTimeout(done, NDK_FIRST_RELAY_TIMEOUT_MS);
            ndk.pool.on('relay:connect', done);
        });
        if (ndk.pool.connectedRelays().length === 0) {
            throw new Error('No Nostr relay connected');
        }
    };

    /**
     * Gets the shared NDK instance for one discovery call and counts the
     * call against that instance. Each successful call must be paired with
     * releaseNdk().
     */
    private acquireNdk = (): Promise<NDK> => this.getNdk(true);

    /**
     * Ends one discovery call. Once no call uses an instance anymore, its
     * relays are disconnected so their sockets and monitoring timers do not
     * stay alive for the rest of the session. Counting per instance is a
     * safeguard in case the shared instance is ever dropped while a call
     * still holds it: releasing that call then leaves the next instance
     * alone.
     */
    private releaseNdk = (ndk: NDK) => {
        const users = (this.ndkUsers.get(ndk) ?? 1) - 1;
        if (users > 0) {
            this.ndkUsers.set(ndk, users);
            return;
        }
        this.ndkUsers.delete(ndk);
        this.disconnectNdk(ndk);
    };

    /**
     * fetchEvents() has no timeout of its own and can wait forever if a
     * relay never answers.
     */
    private fetchEventsWithTimeout = async (
        ndk: NDK,
        filter: NDKFilter
    ): Promise<Set<NDKEvent>> => {
        let timeout: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                ndk.fetchEvents(filter),
                new Promise<never>((_, reject) => {
                    timeout = setTimeout(
                        () => reject(new Error('Nostr fetch timed out')),
                        NDK_FETCH_TIMEOUT_MS
                    );
                })
            ]);
        } finally {
            clearTimeout(timeout);
        }
    };

    /**
     * Disconnects and removes every relay of the given NDK instance (the
     * shared one by default), and forgets it if it is the shared one.
     */
    private disconnectNdk = (ndk: NDK | undefined = this.ndk) => {
        if (!ndk) return;
        for (const [url, relay] of Array.from(ndk.pool.relays.entries())) {
            // removeRelay() does not cancel a pending reconnect, and it skips
            // connectivity.disconnect() for a relay that is already
            // DISCONNECTED, which would leave its wsStateMonitor and
            // sleepDetector intervals running.
            relay.connectivity.resetReconnectionState();
            relay.connectivity.disconnect();
            ndk.pool.removeRelay(url);
            // NDK 3.0.3 cannot stop the 30 s updateValidationRatio() timer,
            // which reschedules itself and keeps the instance reachable, and a
            // wake probe still in flight would reconnect through connect().
            // Neither has anything left to do on a removed relay.
            (relay as any).updateValidationRatio = () => {};
            relay.connectivity.connect = async () => {};
            // On Android, closing a socket that is still CONNECTING does
            // nothing natively (React Native only registers it in onOpen), so
            // the relay can still connect after it was removed. Drop the
            // pool's listeners and close the relay if that happens.
            relay.removeAllListeners();
            relay.on('connect', () => relay.connectivity.disconnect());
        }
        if (this.ndk === ndk) {
            this.ndk = undefined;
            this.ndkConnect = undefined;
        }
    };

    /**
     * Helper: Subscribe to NDK and collect events with EOSE handling and timeout.
     */
    private subscribeAndCollectEvents = async (
        ndk: NDK,
        filter: NDKFilter,
        logPrefix: string
    ): Promise<Set<NDKEvent>> => {
        const events = new Set<NDKEvent>();
        const sub = ndk.subscribe(filter, { closeOnEose: true });

        await new Promise<void>((resolve) => {
            // NDKSubscription emits 'eose' once for the whole subscription,
            // not once per relay.
            const timeout = setTimeout(() => {
                console.log(`${logPrefix}: Timeout reached`);
                resolve();
            }, 10000);
            sub.on('event', (event: NDKEvent) => {
                events.add(event);
            });
            sub.on('eose', () => {
                console.log(`${logPrefix}: EOSE received`);
                clearTimeout(timeout);
                resolve();
            });
        });

        sub.stop();
        return events;
    };

    /**
     * Helper: Process NIP-87 events into mint recommendations and reviews.
     */
    private processMintRecommendationEvents = (
        events: Set<NDKEvent>
    ): {
        recommendations: MintRecommendation[];
        reviews: Map<string, MintReview[]>;
    } => {
        const mintCounts = new Map<string, number>();
        const mintReviewsMap = new Map<string, MintReview[]>();

        for (const event of events) {
            if (event.tagValue('k') === '38172' && event.tagValue('u')) {
                const mintUrl = event.tagValue('u');
                if (
                    typeof mintUrl === 'string' &&
                    mintUrl.startsWith('https://')
                ) {
                    const count = (mintCounts.get(mintUrl) || 0) + 1;
                    mintCounts.set(mintUrl, count);

                    // Store review data with parsed rating
                    const { rating, cleanContent } = parseReviewRating(
                        event.content || ''
                    );
                    const review: MintReview = {
                        pubkey: event.pubkey,
                        content: cleanContent,
                        createdAt: event.created_at || 0,
                        mintUrl,
                        rating
                    };

                    const existingReviews = mintReviewsMap.get(mintUrl) || [];
                    existingReviews.push(review);
                    mintReviewsMap.set(mintUrl, existingReviews);
                }
            }
        }

        const recommendations = Array.from(mintCounts.entries())
            .map(([url, count]) => ({ url, count }))
            .sort((a, b) => b.count - a.count);

        return { recommendations, reviews: mintReviewsMap };
    };

    /**
     * Calculates a time-weighted score for each mint based on reviews and popularity.
     * Returns the top N mints sorted by score descending.
     *
     * - Reviews with ratings are weighted by recency (exponential decay, ~90 day half-life)
     * - Mints with no rated reviews get a neutral score of 0.5
     * - Popularity (recommendation count) provides a small boost
     * - Recent bad reviews will quickly tank a misbehaving mint's score
     */
    @action
    public restoreCachedRecommendations = (cacheKey: string): boolean => {
        const cached = this.cachedRecommendations.get(cacheKey);
        if (!cached) return false;

        if (cacheKey === 'all') {
            this.mintRecommendations = cached.recommendations;
        } else {
            this.trustedMintRecommendations = cached.recommendations;
        }
        this.mintReviews = cached.reviews;
        return true;
    };

    public getTopScoredMints = (
        count: number = 5,
        mode: 'zeus' | 'all' = 'zeus'
    ): ScoredMint[] => {
        const recommendations =
            mode === 'all'
                ? this.mintRecommendations
                : this.trustedMintRecommendations;

        if (!recommendations || recommendations.length === 0) return [];

        const now = Date.now() / 1000;

        const scored: ScoredMint[] = recommendations.map((rec) => {
            const reviews = this.mintReviews.get(rec.url) || [];
            const ratedReviews = reviews.filter((r) => r.rating);

            let avgRating = 0.5; // neutral default for unrated mints

            if (ratedReviews.length > 0) {
                let weightedSum = 0;
                let totalWeight = 0;

                for (const review of ratedReviews) {
                    const ageDays = (now - review.createdAt) / 86400;
                    const weight = Math.exp(-ageDays / 90);
                    const normalizedRating =
                        review.rating!.score / review.rating!.max;

                    weightedSum += normalizedRating * weight;
                    totalWeight += weight;
                }

                if (totalWeight > 0) {
                    avgRating = weightedSum / totalWeight;
                }
            }

            const popularityBoost = Math.log2(1 + rec.count) * 0.05;
            const finalScore = avgRating + popularityBoost;

            return {
                url: rec.url,
                count: rec.count,
                score: finalScore,
                avgRating,
                reviewCount: ratedReviews.length
            };
        });

        scored.sort((a, b) => b.score - a.score);
        return scored.slice(0, count);
    };

    /**
     * Fetches mint info (name, icon_url, etc.) for a list of mint URLs.
     * Results are cached in mintInfoCache. Skips already-cached URLs.
     */
    @action
    public fetchMintInfoBatch = async (mintUrls: string[]) => {
        const uncached = mintUrls.filter((url) => !this.mintInfoCache.has(url));
        if (uncached.length === 0) return;

        const results = await Promise.allSettled(
            uncached.map(async (mintUrl) => {
                const info = await this.fetchMintInfo(mintUrl);
                return { mintUrl, info };
            })
        );

        runInAction(() => {
            for (const result of results) {
                if (result.status === 'fulfilled' && result.value.info) {
                    this.mintInfoCache.set(
                        result.value.mintUrl,
                        result.value.info
                    );
                }
            }
        });
    };

    @action
    public fetchMints = async () => {
        let ndk: NDK | undefined;
        try {
            runInAction(() => {
                this.loading = true;
                this.error = false;
                this.error_msg = undefined;
            });

            ndk = await this.acquireNdk();

            const filter: NDKFilter = {
                kinds: [38000 as NDKKind],
                limit: 2000
            };

            const events = await this.subscribeAndCollectEvents(
                ndk,
                filter,
                'Mint discovery'
            );

            const { recommendations, reviews } =
                this.processMintRecommendationEvents(events);

            runInAction(() => {
                this.mintRecommendations = recommendations;
                this.mintReviews = reviews;
                this.cachedRecommendations.set('all', {
                    recommendations,
                    reviews
                });
                this.loading = false;
            });

            return recommendations;
        } catch (e: any) {
            console.error('Error fetching mints:', e);
            runInAction(() => {
                this.loading = false;
                this.error = true;
                this.error_msg = localeString(
                    'stores.CashuStore.errorDiscoveringMints'
                );
            });
        } finally {
            if (ndk) this.releaseNdk(ndk);
        }
    };

    // Validate npub format and return hex pubkey if valid
    public validateNpub = (npubInput: string): string | null => {
        return NostrUtils.npubToHex(npubInput);
    };

    @action
    public fetchMintsFromFollows = async (npubInput?: string) => {
        let ndk: NDK | undefined;
        try {
            runInAction(() => {
                this.loadingTrustedMints = true;
                this.error = false;
                this.error_msg = undefined;
            });

            // Use provided npub or default to ZEUS npub
            const npubToUse = npubInput?.trim() || ZEUS_NPUB;
            const hexPubkey = this.validateNpub(npubToUse);

            if (!hexPubkey) {
                runInAction(() => {
                    this.loadingTrustedMints = false;
                    this.error = true;
                    this.error_msg = localeString(
                        'views.Cashu.AddMint.invalidNpub'
                    );
                });
                return [];
            }

            ndk = await this.acquireNdk();

            // Fetch follow list (kind 3)
            const followFilter: NDKFilter = {
                kinds: [3 as NDKKind],
                authors: [hexPubkey],
                limit: 1
            };

            const followEvents = await this.fetchEventsWithTimeout(
                ndk,
                followFilter
            );
            const followEvent = Array.from(followEvents)[0];

            if (!followEvent) {
                console.log('No follow list found for npub');
                runInAction(() => {
                    this.trustedMintRecommendations = [];
                    this.loadingTrustedMints = false;
                    this.error = true;
                    this.error_msg = localeString(
                        'views.Cashu.AddMint.noFollowList'
                    );
                });
                return [];
            }

            // Extract followed pubkeys from 'p' tags
            const followedPubkeys = new Set<string>();
            for (const tag of followEvent.tags) {
                if (tag[0] === 'p' && tag[1]) {
                    followedPubkeys.add(tag[1]);
                }
            }

            if (followedPubkeys.size === 0) {
                runInAction(() => {
                    this.trustedMintRecommendations = [];
                    this.loadingTrustedMints = false;
                });
                return [];
            }

            // Fetch mint recommendations (kind 38000) from followed accounts
            const mintFilter: NDKFilter = {
                kinds: [38000 as NDKKind],
                authors: Array.from(followedPubkeys),
                limit: 2000
            };

            const events = await this.subscribeAndCollectEvents(
                ndk,
                mintFilter,
                'Trusted mint discovery'
            );

            const { recommendations, reviews } =
                this.processMintRecommendationEvents(events);

            const cacheKey = npubInput?.trim()
                ? `custom:${npubInput.trim()}`
                : 'zeus';

            runInAction(() => {
                this.trustedMintRecommendations = recommendations;
                this.mintReviews = reviews;
                this.cachedRecommendations.set(cacheKey, {
                    recommendations,
                    reviews
                });
                this.loadingTrustedMints = false;
            });

            return recommendations;
        } catch (e: any) {
            console.error('Error fetching mints from follows:', e);
            runInAction(() => {
                this.loadingTrustedMints = false;
                this.error = true;
                this.error_msg = localeString(
                    'stores.CashuStore.errorDiscoveringMints'
                );
            });
        } finally {
            if (ndk) this.releaseNdk(ndk);
        }
    };

    @action
    public fetchReviewerProfiles = async (pubkeys: string[]) => {
        if (!pubkeys.length) return;

        let ndk: NDK | undefined;
        try {
            runInAction(() => {
                this.loadingReviews = true;
            });

            // Filter out pubkeys we already have profiles for
            const newPubkeys = pubkeys.filter(
                (pk) => !this.reviewerProfiles.has(pk)
            );

            if (!newPubkeys.length) {
                runInAction(() => {
                    this.loadingReviews = false;
                });
                return;
            }

            ndk = await this.acquireNdk();

            // Fetch profiles (kind 0)
            const profileFilter: NDKFilter = {
                kinds: [0 as NDKKind],
                authors: newPubkeys,
                limit: newPubkeys.length
            };

            const events = await this.fetchEventsWithTimeout(
                ndk,
                profileFilter
            );

            const profilesMap = new Map<string, ReviewerProfile>();

            // Initialize all pubkeys with basic info
            for (const pubkey of newPubkeys) {
                const npub = NostrUtils.hexToNpub(pubkey);
                profilesMap.set(pubkey, {
                    pubkey,
                    npub: npub || pubkey
                });
            }

            // Update with profile data where available
            for (const event of events) {
                try {
                    const content = JSON.parse(event.content);
                    const npub = NostrUtils.hexToNpub(event.pubkey);
                    profilesMap.set(event.pubkey, {
                        pubkey: event.pubkey,
                        npub: npub || event.pubkey,
                        name:
                            content.display_name ||
                            content.name ||
                            content.username,
                        picture: content.picture
                    });
                } catch (e) {
                    console.error('Error parsing profile:', e);
                }
            }

            runInAction(() => {
                // Merge new profiles with existing ones
                for (const [pubkey, profile] of profilesMap) {
                    this.reviewerProfiles.set(pubkey, profile);
                }
                this.loadingReviews = false;
            });
        } catch (e: any) {
            console.error('Error fetching reviewer profiles:', e);
            runInAction(() => {
                this.loadingReviews = false;
            });
        } finally {
            if (ndk) this.releaseNdk(ndk);
        }
    };

    /**
     * Submits a mint review to Nostr relays (NIP-87).
     * @param mintUrl - The mint URL to review
     * @param rating - Rating from 1-5 (optional)
     * @param reviewText - Review text content (optional)
     * @param nsec - User's nsec for signing (if not provided, generates anonymous keypair)
     * @returns Object with success status and optional npub of the signer
     */
    @action
    public submitMintReview = async (
        mintUrl: string,
        rating?: number,
        reviewText?: string,
        nsec?: string
    ): Promise<{ success: boolean; npub?: string; error?: string }> => {
        if (!mintUrl) {
            return {
                success: false,
                error: localeString('views.Cashu.Mint.mintUrlRequired')
            };
        }

        runInAction(() => {
            this.submittingReview = true;
            this.reviewSubmitSuccess = false;
            this.reviewSubmitError = false;
        });

        try {
            // Get or generate private key
            let privateKey: string;
            if (nsec) {
                const hexKey = NostrUtils.nsecToHex(nsec);
                if (!hexKey) {
                    runInAction(() => {
                        this.submittingReview = false;
                        this.reviewSubmitError = true;
                    });
                    return {
                        success: false,
                        error: localeString('views.Cashu.Mint.invalidNsec')
                    };
                }
                privateKey = hexKey;
            } else {
                // Generate anonymous keypair
                privateKey = bytesToHex(generateSecretKey());
            }

            const publicKey = getPublicKey(hexToBytes(privateKey));
            const npub = NostrUtils.hexToNpub(publicKey);

            // Build content with optional rating prefix
            let content = '';
            if (rating && rating >= 1 && rating <= 5) {
                content = `[${rating}/5]`;
                if (reviewText?.trim()) {
                    content += ` ${reviewText.trim()}`;
                }
            } else if (reviewText?.trim()) {
                content = reviewText.trim();
            }

            // Create NIP-87 event (kind 38000, parameterized replaceable)
            const unsignedEvent = {
                kind: 38000,
                content,
                tags: [
                    ['k', '38172'], // Cashu mint recommendation
                    ['u', mintUrl],
                    ['d', mintUrl] // Identifier for parameterized replaceable
                ],
                created_at: Math.floor(Date.now() / 1000)
            };

            // Sign the event
            const signedEvent = finalizeEvent(
                unsignedEvent,
                hexToBytes(privateKey)
            );

            // Publish to relays
            const publishPromises = DEFAULT_NOSTR_RELAYS.map(
                async (relayUrl) => {
                    try {
                        const relay = await Relay.connect(relayUrl);
                        await relay.publish(signedEvent);
                        relay.close();
                        return true;
                    } catch (e) {
                        console.warn(`Failed to publish to ${relayUrl}:`, e);
                        return false;
                    }
                }
            );

            const results = await Promise.all(publishPromises);
            const successCount = results.filter(Boolean).length;

            if (successCount === 0) {
                throw new Error(
                    localeString('views.Cashu.Mint.failedToPublishRelay')
                );
            }

            runInAction(() => {
                this.submittingReview = false;
                this.reviewSubmitSuccess = true;
            });

            return { success: true, npub: npub || publicKey };
        } catch (e: any) {
            console.error('Error submitting mint review:', e);
            runInAction(() => {
                this.submittingReview = false;
                this.reviewSubmitError = true;
            });
            return {
                success: false,
                error:
                    e?.message || localeString('views.Cashu.Mint.submitError')
            };
        }
    };

    @action
    public resetReviewSubmitState = () => {
        this.submittingReview = false;
        this.reviewSubmitSuccess = false;
        this.reviewSubmitError = false;
    };

    @action
    public setSelectedMint = async (mintUrl: string) => {
        this.clearInvoice();

        await Storage.setItem(
            `${this.getNodeDir()}-cashu-selectedMintUrl`,
            mintUrl
        );

        runInAction(() => {
            this.selectedMintUrl = mintUrl;
        });

        return mintUrl;
    };

    @action
    public setReceiveMint = async (mintUrl: string) => {
        this.clearInvoice();
        const storageWrites = [
            Storage.setItem(
                `${this.getNodeDir()}-cashu-selectedMintUrl`,
                mintUrl
            )
        ];

        if (this.randomizeMintSelection) {
            storageWrites.push(
                Storage.setItem(
                    `${this.getNodeDir()}-cashu-randomizeMintSelection`,
                    'false'
                )
            );
        }

        await Promise.all(storageWrites);

        runInAction(() => {
            this.selectedMintUrl = mintUrl;
            if (this.randomizeMintSelection) {
                this.randomizeMintSelection = false;
            }
        });

        return mintUrl;
    };

    @action
    public setRandomizeMintSelection = async (value: boolean) => {
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-randomizeMintSelection`,
            value ? 'true' : 'false'
        );
        runInAction(() => {
            this.randomizeMintSelection = value;
        });
    };

    public getRandomMintUrl = (): string => {
        const onlineMints = this.mintUrls.filter(
            (mintUrl) => !this.cashuWallets[mintUrl]?.errorConnecting
        );

        const mintsToUse = onlineMints.length > 0 ? onlineMints : this.mintUrls;
        if (mintsToUse.length === 0) return '';

        const index = Math.floor(Math.random() * mintsToUse.length);
        return mintsToUse[index];
    };

    @action
    public setSelectedMintUrls = async (mintUrls: string[]) => {
        const uniqueMintUrls = Array.from(new Set(mintUrls));

        await Storage.setItem(
            `${this.getNodeDir()}-cashu-selectedMintUrls`,
            JSON.stringify(uniqueMintUrls)
        );

        runInAction(() => {
            this.selectedMintUrls = uniqueMintUrls;

            if (!uniqueMintUrls.includes(this.selectedMintUrl)) {
                this.selectedMintUrl =
                    uniqueMintUrls[0] || this.selectedMintUrl;
            }
        });

        if (this.selectedMintUrl) {
            await Storage.setItem(
                `${this.getNodeDir()}-cashu-selectedMintUrl`,
                this.selectedMintUrl
            );
        }

        return uniqueMintUrls;
    };

    @action
    public toggleMintSelection = async (mintUrl: string): Promise<void> => {
        const currentSelection = Array.isArray(this.selectedMintUrls)
            ? [...this.selectedMintUrls]
            : [];

        const isSelected = currentSelection.includes(mintUrl);
        if (isSelected && currentSelection.length === 1) {
            return;
        }

        const nextSelected = isSelected
            ? currentSelection.filter((url) => url !== mintUrl)
            : [...currentSelection, mintUrl];

        await this.setSelectedMintUrls(nextSelected);
    };

    @action
    public setMultiMintSelectedUrls = async (mintUrls: string[]) => {
        const uniqueMintUrls = Array.from(new Set(mintUrls));

        await Storage.setItem(
            `${this.getNodeDir()}-cashu-multiMintSelectedUrls`,
            JSON.stringify(uniqueMintUrls)
        );

        const promoteSingle =
            uniqueMintUrls.length === 1 &&
            this.selectedMintUrl !== uniqueMintUrls[0];

        runInAction(() => {
            this.multiMintSelectedUrls = uniqueMintUrls;
            if (promoteSingle) {
                this.selectedMintUrl = uniqueMintUrls[0];
            }
        });

        if (promoteSingle) {
            await Storage.setItem(
                `${this.getNodeDir()}-cashu-selectedMintUrl`,
                uniqueMintUrls[0]
            );
        }

        return uniqueMintUrls;
    };

    @action
    public toggleMultiMintSelection = async (
        mintUrl: string
    ): Promise<void> => {
        const currentSelection = Array.isArray(this.multiMintSelectedUrls)
            ? [...this.multiMintSelectedUrls]
            : [];

        const isSelected = currentSelection.includes(mintUrl);
        if (isSelected && currentSelection.length === 1) {
            return;
        }

        const nextSelected = isSelected
            ? currentSelection.filter((url) => url !== mintUrl)
            : [...currentSelection, mintUrl];

        await this.setMultiMintSelectedUrls(nextSelected);
    };

    @action
    public addMint = async (
        mintUrl: string,
        checkForExistingProofs?: boolean
    ) => {
        const session = this.walletSession;
        const nodeDir = this.getNodeDir();
        this.loading = true;
        this.errorAddingMint = false;
        this.error = false;
        this.error_msg = undefined;
        // The user is approving the mint: recovery must not remove it from
        // CDK while it is being added
        const addedKey = this.mintUrlKey(mintUrl);
        this.onDemandMintUrls = this.onDemandMintUrls.filter(
            (url) => this.mintUrlKey(url) !== addedKey
        );

        try {
            // Ensure CDK is initialized
            if (!this.cdkInitialized) {
                const initialized = await this.initializeCDK();
                if (this.walletChangedSince(session, nodeDir)) {
                    return;
                }
                if (!initialized) {
                    throw this.cdkNotInitializedError();
                }
            }
            if (this.mintUrls.length === 0 && this.seedVersion !== 'v1') {
                const seedVersion = 'v2-bip39';
                await Storage.setItem(
                    `${nodeDir}-cashu-seed-version`,
                    seedVersion
                );
                if (this.walletChangedSince(session, nodeDir)) {
                    return;
                }
                this.seedVersion = seedVersion;
            }

            // Add mint to CDK (CDK persists mints internally)
            try {
                await CashuDevKit.addMint(mintUrl);
                if (this.walletChangedSince(session, nodeDir)) {
                    return;
                }
                this.addedMintsCache.add(this.normalizeMintUrl(mintUrl));
                if (__DEV__) {
                    console.log(`CDK: Added mint ${mintUrl}`);
                }
            } catch (e: any) {
                console.error(`CDK: Failed to add mint ${mintUrl}:`, e);
                if (this.walletChangedSince(session, nodeDir)) {
                    return;
                }
                runInAction(() => {
                    this.loading = false;
                    this.errorAddingMint = true;
                    this.error = true;
                    this.error_msg = localeString(
                        'stores.CashuStore.errorAddingMint'
                    );
                });
                return;
            }

            // Initialize wallet UI state
            await this.initializeWallet(mintUrl);
            if (this.walletChangedSince(session, nodeDir)) {
                return;
            }

            // Fetch mint info
            await this.fetchMintInfo(mintUrl);
            if (this.walletChangedSince(session, nodeDir)) {
                return;
            }

            if (checkForExistingProofs) {
                await this.restoreMintProofs(mintUrl);
                if (this.walletChangedSince(session, nodeDir)) {
                    return;
                }
            }

            // Sync balances from CDK
            await this.syncCDKBalances();
            if (this.walletChangedSince(session, nodeDir)) {
                return;
            }

            // Update local mintUrls from CDK (source of truth)
            const updatedMintUrls = await this.approvedCdkMintUrls([
                ...this.mintUrls,
                mintUrl
            ]);
            if (this.walletChangedSince(session, nodeDir)) {
                return;
            }
            runInAction(() => {
                this.mintUrls = updatedMintUrls;
            });

            // Backup to local storage for migration on restart
            await this.storeMintUrls(nodeDir, updatedMintUrls);
            if (this.walletChangedSince(session, nodeDir)) {
                return;
            }

            // set mint as selected if it's the first one
            if (this.mintUrls.length === 1) {
                await this.setSelectedMint(mintUrl);
                if (this.walletChangedSince(session, nodeDir)) {
                    return;
                }
            }

            // Backup mint list to Nostr (fire and forget)
            this.nostrBackupMints().catch((e) =>
                console.warn('Nostr mint backup failed (background):', e)
            );

            runInAction(() => {
                this.loading = false;
            });
            return this.cashuWallets;
        } catch (e) {
            console.error('Error adding mint:', e);
            if (this.walletChangedSince(session, nodeDir)) {
                return;
            }
            runInAction(() => {
                this.loading = false;
                this.errorAddingMint = true;
                this.error = true;
                this.error_msg =
                    (!this.cdkInitialized && this.storedSeedErrorMessage()) ||
                    localeString('stores.CashuStore.errorAddingMint');
            });
        }
    };

    @action
    public removeMint = async (mintUrl: string) => {
        const session = this.walletSession;
        const nodeDir = this.getNodeDir();
        const normalizedUrl = this.normalizeMintUrl(mintUrl);
        // Marked before the first await so a background restore retry that
        // has not reached this mint skips it, and one that is restoring it
        // stops at its next step
        this.removingMints.add(normalizedUrl);
        this.loading = true;
        try {
            return await this.removeMintFromWallet(mintUrl, session, nodeDir);
        } finally {
            this.removingMints.delete(normalizedUrl);
            // Any step after the native removal can throw, and the mint
            // screens stay disabled while loading is set
            if (!this.walletChangedSince(session, nodeDir)) {
                runInAction(() => {
                    this.loading = false;
                });
            }
        }
    };

    private cleanupRemovedMintStorage = async (
        mintUrl: string,
        nodeDir: string
    ) => {
        // Clean up any legacy local storage for this mint
        const walletId = `${nodeDir}==${mintUrl}`;
        await Storage.removeItem(`${walletId}-counter`);
        await Storage.removeItem(`${walletId}-proofs`);
        await Storage.removeItem(`${walletId}-balance`);
        await Storage.removeItem(`${walletId}-pubkey`);
        await this.setRestorePending(mintUrl, false, nodeDir);
    };

    private removeMintFromWallet = async (
        mintUrl: string,
        session: number,
        nodeDir: string
    ) => {
        // A CDK call the retry makes after the removal would add the
        // mint back
        await this.waitForRestoreRetry(mintUrl);
        if (this.walletChangedSince(session, nodeDir)) {
            return;
        }
        await CashuDevKit.removeMint(mintUrl);
        if (__DEV__) {
            console.log(`CDK: Removed mint ${mintUrl}`);
        }
        if (this.walletChangedSince(session, nodeDir)) {
            await this.cleanupRemovedMintStorage(mintUrl, nodeDir);
            return;
        }

        delete this.cashuWallets[mintUrl];
        // Evict from the ensureMintAdded cache so later flows cannot treat
        // the removed mint as still present
        this.addedMintsCache.delete(this.normalizeMintUrl(mintUrl));
        const updatedMintUrls = await this.approvedCdkMintUrls(
            this.mintUrls.filter(
                (url) =>
                    this.normalizeMintUrl(url) !==
                    this.normalizeMintUrl(mintUrl)
            )
        );
        if (this.walletChangedSince(session, nodeDir)) {
            await this.cleanupRemovedMintStorage(mintUrl, nodeDir);
            return;
        }
        runInAction(() => {
            this.mintUrls = updatedMintUrls;
        });

        await this.storeMintUrls(nodeDir, updatedMintUrls);
        if (this.walletChangedSince(session, nodeDir)) {
            await this.cleanupRemovedMintStorage(mintUrl, nodeDir);
            return;
        }

        if (
            this.selectedMintUrl === mintUrl ||
            this.normalizeMintUrl(this.selectedMintUrl) === mintUrl
        ) {
            if (this.mintUrls[0]) {
                await this.setSelectedMint(this.mintUrls[0]);
            } else {
                this.selectedMintUrl = '';
                await Storage.removeItem(`${nodeDir}-cashu-selectedMintUrl`);
            }
            if (this.walletChangedSince(session, nodeDir)) {
                await this.cleanupRemovedMintStorage(mintUrl, nodeDir);
                return;
            }
        }

        const filteredSelectedMintUrls = (this.selectedMintUrls || []).filter(
            (selectedMint) =>
                this.normalizeMintUrl(selectedMint) !==
                this.normalizeMintUrl(mintUrl)
        );
        this.selectedMintUrls =
            filteredSelectedMintUrls.length > 0
                ? filteredSelectedMintUrls
                : this.selectedMintUrl
                ? [this.selectedMintUrl]
                : [];
        await Storage.setItem(
            `${nodeDir}-cashu-selectedMintUrls`,
            JSON.stringify(this.selectedMintUrls)
        );
        if (this.walletChangedSince(session, nodeDir)) {
            await this.cleanupRemovedMintStorage(mintUrl, nodeDir);
            return;
        }

        // Remove from multi-mint selection
        const filteredMultiMint = (this.multiMintSelectedUrls || []).filter(
            (selectedMint) =>
                this.normalizeMintUrl(selectedMint) !==
                this.normalizeMintUrl(mintUrl)
        );
        this.multiMintSelectedUrls = filteredMultiMint;
        await Storage.setItem(
            `${nodeDir}-cashu-multiMintSelectedUrls`,
            JSON.stringify(this.multiMintSelectedUrls)
        );

        await this.cleanupRemovedMintStorage(mintUrl, nodeDir);
        if (this.walletChangedSince(session, nodeDir)) {
            return;
        }

        await this.calculateTotalBalance();
        if (this.walletChangedSince(session, nodeDir)) {
            return;
        }

        // Backup updated mint list to Nostr (fire and forget)
        this.nostrBackupMints().catch((e) =>
            console.warn('Nostr mint backup failed (background):', e)
        );

        return this.cashuWallets;
    };

    /**
     * Returns the raw Cashu seed bytes, or null if unavailable.
     */
    public getSeed = (): Uint8Array | null => {
        return this.ensureSeed();
    };

    /**
     * Get the seed for Nostr mint backup key derivation.
     * Prefers the Cashu BIP-39 seed (if available) over the v1 LND-derived
     * seed, so the Nostr identity stays consistent across seed versions.
     */
    public getNostrBackupSeed = (): Uint8Array | null => {
        if (this.seedPhrase && this.seedPhrase.length > 0) {
            const mnemonic = this.seedPhrase.join(' ');
            return bip39scure.mnemonicToSeedSync(mnemonic);
        }
        return this.ensureSeed();
    };

    /**
     * Backs up current mint list to Nostr relays using a seed-derived
     * keypair. Cross-compatible with cashu.me. Resolves to 'published',
     * 'heldBack' (the existing backup has not been read yet, so nothing is
     * published) or 'noSeed'. Throws if no relay accepted the backup.
     */
    @action
    public nostrBackupMints = async (): Promise<NostrMintBackupOutcome> => {
        if (this.nostrMintRestorePending) {
            console.warn(
                'Nostr mint backup skipped: the existing backup was not read yet'
            );
            return 'heldBack';
        }
        // The relays can take seconds to answer, and a wallet switch in
        // that time points getNodeDir() at the next wallet
        const nodeDir = this.getNodeDir();
        const session = this.walletSession;
        const seed = this.getNostrBackupSeed();
        if (!seed) return 'noSeed';

        try {
            const { privateKeyHex, publicKeyHex } =
                deriveMintBackupKeypair(seed);
            const timestamp = await backupMintsToNostr(
                privateKeyHex,
                publicKeyHex,
                this.mintUrls,
                DEFAULT_NOSTR_RELAYS
            );
            if (!this.walletChangedSince(session, nodeDir)) {
                runInAction(() => {
                    this.nostrMintBackupTimestamp = timestamp;
                });
            }
            await Storage.setItem(
                `${nodeDir}-cashu-nostrMintBackupTimestamp`,
                String(timestamp)
            );
        } catch (e) {
            console.warn('Nostr mint backup failed:', e);
            throw e;
        }
        return 'published';
    };

    /**
     * Restores mint list from Nostr relays using the seed-derived keypair.
     * Returns the list of mint URLs found, or null if none. Throws
     * MintBackupRelaysUnreachableError if no relay answered.
     */
    @action
    public nostrRestoreMints = async (): Promise<string[] | null> => {
        // The relays can take seconds to answer, and a wallet switch in
        // that time points getNodeDir() at the next wallet
        const nodeDir = this.getNodeDir();
        const session = this.walletSession;
        const seed = this.getNostrBackupSeed();
        if (!seed) return null;

        try {
            const { privateKeyHex, publicKeyHex } =
                deriveMintBackupKeypair(seed);
            const result = await restoreMintsFromNostr(
                privateKeyHex,
                publicKeyHex,
                DEFAULT_NOSTR_RELAYS,
                this.nostrMintBackupTimestamp ?? 0
            );
            if (!result) return null;

            // Ratchet the freshness floor to the accepted backup so
            // older replays can never be restored later, even if the
            // backup turns out to be empty
            if (!this.walletChangedSince(session, nodeDir)) {
                runInAction(() => {
                    this.nostrMintBackupTimestamp = result.timestamp;
                });
            }
            // A failed write must not discard the backup: returning null
            // would count as no backup found, and the next backup would
            // replace this one without its mints
            try {
                await Storage.setItem(
                    `${nodeDir}-cashu-nostrMintBackupTimestamp`,
                    String(result.timestamp)
                );
            } catch (e) {
                console.warn('Failed to store the Nostr mint backup time:', e);
            }

            return result.mints.length > 0 ? result.mints : null;
        } catch (e) {
            console.warn('Nostr mint restore failed:', e);
            if (e instanceof MintBackupRelaysUnreachableError) throw e;
            return null;
        }
    };

    setTotalBalance = async (newTotalBalanceSats: number) => {
        const previousBalance = this.totalBalanceSats || 0;

        runInAction(() => {
            this.totalBalanceSats = newTotalBalanceSats;
        });

        // Check thresholds after balance update
        this.checkAndShowUpgradeModal(previousBalance, newTotalBalanceSats);

        return newTotalBalanceSats;
    };

    @action
    public loadDismissedUpgradeThreshold = async () => {
        const stored = await Storage.getItem(
            `${this.getNodeDir()}-cashu-dismissedUpgradeThreshold`
        );
        runInAction(() => {
            this.dismissedUpgradeThreshold = stored ? Number(stored) : 0;
        });
    };

    @action
    private dismissUpgradeThreshold = async (threshold: number) => {
        runInAction(() => {
            this.dismissedUpgradeThreshold = threshold;
        });
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-dismissedUpgradeThreshold`,
            threshold
        );

        // Find the next threshold above the dismissed one
        const nextThreshold = UPGRADE_THRESHOLDS.find((t) => t > threshold);

        // Delay so the confirmation modal opens after the previous
        // modal's close animation finishes (onClosed callback)
        setTimeout(() => {
            if (nextThreshold) {
                const nextThresholdFormatted = nextThreshold.toLocaleString();
                this.modalStore.toggleInfoModal({
                    title: localeString('cashu.upgradePrompt.dismissedTitle'),
                    text: localeString('cashu.upgradePrompt.dismissed').replace(
                        '%{sats}',
                        nextThresholdFormatted
                    )
                });
            } else {
                this.modalStore.toggleInfoModal({
                    title: localeString('cashu.upgradePrompt.dismissedTitle'),
                    text: localeString('cashu.upgradePrompt.dismissedFinal')
                });
            }
        }, 500);
    };

    private getUpgradeModalBackgroundColor = (
        currentBalance: number
    ): string | undefined => {
        return getUpgradeBackgroundColor(
            themeColor('modalBackground'),
            currentBalance
        );
    };

    @action
    public checkAndShowUpgradeModal = async (
        previousBalance: number,
        currentBalance: number
    ) => {
        // Load persisted dismissed threshold if not yet loaded
        if (this.dismissedUpgradeThreshold === 0) {
            await this.loadDismissedUpgradeThreshold();
        }

        for (const threshold of [...UPGRADE_THRESHOLDS].reverse()) {
            // TODO ecash add checks for on-chain rates to determine
            // if amounts are sufficient for channels
            if (
                previousBalance < threshold &&
                currentBalance >= threshold &&
                !this.shownThresholdModals.includes(threshold) &&
                threshold > this.dismissedUpgradeThreshold &&
                this.channelsStore.channels.length === 0
            ) {
                const messageKey =
                    UPGRADE_MESSAGES[threshold] ||
                    'cashu.upgradePrompt.messageGeneral';
                const message = localeString(messageKey);
                const titleKey =
                    UPGRADE_TITLES[threshold] || 'cashu.upgradePrompt.title';
                const title = localeString(titleKey);
                const backgroundColor =
                    this.getUpgradeModalBackgroundColor(currentBalance);

                this.modalStore.toggleInfoModal({
                    title,
                    text: message,
                    backgroundColor,
                    link: 'https://docs.zeusln.com/self-custody',
                    buttons: [
                        {
                            title: localeString(
                                'cashu.upgradePrompt.purchaseChannel'
                            ),
                            callback: () => {
                                this.modalStore.toggleInfoModal({});
                                NavigationService.navigate('LSPS1');
                            }
                        },
                        {
                            title: localeString(
                                'cashu.upgradePrompt.transferOnChain'
                            ),
                            callback: () => {
                                this.modalStore.toggleInfoModal({});
                                NavigationService.navigate('Swaps', {
                                    initialReverse: true
                                });
                            }
                        }
                    ],
                    showCloseButton: true,
                    showHelpButton: true,
                    onDismiss: () => {
                        this.dismissUpgradeThreshold(threshold);
                    }
                });

                // Mark this threshold modal as shown for the current session
                runInAction(() => {
                    this.shownThresholdModals.push(threshold);
                });
                break; // Show only one modal per balance update
            }
        }
    };

    public showUpgradeModal = () => {
        const balance = this.totalBalanceSats || 0;
        // Find the highest threshold the current balance meets
        const threshold = [...UPGRADE_THRESHOLDS]
            .reverse()
            .find((t) => balance >= t);
        if (!threshold) return;

        const titleKey =
            UPGRADE_TITLES[threshold] || 'cashu.upgradePrompt.title';
        const messageKey =
            UPGRADE_MESSAGES[threshold] || 'cashu.upgradePrompt.messageGeneral';
        const backgroundColor = this.getUpgradeModalBackgroundColor(balance);

        this.modalStore.toggleInfoModal({
            title: localeString(titleKey),
            text: localeString(messageKey),
            backgroundColor,
            link: 'https://docs.zeusln.com/self-custody',
            buttons: [
                {
                    title: localeString('cashu.upgradePrompt.purchaseChannel'),
                    callback: () => {
                        this.modalStore.toggleInfoModal({});
                        NavigationService.navigate('LSPS1');
                    }
                },
                {
                    title: localeString('cashu.upgradePrompt.transferOnChain'),
                    callback: () => {
                        this.modalStore.toggleInfoModal({});
                        NavigationService.navigate('Swaps', {
                            initialReverse: true
                        });
                    }
                }
            ],
            showCloseButton: true,
            showHelpButton: true
        });
    };

    private persistPendingMelts = async () =>
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-pending-melts`,
            this.pendingMelts
        );

    /**
     * Records a melt as in flight, before it is executed.
     *
     * A melt the mint does not settle immediately leaves no trace otherwise.
     * CDK keeps the proofs reserved against the quote, so the ecash is not
     * lost, but nothing would ever look at that quote again: a payment the
     * mint completes minutes later could be neither noticed nor recorded, and
     * the balance would simply drop. Written before the melt rather than
     * after, so a crash or kill mid-melt is covered too.
     */
    private trackPendingMelt = async (melt: PendingMelt) => {
        runInAction(() => {
            this.pendingMelts = [
                ...this.pendingMelts.filter(
                    (pending) => pending.quote !== melt.quote
                ),
                melt
            ];
        });
        await this.persistPendingMelts();
    };

    private untrackPendingMelt = async (quote: string) => {
        if (!this.pendingMelts.some((pending) => pending.quote === quote)) {
            return;
        }
        runInAction(() => {
            this.pendingMelts = this.pendingMelts.filter(
                (pending) => pending.quote !== quote
            );
        });
        await this.persistPendingMelts();
    };

    /**
     * Whether a mint took the ecash for a payment of this invoice and has not
     * settled it. That mint may still pay the invoice, and another mint would
     * not know, so the invoice must not be paid again until
     * reconcilePendingMelts stops tracking the melt. Invoices are compared
     * without case: QR codes often hold them in upper case.
     */
    private hasUnsettledPayment = (bolt11: string) =>
        this.pendingMelts.some(
            ({ source, request }) =>
                source === 'payment' &&
                request?.toLowerCase() === bolt11.toLowerCase()
        );

    /**
     * Tracks a melt and executes it. The quote is marked in progress before
     * it is tracked: a reconcile pass that saw it tracked but not yet in
     * progress would find a quote no melt saga holds yet, read it as settled
     * unpaid and untrack it just before the melt starts.
     *
     * With keepHeld the quote stays marked after the melt returns or throws,
     * and the caller removes it from meltsInProgress once it has recorded
     * the outcome. A reconcile pass in between would check the quote while
     * the caller does and record the same payment a second time.
     */
    private trackAndMelt = async (melt: PendingMelt, keepHeld = false) => {
        await this.waitForRestoreRetry(melt.mintUrl);
        this.meltsInProgress.add(melt.quote);
        try {
            await this.trackPendingMelt(melt);
            return await CashuDevKit.melt(melt.mintUrl, melt.quote);
        } finally {
            if (!keepHeld) this.meltsInProgress.delete(melt.quote);
        }
    };

    /**
     * Asks CDK for a melt quote's state and gives up after
     * MELT_QUOTE_CHECK_TIMEOUT_MS. A check that times out is abandoned: its
     * answer, if it ever comes, is not read.
     */
    private checkMeltQuoteInTime = async (mintUrl: string, quote: string) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                CashuDevKit.checkMeltQuote(mintUrl, quote),
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => {
                        const timedOut = new Error(
                            'Timed out waiting for the mint to answer the melt quote check'
                        );
                        timedOut.name = MELT_QUOTE_CHECK_TIMEOUT;
                        reject(timedOut);
                    }, MELT_QUOTE_CHECK_TIMEOUT_MS);
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
    };

    /**
     * Waits for a melt CDK is executing and gives up after MELT_TIMEOUT_MS.
     * The melt itself goes on: the caller keeps the promise and records the
     * outcome when the call returns (settleAbandonedMelt).
     */
    private meltInTime = async (melting: Promise<CDKMelted>) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                melting,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(() => {
                        const timedOut = new Error(
                            'Timed out waiting for the mint to settle the melt'
                        );
                        timedOut.name = MELT_TIMEOUT;
                        reject(timedOut);
                    }, MELT_TIMEOUT_MS);
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
    };

    /**
     * Records the payment a tracked melt turned out to be once the mint
     * reports it paid.
     *
     * Only a `payment` melt produces a history entry: sweeps and self-custody
     * claims pay an invoice from the user's own node, so a late settlement
     * arrives as an incoming payment and is recorded there. The fee is only
     * known from a melt result: the one the pay path stored the payment
     * from, or the one passed as fee. What the mint spent is not in the
     * quote, so an entry settled from the quote is marked fee unknown rather
     * than shown as free. The balance itself comes from CDK.
     */
    private recordSettledMelt = async (
        melt: PendingMelt,
        preimage: string,
        fee?: number
    ): Promise<boolean> => {
        if (melt.source !== 'payment') return false;

        const payments = this.payments || [];
        const index = payments.findIndex(
            (payment) => payment.meltResponse?.quote?.quote === melt.quote
        );
        const existing = index > -1 ? payments[index] : undefined;
        const storedFeeKnown =
            !!existing && !existing.isInTransit && !existing.fee_unknown;

        const settled = new CashuPayment({
            ...(existing ? { ...existing } : {}),
            bolt11: existing?.bolt11 || melt.request,
            meltResponse: {
                ...(existing?.meltResponse || {}),
                quote: {
                    ...(existing?.meltResponse?.quote || {
                        quote: melt.quote,
                        amount: melt.amount,
                        fee_reserve: melt.feeReserve,
                        expiry: melt.expiry || 0
                    }),
                    state: 'PAID',
                    payment_preimage: preimage || null
                },
                state: 'PAID',
                preimage
            },
            amount: existing?.amount ?? melt.amount,
            fee: fee ?? (storedFeeKnown ? existing.fee : 0),
            fee_unknown: fee === undefined && !storedFeeKnown,
            ...(existing
                ? {}
                : { creation_date: Math.floor(melt.createdAt / 1000) }),
            status: 'SUCCEEDED',
            payment_preimage: preimage,
            mintUrl: melt.mintUrl
        });

        runInAction(() => {
            if (index > -1) {
                const updated = [...payments];
                updated[index] = settled;
                this.payments = updated;
            } else {
                this.payments = [...payments, settled];
            }
        });
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-payments`,
            this.payments
        );
        return true;
    };

    /**
     * Records a payment whose melt the mint has taken but not settled, so an
     * invoice that may still be paid is visible as in flight instead of
     * vanishing. No preimage and no fee: neither exists until the mint
     * settles, and reconcilePendingMelts fills in what it learns.
     */
    private recordInFlightPayment = async (
        melt: PendingMelt,
        payReq?: any
    ): Promise<CashuPayment> => {
        const payment = this.inFlightPaymentFor(melt, payReq);

        runInAction(() => {
            this.payments = [...(this.payments || []), payment];
        });
        // A failed write must not hide the in-flight outcome from callers.
        // The melt stays tracked, so reconcilePendingMelts records it again
        // after a restart.
        try {
            await Storage.setItem(
                `${this.getNodeDir()}-cashu-payments`,
                this.payments
            );
        } catch (e) {
            console.error(
                'CashuStore: Failed to persist in-flight payment:',
                e
            );
        }
        activityStore.getSortedActivity();
        return payment;
    };

    // The in-flight payment of a melt, without recording it
    private inFlightPaymentFor = (melt: PendingMelt, payReq?: any) =>
        new CashuPayment({
            ...(payReq || {}),
            bolt11: melt.request,
            meltResponse: {
                quote: {
                    quote: melt.quote,
                    amount: melt.amount,
                    fee_reserve: melt.feeReserve,
                    expiry: melt.expiry || 0
                }
            },
            amount: melt.amount,
            fee: 0,
            // When the melt started. Without it an entry recovered after a
            // kill has no time at all and sorts as 1970.
            creation_date: Math.floor(melt.createdAt / 1000),
            status: 'IN_FLIGHT',
            payment_preimage: '',
            mintUrl: melt.mintUrl
        });

    /**
     * Drops the in-flight record of a melt that will not settle. A record
     * for the quote that is no longer in flight stays: the payment was
     * settled and recorded, here or by the pay path.
     */
    private dropInFlightPayment = async (quote: string): Promise<boolean> => {
        const payments = this.payments || [];
        const remaining = payments.filter(
            (payment) =>
                payment.meltResponse?.quote?.quote !== quote ||
                !payment.isInTransit
        );
        if (remaining.length === payments.length) return false;

        runInAction(() => {
            this.payments = remaining;
        });
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-payments`,
            this.payments
        );
        return true;
    };

    /**
     * Records the outcome of a melt the pay path stopped waiting for after
     * MELT_TIMEOUT_MS, a single-mint payment or one part of a multimint one,
     * once CDK's melt call returns. The pay path has recorded the payment or
     * the part as in flight. Until the call returns, the quote stays in
     * meltsInProgress, so reconcile does not check it, and the payment hash
     * stays guarded, so the invoice is not paid twice. Both are released on
     * every exit: the hash here when it is passed, and for a multimint
     * payment by payLnInvoiceFromEcash once every such part has returned.
     *
     * Paid settles the in-flight record in place, with the fee the melt
     * returned; settled unpaid drops it. A melt that throws or returns
     * another state is left to reconcilePendingMelts, which asks the mint:
     * CDK also throws when it stops waiting while its saga still holds the
     * quote, so a throw does not mean the payment failed. Nothing is
     * recorded once another wallet is loaded than the one the melt started
     * in (session and nodeDir from before the melt).
     */
    private settleAbandonedMelt = async (
        melting: Promise<CDKMelted>,
        melt: PendingMelt,
        session: number,
        nodeDir: string,
        paymentHash?: string
    ) => {
        let reconcile = false;
        try {
            let result: CDKMelted;
            try {
                result = await melting;
            } catch (e) {
                console.error(
                    `CashuStore: melt ${melt.quote} threw after the pay path stopped waiting:`,
                    e
                );
                reconcile = true;
                return;
            }
            // Another wallet is loaded. This melt is still tracked in its own
            // wallet's storage, and reconcile settles it there.
            if (this.walletChangedSince(session, nodeDir)) return;

            if (isMeltPaid(result.state)) {
                await this.recordSettledMelt(
                    melt,
                    result.preimage || '',
                    result.fee_paid
                );
            } else if (isMeltSettledUnpaid(result.state)) {
                await this.dropInFlightPayment(melt.quote);
            } else {
                reconcile = true;
                return;
            }
            await this.untrackPendingMelt(melt.quote);
            await this.syncCDKBalances(true);
            activityStore.getSortedActivity();
        } catch (e) {
            console.error(`CashuStore: Error recording melt ${melt.quote}:`, e);
        } finally {
            if (paymentHash) this.paymentHashesInFlight.delete(paymentHash);
            this.meltsInProgress.delete(melt.quote);
            if (reconcile && !this.walletChangedSince(session, nodeDir)) {
                this.reconcilePendingMelts().catch((e) =>
                    console.error(
                        'CashuStore: Error reconciling pending melts:',
                        e
                    )
                );
            }
        }
    };

    /**
     * Resume or roll back CDK operations (swap, send, receive, mint, melt)
     * that an app kill or crash left unfinished, once per mint each time the
     * wallet loads. Until this runs, their proofs stay reserved and their
     * transactions stay pending.
     *
     * Covers the mints in onDemandMintUrls too, and removes each of those
     * from CDK once its operations are settled and it holds no balance. One
     * that is not settled stays in CDK and is tried again, at the latest on
     * the next load. One that holds a balance stays for good.
     */
    public recoverIncompleteSagas = async () => {
        if (!this.cdkInitialized || this.isOffline) return;

        // reset() clears the bookkeeping below for the next wallet, which
        // can use the same mint, so a run that outlives it records nothing
        const session = this.walletSession;
        const now = Date.now();
        // addMint takes a mint out of this list before it joins mintUrls
        const onDemand = this.onDemandMintUrls;
        // Mints where an offline sweep's claim of a queued token was cut
        // off. That claim left a receive saga, and recovery would replay its
        // swap and credit the token; the sweep's next claim of the token
        // would then find it spent and report it as spent by the sender.
        // The sweep claims these tokens itself (CDK then finds the old saga
        // empty and only cleans it up, and if the mint had swapped the
        // token, the sweep restores its new proofs: restoreCutOffClaim),
        // and the mint is recovered once they have left the queue. A token
        // waiting only for that restore (restorePending) holds nothing back:
        // its later claim took its proofs from the old saga and found them
        // spent, so recovery cannot credit it, and the mint's other sagas
        // must not wait for a restore that may keep failing
        const sweptMints = new Set(
            this.offlinePendingTokens
                .filter(
                    (token) =>
                        token.claimInterrupted &&
                        !token.restorePending &&
                        token.mint
                )
                .map((token) => this.mintUrlKey(token.mint))
        );
        const mints = [...this.mintUrls, ...onDemand].filter((url) => {
            const key = this.normalizeMintUrl(url);
            const lastAttempt = this.sagaRecoveryLastAttempt.get(key);
            return (
                !sweptMints.has(this.mintUrlKey(url)) &&
                !this.sagaRecoveryDone.has(key) &&
                (this.sagaRecoveryAttempts.get(key) ?? 0) <
                    SAGA_RECOVERY_MAX_ATTEMPTS &&
                (lastAttempt === undefined ||
                    now - lastAttempt >= SAGA_RECOVERY_RETRY_MS)
            );
        });
        if (mints.length === 0) return;

        const countAttempt = (key: string) => {
            this.sagaRecoveryAttempts.set(
                key,
                (this.sagaRecoveryAttempts.get(key) ?? 0) + 1
            );
            this.sagaRecoveryLastAttempt.set(key, Date.now());
        };

        let removedMint = false;
        const reports = await Promise.all(
            mints.map(async (mintUrl) => {
                const key = this.normalizeMintUrl(mintUrl);
                try {
                    if (onDemand.includes(mintUrl)) {
                        // The user can add the mint, or the wallet can
                        // change, while recovery waits on the mint
                        const result = await CashuDevKit.recoverOnDemandMint(
                            mintUrl,
                            () =>
                                session === this.walletSession &&
                                this.onDemandMintUrls.includes(mintUrl) &&
                                !this.isApprovedMint(mintUrl)
                        );
                        if (session !== this.walletSession) return null;
                        if (!result) return null;

                        countAttempt(key);
                        if (result.removed) {
                            removedMint = true;
                            this.addedMintsCache.delete(key);
                        }
                        // Left in CDK with a balance. Anything else that
                        // kept the mint is tried again
                        if (result.removed || (result.balance ?? 0) > 0) {
                            this.sagaRecoveryDone.add(key);
                        }
                        return result.report;
                    }

                    const report = await CashuDevKit.recoverIncompleteSagas(
                        mintUrl
                    );
                    if (session !== this.walletSession) return null;
                    // An operation was in flight on the mint: try again on
                    // the next check, without using up an attempt
                    if (!report) return null;

                    countAttempt(key);
                    // CDK skips a saga it could not settle, which includes
                    // every saga when the mint is unreachable
                    if (report.failed === 0 && report.skipped === 0) {
                        this.sagaRecoveryDone.add(key);
                    }
                    return report;
                } catch (e) {
                    console.error(
                        `CashuStore: Saga recovery failed for ${mintUrl}:`,
                        e
                    );
                    if (session !== this.walletSession) return null;
                    countAttempt(key);
                    return null;
                }
            })
        );

        if (
            removedMint ||
            reports.some(
                (report) =>
                    report && (report.recovered > 0 || report.compensated > 0)
            )
        ) {
            // Finished melts and released or restored proofs only reach the
            // balance, activity and in-flight payments through CDK
            await this.syncCDKBalances(true);
            await this.reconcilePendingMelts();
            activityStore.getSortedActivity();
        }
    };

    /**
     * Re-checks every melt still in flight with its mint and settles the
     * wallet's record of it: one the mint has since paid becomes the payment
     * it turned out to be, one the mint settled without paying is dropped,
     * and one still pending is left for the next sweep.
     *
     * One pass runs at a time and a caller arriving during it waits for that
     * pass. Concurrent passes check the same quote at once: CDK fails all
     * but one with "Concurrent update detected", and a pass that dropped
     * the quote on that error deleted the payment another pass had just
     * recorded. A melt tracked after the pass started is left to the next
     * sweep, as its melt call still holds it.
     */
    public reconcilePendingMelts = (): Promise<void> => {
        if (!this.reconcileRun) {
            const run = this.reconcilePendingMeltsOnce().finally(() => {
                if (this.reconcileRun === run) this.reconcileRun = undefined;
            });
            this.reconcileRun = run;
        }
        return this.reconcileRun;
    };

    private isMeltTracked = (quote: string) =>
        this.pendingMelts.some((pending) => pending.quote === quote) &&
        !this.meltsInProgress.has(quote);

    @action
    private reconcilePendingMeltsOnce = async () => {
        if (!this.cdkInitialized || this.pendingMelts.length === 0) return;

        // Same removed-mint gate as checkPendingItems: checking a quote goes
        // through ensureMintAdded, which would re-add a removed mint
        const knownMints = new Set(
            this.mintUrls.map((url) => this.normalizeMintUrl(url))
        );
        const nowSeconds = Math.floor(Date.now() / 1000);
        let activityChanged = false;

        for (const melt of [...this.pendingMelts]) {
            if (!knownMints.has(this.normalizeMintUrl(melt.mintUrl))) continue;
            // Settled by its caller while earlier quotes were being checked,
            // or its melt call has not returned
            if (!this.isMeltTracked(melt.quote)) continue;

            let quote;
            try {
                quote = await this.checkMeltQuoteInTime(
                    melt.mintUrl,
                    melt.quote
                );
            } catch (e: any) {
                console.error(
                    `CashuStore: Error checking melt quote ${melt.quote}:`,
                    e
                );
                if (!this.isMeltTracked(melt.quote)) continue;
                // Another operation was updating the quote in CDK's store
                // at the same moment, or the mint did not answer in time.
                // Neither says anything about the payment, so try again on
                // the next sweep.
                const transient =
                    isMeltQuoteCheckTimeout(e) ||
                    String(e?.message || e || '')
                        .toLowerCase()
                        .includes('concurrent update');
                // CDK only asks the mint, and so only fails here, once no
                // melt saga holds the quote. Past its expiry such a quote
                // cannot settle any more, so stop asking and drop the
                // in-flight entry with it. An unexpired one is kept: the mint
                // being unreachable says nothing about the payment.
                if (!transient && melt.expiry && melt.expiry < nowSeconds) {
                    if (melt.source === 'payment') {
                        activityChanged =
                            (await this.dropInFlightPayment(melt.quote)) ||
                            activityChanged;
                    }
                    await this.untrackPendingMelt(melt.quote);
                }
                continue;
            }

            // The pay path may have settled the melt while the mint was
            // being asked
            if (!this.isMeltTracked(melt.quote)) continue;

            const outcome = meltQuoteOutcome(quote);
            if (outcome === 'inFlight') {
                // A melt interrupted by a crash or kill has no entry yet.
                // Show it as in flight rather than leave the balance
                // dropping with nothing in the activity list to explain it.
                if (
                    melt.source === 'payment' &&
                    !(this.payments || []).some(
                        (payment) =>
                            payment.meltResponse?.quote?.quote === melt.quote
                    )
                ) {
                    await this.recordInFlightPayment(melt);
                    activityChanged = true;
                }
                continue;
            }

            if (outcome === 'paid') {
                activityChanged =
                    (await this.recordSettledMelt(
                        melt,
                        quote?.payment_preimage || ''
                    )) || activityChanged;
            } else if (melt.source === 'payment') {
                activityChanged =
                    (await this.dropInFlightPayment(melt.quote)) ||
                    activityChanged;
            }

            await this.untrackPendingMelt(melt.quote);
            // The proofs a settled melt spent, or released back to the
            // wallet, only reach the balance through CDK
            await this.syncCDKBalances(true);
        }

        if (activityChanged) {
            activityStore.getSortedActivity();
        }
    };

    /**
     * Fire-and-forget sweep of pending invoices, unspent sent tokens and
     * unsettled melts. Deferred to idle time so the mint round trips do not
     * compete with startup work. Use checkSentTokensSpentStatus when you need
     * to await.
     */
    @action
    public checkPendingItems = async () => {
        runWhenIdle(async () => {
            // Not awaited: recovery asks the mint about every interrupted
            // operation, and the checks below must not wait for that
            this.recoverIncompleteSagas().catch((e) =>
                console.error('CashuStore: Saga recovery failed:', e)
            );

            // Skip items for mints that are no longer configured: polling
            // them goes through ensureMintAdded, which would re-add a
            // removed mint on the next boot
            const knownMints = new Set(
                this.mintUrls.map((url) => this.normalizeMintUrl(url))
            );

            // Check pending invoices
            const pendingInvoices = this.invoices?.filter(
                (invoice) =>
                    !invoice.isPaid &&
                    !invoice.isExpired &&
                    (!invoice.mintUrl ||
                        knownMints.has(this.normalizeMintUrl(invoice.mintUrl)))
            );
            if (pendingInvoices && pendingInvoices.length > 0) {
                for (const invoice of pendingInvoices) {
                    try {
                        await this.checkInvoicePaid(
                            invoice.quote,
                            invoice.mintUrl
                        );
                    } catch (e) {
                        console.error(
                            `CashuStore: Error checking invoice ${invoice.quote}:`,
                            e
                        );
                    }
                }
            }

            // Check unspent sent tokens, and refresh the activity list if
            // any were found spent
            await this.checkSentTokensSpentStatus();

            // Check melts the mint has not settled yet
            try {
                await this.reconcilePendingMelts();
            } catch (e) {
                console.error(
                    'CashuStore: Error reconciling pending melts:',
                    e
                );
            }
        });
    };

    /**
     * Check sent tokens spent status (awaitable, for use in views). Refreshes
     * the activity list when a token was found spent. Resolves to whether
     * any was.
     */
    @action
    public checkSentTokensSpentStatus = async (): Promise<boolean> => {
        // Same removed-mint gate as checkPendingItems: checkTokenSpent runs
        // ensureMintAdded, which would re-add a removed mint
        const knownMints = new Set(
            this.mintUrls.map((url) => this.normalizeMintUrl(url))
        );
        const unspentSentTokens = this.sentTokens?.filter(
            (token) =>
                !token.spent &&
                (!token.mint ||
                    knownMints.has(this.normalizeMintUrl(token.mint)))
        );

        let tokensUpdated = false;
        if (unspentSentTokens && unspentSentTokens.length > 0) {
            for (const token of unspentSentTokens) {
                try {
                    const isSpent = await this.checkTokenSpent(token);
                    if (isSpent) {
                        await this.markTokenSpent(token);
                        tokensUpdated = true;
                    }
                } catch (e) {
                    console.error(
                        `CashuStore: Error checking token from mint ${token.mint}:`,
                        e
                    );
                }
            }
        }

        if (tokensUpdated) {
            activityStore
                .refreshActivity()
                .catch((e) =>
                    console.error('CashuStore: Failed to refresh activity:', e)
                );
        }

        return tokensUpdated;
    };

    @action
    public initializeWallets = async () => {
        const start = new Date();
        const initRunId = ++this.initializeRunId;
        const clearInitializing = () => {
            if (this.initializeRunId === initRunId) {
                runInAction(() => {
                    this.loadingMsg = undefined;
                    this.initializing = false;
                });
            }
        };
        runInAction(() => {
            this.initializing = true;
            this.loadingMsg = localeString(
                'stores.CashuStore.initializingWallet'
            );
        });

        this.startConnectivityMonitoring();

        const lndDir = this.getNodeDir();
        this.walletNodeDir = lndDir;
        const session = this.walletSession;

        // Load app-specific data from local storage (activity, preferences, seed)
        const [
            storedMintUrls, // Only needed for migration to CDK
            storedselectedMintUrl,
            storedselectedMintUrls,
            storedInvoices,
            storedPayments,
            storedReceivedTokens,
            storedSentTokens,
            storedSeedVersion,
            storedSeedPhrase,
            storedSeed,
            storedRandomizeMintSelection,
            storedMultiMintSelectedUrls,
            storedNostrRestorePending
        ] = await Promise.all([
            Storage.getItem(`${lndDir}-cashu-mintUrls`),
            Storage.getItem(`${lndDir}-cashu-selectedMintUrl`),
            Storage.getItem(`${lndDir}-cashu-selectedMintUrls`),
            Storage.getItem(`${lndDir}-cashu-invoices`),
            Storage.getItem(`${lndDir}-cashu-payments`),
            Storage.getItem(`${lndDir}-cashu-received-tokens`),
            Storage.getItem(`${lndDir}-cashu-sent-tokens`),
            Storage.getItem(`${lndDir}-cashu-seed-version`),
            Storage.getItem(`${lndDir}-cashu-seed-phrase`),
            Storage.getItem(`${lndDir}-cashu-seed`),
            Storage.getItem(`${lndDir}-cashu-randomizeMintSelection`),
            Storage.getItem(`${lndDir}-cashu-multiMintSelectedUrls`),
            // Not caught, unlike getPendingRestoreMints: reading a failure
            // as "no restore owed" would let the next backup replace the
            // unread one. A throw stops initializeWallets before the seed
            // is loaded, so no backup can be published
            Storage.getItem(`${lndDir}-cashu-nostrMintRestorePending`)
        ]).catch((e) => {
            clearInitializing();
            throw e;
        });

        // The wallet changed while storage was read. Continuing would apply
        // this wallet's stored state and overwrite the next wallet's backup
        // guard
        if (this.walletChangedSince(session, lndDir)) {
            clearInitializing();
            return;
        }

        // The restore is owed while no mint list is stored, and after a
        // restore that reached no relay even if a mint was added or removed
        // since (both store the list). While it is owed, backups are held
        // back from here on, so none is published while CDK starts
        const restoreDue =
            !storedMintUrls || storedNostrRestorePending === 'true';
        let restoreOwed = restoreDue;
        this.nostrMintRestorePending = restoreOwed;

        // Parse app-specific stored data
        this.selectedMintUrl = storedselectedMintUrl || '';
        this.randomizeMintSelection = storedRandomizeMintSelection === 'true';
        this.selectedMintUrls = storedselectedMintUrls
            ? JSON.parse(storedselectedMintUrls)
            : this.selectedMintUrl
            ? [this.selectedMintUrl]
            : [];
        this.multiMintSelectedUrls = storedMultiMintSelectedUrls
            ? JSON.parse(storedMultiMintSelectedUrls)
            : this.selectedMintUrls.length > 0
            ? [...this.selectedMintUrls]
            : [];
        this.invoices = storedInvoices
            ? JSON.parse(storedInvoices).map(
                  (invoice: any) => new CashuInvoice(invoice)
              )
            : [];
        this.payments = storedPayments
            ? JSON.parse(storedPayments).map(
                  (payment: any) => new CashuPayment(payment)
              )
            : [];
        this.receivedTokens = storedReceivedTokens
            ? JSON.parse(storedReceivedTokens).map(
                  (token: any) => new CashuToken(token)
              )
            : [];
        this.sentTokens = storedSentTokens
            ? JSON.parse(storedSentTokens).map(
                  (token: any) => new CashuToken(token)
              )
            : [];

        // Load pending received tokens (offline receive queue)
        const storedPendingReceived = await Storage.getItem(
            `${lndDir}-cashu-offline-pending-tokens`
        );
        if (storedPendingReceived) {
            this.offlinePendingTokens = JSON.parse(storedPendingReceived).map(
                (token: any) => new CashuToken(token)
            );
            this.offlinePendingBalance = this.offlinePendingTokens.reduce(
                (sum, t) => sum + t.getAmount,
                0
            );
        }

        // Load melts the mint had not settled when the app last ran
        const storedPendingMelts = await Storage.getItem(
            `${lndDir}-cashu-pending-melts`
        );
        this.pendingMelts = storedPendingMelts
            ? JSON.parse(storedPendingMelts)
            : [];

        // Load spent pending tokens (rugged tokens awaiting user review)
        const storedSpentPending = await Storage.getItem(
            `${lndDir}-cashu-offline-spent-tokens`
        );
        if (storedSpentPending) {
            this.offlineSpentTokens = JSON.parse(storedSpentPending).map(
                (token: any) => new CashuToken(token)
            );
        }

        this.seedVersion = storedSeedVersion ? storedSeedVersion : undefined;
        this.seedPhrase = storedSeedPhrase
            ? JSON.parse(storedSeedPhrase)
            : undefined;
        this.seed = storedSeed
            ? Base64Utils.base64ToBytes(storedSeed)
            : undefined;

        // Restore persisted Nostr backup timestamp
        const storedNostrBackupTimestamp = await Storage.getItem(
            `${lndDir}-cashu-nostrMintBackupTimestamp`
        );
        this.nostrMintBackupTimestamp = storedNostrBackupTimestamp
            ? Number(storedNostrBackupTimestamp)
            : undefined;

        // Run Cashu specific migrations before CDK init
        await MigrationsUtils.migrateCashuSeedVersion(this);

        // Load or capture the original seed version so we know how to derive
        // the P2PK key for v1 users even after CDK overwrites seedVersion.
        // Only relevant for embedded-lnd nodes which had the aezeed-to-BIP39
        // seed format transition (v1 → v2-bip39).
        if (this.settingsStore.implementation === 'embedded-lnd') {
            const storedOriginalSeedVersion = await Storage.getItem(
                `${lndDir}-cashu-original-seed-version`
            );
            if (storedOriginalSeedVersion) {
                this.originalSeedVersion = storedOriginalSeedVersion;
            } else if (this.seedVersion) {
                this.originalSeedVersion = this.seedVersion;
                await Storage.setItem(
                    `${lndDir}-cashu-original-seed-version`,
                    this.seedVersion
                );
            }
        }

        // Mints whose interrupted restore is retried after startup
        const retryRestoreMints: string[] = [];
        // Mints skipped before addMint (e.g. pending marker write failed)
        // so they stay in stored mintUrls and remain eligible on next start
        const deferredRestoreMints: string[] = [];

        // Initialize CDK and use it as the source of truth for mints/balances
        if (CashuDevKit.isAvailable()) {
            try {
                const cdkInitialized = await this.initializeCDK();
                // The wallet changed while initializeCDK waited for
                // receives. The rest of this run, or the fallback below,
                // would add this wallet's mints to the next wallet's CDK
                // database and write under the next wallet's node dir
                if (this.walletChangedSince(session, lndDir)) {
                    clearInitializing();
                    return;
                }
                if (!cdkInitialized) {
                    throw new Error('CDK wallet initialization returned false');
                }
                console.log('CDK initialized during wallet startup');

                let localMintUrls = storedMintUrls
                    ? JSON.parse(storedMintUrls)
                    : [];

                // Restore the mint list from the Nostr backup when it is
                // owed (restoreDue): no mint list is stored (fresh install
                // or recovery), or an earlier restore reached no relay. A
                // stored empty list alone does not count: it means the user
                // removed every mint, and restoring would resurrect the
                // removed mints from a relay that never received the empty
                // backup that removeMint publishes. With no seed,
                // nostrRestoreMints returns null without asking the relays,
                // which is handled as a relay answering with no backup, so
                // the pending key is removed
                if (restoreDue) {
                    // Backups stay held back after the relays answer, until
                    // the restored mints are in this.mintUrls below
                    try {
                        const nostrMints = await this.nostrRestoreMints();
                        if (nostrMints && nostrMints.length > 0) {
                            // Keep the mints added while no relay could be
                            // reached
                            const storedKeys = new Set(
                                localMintUrls.map(this.mintUrlKey)
                            );
                            localMintUrls = [
                                ...localMintUrls,
                                ...nostrMints.filter(
                                    (url) =>
                                        !storedKeys.has(this.mintUrlKey(url))
                                )
                            ];
                            console.log(
                                `Restored ${nostrMints.length} mint(s) from Nostr backup`
                            );
                            // Persist so we don't re-fetch next time
                            const written = await Storage.setItem(
                                `${lndDir}-cashu-mintUrls`,
                                JSON.stringify(localMintUrls)
                            );
                            if (!written) {
                                throw new Error(
                                    'Failed to store restored Nostr mint list'
                                );
                            }
                        }
                        // Cleared after the list is stored: a crash in
                        // between, or a failed clear, asks the relays again
                        // at the next start
                        if (storedNostrRestorePending) {
                            await this.setNostrRestorePending(lndDir, false);
                        }
                        restoreOwed = false;
                    } catch (e) {
                        console.warn('Failed to restore mints from Nostr:', e);
                        if (!storedNostrRestorePending) {
                            // On failure the list stays unset below, which
                            // also makes the next start ask, and
                            // storeMintUrls tries the key again before it
                            // stores a list
                            await this.setNostrRestorePending(
                                lndDir,
                                true
                            ).catch((err) =>
                                console.warn(
                                    'Failed to record the Nostr mint restore state:',
                                    err
                                )
                            );
                        }
                    }
                    // The wallet changed while the relays were asked. The
                    // list and the pending key above went to this wallet's
                    // node dir; the rest of this run would add this
                    // wallet's mints to the next wallet's CDK database and
                    // set the next wallet's mint list and backup state
                    if (this.walletChangedSince(session, lndDir)) {
                        clearInitializing();
                        return;
                    }
                }

                const localNorm = new Set(
                    localMintUrls.map((u: string) => this.normalizeMintUrl(u))
                );
                const cdkMintUrls: string[] =
                    (await CashuDevKit.getMintUrls()) || [];
                // Not removed here: recoverIncompleteSagas removes each
                // once its interrupted operations are settled and it holds
                // no balance
                this.onDemandMintUrls = cdkMintUrls.filter(
                    (cdkKey) => !localNorm.has(this.normalizeMintUrl(cdkKey))
                );
                const isCurrent = () =>
                    !this.walletChangedSince(session, lndDir);
                if (!isCurrent()) {
                    clearInitializing();
                    return;
                }

                const pendingRestoreMints = await this.getPendingRestoreMints(
                    lndDir
                );
                if (!isCurrent()) {
                    clearInitializing();
                    return;
                }

                for (const mintUrl of localMintUrls) {
                    const inCdk = cdkMintUrls.some(
                        (k) =>
                            this.normalizeMintUrl(k) ===
                            this.normalizeMintUrl(mintUrl)
                    );
                    if (!inCdk) {
                        // Restore any existing funds for this mint
                        const added = await this.addMintAndRestore(
                            mintUrl,
                            lndDir,
                            isCurrent
                        );
                        if (!isCurrent()) {
                            clearInitializing();
                            return;
                        }
                        if (!added) {
                            deferredRestoreMints.push(mintUrl);
                        }
                    } else if (
                        pendingRestoreMints.includes(
                            this.normalizeMintUrl(mintUrl)
                        )
                    ) {
                        // CDK keeps a mint whose restore was interrupted;
                        // retry it after startup
                        retryRestoreMints.push(mintUrl);
                    }
                }
                // The wallet changed while mints were added or restored.
                // The rest of this run would set the next wallet's mint
                // list and backup state from its CDK database, and store
                // that list as this wallet's. The mints left unrestored are
                // in this wallet's stored list or pending restores, so its
                // next start picks them up
                if (!isCurrent()) {
                    clearInitializing();
                    return;
                }

                // Get mint URLs from CDK (source of truth) and populate
                // cache. The on-demand mints still in CDK stay out of the
                // list
                const cdkMints = await this.approvedCdkMintUrls(localMintUrls);
                runInAction(() => {
                    this.mintUrls = cdkMints;
                });
                // The list a backup publishes now includes the restored
                // mints. Backups stay held back if no relay could be reached
                this.nostrMintRestorePending = restoreOwed;
                this.mintUrls.forEach((url) =>
                    this.addedMintsCache.add(this.normalizeMintUrl(url))
                );

                // One-time v1 legacy restore for mints already in CDK
                // (handles users who ran a previous CDK build that deleted
                // local proofs before this fix was applied)
                if (this.originalSeedVersion === 'v1' && !this.isOffline) {
                    const v1RestoreDone = await Storage.getItem(
                        `${lndDir}-cashu-v1-restore-done`
                    );
                    if (!v1RestoreDone) {
                        for (const mintUrl of this.mintUrls) {
                            // Only scan mints that had proofs (counter > 0)
                            const walletId = `${lndDir}==${mintUrl}`;
                            const counter = await Storage.getItem(
                                `${walletId}-counter`
                            );
                            if (!counter || parseInt(counter, 10) <= 0) {
                                continue;
                            }
                            try {
                                runInAction(() => {
                                    this.loadingMsg = localeString(
                                        'stores.CashuStore.restoringV1Funds'
                                    );
                                });
                                const v1Restored = await this.restoreV1Proofs(
                                    mintUrl
                                );
                                if (v1Restored > 0) {
                                    await this.syncCDKBalances();
                                    if (__DEV__) {
                                        console.log(
                                            `CDK: v1 restore recovered ${v1Restored} sats from ${mintUrl}`
                                        );
                                    }
                                }
                            } catch (e) {
                                console.warn(
                                    `CDK: v1 restore failed for ${mintUrl}:`,
                                    e
                                );
                            }
                        }
                        await Storage.setItem(
                            `${lndDir}-cashu-v1-restore-done`,
                            'true'
                        );
                    }
                }

                // Initialize wallet UI state for each mint
                await Promise.all(
                    this.mintUrls.map((mintUrl) =>
                        this.initializeWallet(mintUrl)
                    )
                );

                // Sync balances from CDK
                await this.syncCDKBalances(true); // Include transactions on init

                // Enrich tokens with proofs if missing (migration for old tokens)
                await this.enrichTokensWithProofs();

                // The wallet changed while the mints were initialized,
                // synced, or enriched. reset() clears mintUrls and
                // nostrMintRestorePending, so continuing would write an
                // empty or next-wallet list under this wallet's key and
                // mutate the next wallet's state
                if (this.walletChangedSince(session, lndDir)) {
                    clearInitializing();
                    return;
                }

                // Keep the list unset while the restore is still owed: if
                // the pending key could not be stored, an unset list is
                // what makes the next start ask the relays again. Keep mints
                // whose initial restore was deferred so the next startup
                // still sees them as not in CDK and retries recovery.
                if (!this.nostrMintRestorePending) {
                    const persistedMints = [...this.mintUrls];
                    const persistedNorm = new Set(
                        persistedMints.map((u) => this.normalizeMintUrl(u))
                    );
                    for (const mintUrl of deferredRestoreMints) {
                        if (
                            !persistedNorm.has(this.normalizeMintUrl(mintUrl))
                        ) {
                            persistedMints.push(mintUrl);
                        }
                    }
                    await Storage.setItem(
                        `${lndDir}-cashu-mintUrls`,
                        JSON.stringify(persistedMints)
                    );
                }
                await Storage.removeItem(`${lndDir}-cashu-totalBalanceSats`);

                // Clean up legacy per-wallet storage keys (now handled by CDK)
                let proofsMigrated = false;
                for (const mintUrl of this.mintUrls) {
                    const walletId = `${lndDir}==${mintUrl}`;

                    // Migrate locally stored proofs into CDK before deleting
                    const storedProofsJson = await Storage.getItem(
                        `${walletId}-proofs`
                    );
                    if (storedProofsJson) {
                        try {
                            const proofs = JSON.parse(storedProofsJson);
                            if (proofs && proofs.length > 0) {
                                const tokenJson = JSON.stringify({
                                    token: [{ mint: mintUrl, proofs }]
                                });
                                const encoded =
                                    'cashuA' +
                                    Buffer.from(tokenJson).toString('base64');
                                await CashuDevKit.receive(encoded);
                                proofsMigrated = true;
                                if (__DEV__) {
                                    console.log(
                                        `CDK: Migrated ${proofs.length} stored proofs for ${mintUrl}`
                                    );
                                }
                            }
                        } catch (migrateErr) {
                            console.warn(
                                `CDK: Failed to migrate proofs for ${mintUrl}, keeping in storage:`,
                                migrateErr
                            );
                            // Don't delete proofs if migration failed
                            await Storage.removeItem(`${walletId}-mintInfo`);
                            await Storage.removeItem(`${walletId}-balance`);
                            continue;
                        }
                    }

                    // Remove keys that CDK now manages internally
                    await Storage.removeItem(`${walletId}-mintInfo`);
                    await Storage.removeItem(`${walletId}-proofs`);
                    await Storage.removeItem(`${walletId}-balance`);
                    // Keep -counter for legacy restore tool
                    // Keep -pubkey for display purposes
                }

                // Only re-sync balances if proofs were actually
                // migrated from local storage into CDK during cleanup above
                if (proofsMigrated) {
                    await this.syncCDKBalances(true);
                    await this.enrichTokensWithProofs();
                }

                // Clean up legacy seed bytes if we have a valid seed phrase
                // (seed bytes were used by old cashu-ts, CDK uses mnemonic directly)
                if (this.seedPhrase && this.seedPhrase.length > 0) {
                    await Storage.removeItem(`${lndDir}-cashu-seed`);
                }
            } catch (e) {
                console.warn('CDK initialization failed:', e);
                if (this.walletChangedSince(session, lndDir)) {
                    clearInitializing();
                    return;
                }
                // A failure after the relays answered must not hold back
                // backups for the rest of the session
                this.nostrMintRestorePending = restoreOwed;
                // Fallback: use local storage mint URLs if CDK fails
                const fallbackMints = storedMintUrls
                    ? JSON.parse(storedMintUrls)
                    : [];
                runInAction(() => {
                    this.mintUrls = fallbackMints;
                });
                await Promise.all(
                    this.mintUrls.map((mintUrl) =>
                        this.initializeWallet(mintUrl)
                    )
                );
            }
        } else {
            // CDK not available - use local storage (should not happen in production)
            console.warn('CDK not available, using local storage');
            const fallbackMints = storedMintUrls
                ? JSON.parse(storedMintUrls)
                : [];
            runInAction(() => {
                this.mintUrls = fallbackMints;
            });
            await Promise.all(
                this.mintUrls.map((mintUrl) => this.initializeWallet(mintUrl))
            );
        }

        // Ensure selected mint is valid
        if (
            this.selectedMintUrl &&
            !this.mintUrls.includes(this.selectedMintUrl)
        ) {
            this.selectedMintUrl = this.mintUrls[0] || '';
            await Storage.setItem(
                `${lndDir}-cashu-selectedMintUrl`,
                this.selectedMintUrl
            );
        }

        // Auto-select first mint if none is selected (e.g. after Nostr restore)
        if (!this.selectedMintUrl && this.mintUrls.length > 0) {
            this.selectedMintUrl = this.mintUrls[0];
            await Storage.setItem(
                `${lndDir}-cashu-selectedMintUrl`,
                this.selectedMintUrl
            );
        }

        const selectedMintUrls = (this.selectedMintUrls || []).filter((mint) =>
            this.mintUrls.includes(mint)
        );

        this.selectedMintUrls =
            selectedMintUrls.length > 0
                ? selectedMintUrls
                : this.selectedMintUrl
                ? [this.selectedMintUrl]
                : this.mintUrls[0]
                ? [this.mintUrls[0]]
                : [];

        await Storage.setItem(
            `${lndDir}-cashu-selectedMintUrls`,
            JSON.stringify(this.selectedMintUrls)
        );

        // Clean up multi-mint selection to only include valid mints
        const validMultiMint = (this.multiMintSelectedUrls || []).filter(
            (mint) => this.mintUrls.includes(mint)
        );
        this.multiMintSelectedUrls = validMultiMint;
        await Storage.setItem(
            `${lndDir}-cashu-multiMintSelectedUrls`,
            JSON.stringify(this.multiMintSelectedUrls)
        );

        clearInitializing();

        // Auto-add initial mints from onboarding
        try {
            const settings = this.settingsStore.settings;
            const initialMintUrls = settings?.ecash?.initialMintUrls;
            if (
                initialMintUrls &&
                initialMintUrls.length > 0 &&
                this.mintUrls.length === 0 &&
                deferredRestoreMints.length === 0 &&
                // Same fresh-state discriminator as the Nostr restore above:
                // a stored empty list means the user removed every mint, so
                // onboarding mints must not come back
                !storedMintUrls &&
                // and not over a backup that could not be read yet
                !this.nostrMintRestorePending
            ) {
                console.log(
                    'Adding initial mints from onboarding:',
                    initialMintUrls
                );
                for (const mintUrl of initialMintUrls) {
                    try {
                        await this.addMint(mintUrl);
                    } catch (e) {
                        console.error(
                            `Failed to add initial mint ${mintUrl}:`,
                            e
                        );
                    }
                }
                // Clear initialMintUrls from settings. `settings` was read
                // before the addMint calls above, so merge into the ecash
                // group as it is when the write runs.
                await this.settingsStore.updateSettingsGroup('ecash', {
                    initialMintUrls: undefined
                });
            }
        } catch (e) {
            console.error('Error adding initial mints:', e);
        }

        // Fetch mint info in background after initialization (skip when offline)
        if (!this.isOffline) {
            Promise.all(
                this.mintUrls.map((mintUrl) => this.fetchMintInfo(mintUrl))
            ).catch((e) =>
                console.error('CDK: Background mint info fetch failed:', e)
            );
        }

        // Check status of pending items after initialization (skip when offline)
        if (!this.isOffline) {
            if (
                retryRestoreMints.length > 0 &&
                !this.walletChangedSince(session, lndDir)
            ) {
                this.startPendingRestoreRetry(
                    retryRestoreMints,
                    session,
                    lndDir
                );
            }
            this.checkPendingItems();
            // Sweep any pending received tokens that were queued while offline
            if (this.offlinePendingTokens.length > 0) {
                this.sweepOfflinePendingTokens();
            }
        }

        const completionTime =
            (new Date().getTime() - start.getTime()) / 1000 + 's';
        console.log('Cashu start-up time:', completionTime);
    };

    /**
     * Derive a P2PK pubkey from the Cashu seed.
     * Uses the original cashu-ts derivation: seed[0:32] → schnorr pubkey
     */
    private deriveCashuPubkey = (): string | null => {
        const privkey = this.getSeedString();
        if (!privkey) {
            console.warn('Cannot derive pubkey: no seed available');
            return null;
        }
        return '02' + bytesToHex(schnorr.getPublicKey(hexToBytes(privkey)));
    };

    /**
     * Derive the P2PK secret key from the Cashu seed.
     * Uses the original cashu-ts derivation: seed[0:32] bytes → base64 → hex
     * This key is used to sign when minting from P2PK-locked quotes
     */
    public deriveCashuSecretKey = (): string | null => {
        const privkey = this.getSeedString();
        if (!privkey) {
            console.warn('Cannot derive secret key: no seed available');
            return null;
        }
        return privkey;
    };

    @action
    public initializeWallet = async (mintUrl: string): Promise<Wallet> => {
        if (__DEV__) {
            console.log('initializing wallet for URL', mintUrl);
        }

        const walletId = `${this.getNodeDir()}==${mintUrl}`;

        // Load stored pubkey or derive from seed
        let pubkey = await Storage.getItem(`${walletId}-pubkey`);

        if (!pubkey) {
            // Derive pubkey from mnemonic if not stored
            const derivedPubkey = this.deriveCashuPubkey();
            if (derivedPubkey) {
                pubkey = derivedPubkey;
                // Store for future use
                await Storage.setItem(`${walletId}-pubkey`, pubkey);
                if (__DEV__) {
                    console.log('Derived and stored Cashu pubkey for', mintUrl);
                }
            } else {
                pubkey = '';
                console.warn('Could not derive pubkey for', mintUrl);
            }
        }

        runInAction(() => {
            this.cashuWallets[mintUrl] = {
                walletId,
                pubkey,
                errorConnecting: false
            };
        });

        return this.cashuWallets[mintUrl];
    };

    @action
    public createInvoice = async ({
        memo,
        value,
        lnurl
    }: {
        memo: string;
        value: string;
        lnurl?: LNURLWithdrawParams;
    }) => {
        const requestId = ++this.createInvoiceRequestId;
        const isCurrent = () => requestId === this.createInvoiceRequestId;
        this.invoice = undefined;
        this.creatingInvoice = true;
        this.creatingInvoiceError = false;
        this.error_msg = undefined;

        try {
            if (!this.isProperlyConfigured()) {
                throw new Error(
                    localeString('stores.CashuStore.notProperlyConfigured')
                );
            }

            // Never fetch a withdraw callback that would reach internal
            // infrastructure or leak in cleartext (SSRF-by-callback). Refuse
            // before requesting a mint quote, so the user is not left holding
            // an invoice the service will never pay.
            if (lnurl && !isLnurlCallbackAllowed(lnurl.callback).ok) {
                throw new Error(localeString('utils.lnurl.unsafeCallback'));
            }

            // Pick mint: random if enabled, otherwise selected
            const mintUrl = this.randomizeMintSelection
                ? this.getRandomMintUrl()
                : this.selectedMintUrl;

            // Create mint quote via CDK
            const cdkQuote = await this.createMintQuoteCDK(
                mintUrl,
                value ? Number(value) : 0,
                memo
            );
            const mintQuote = {
                quote: cdkQuote.id,
                request: cdkQuote.request,
                state: cdkQuote.state,
                expiry: cdkQuote.expiry
            };

            let invoice: any;
            if (mintQuote) {
                if (isCurrent()) this.quoteId = mintQuote.quote;

                // decode bolt11 for metadata
                let decoded;
                try {
                    decoded = Bolt11Utils.decode(mintQuote.request);
                } catch (e) {
                    if (__DEV__) {
                        console.log(
                            'error decoding Cashu bolt11',
                            mintQuote.request
                        );
                    }
                }

                invoice = new CashuInvoice({
                    ...mintQuote,
                    decoded,
                    mintUrl
                });
                this.invoices?.push(invoice);
                await Storage.setItem(
                    `${this.getNodeDir()}-cashu-invoices`,
                    this.invoices
                );
            }

            // The quote is kept in this.invoices above, but a newer request
            // or clearInvoice owns the invoice state and any LNURL withdraw.
            // The caller still gets its own invoice: NWC make_invoice
            // requests are not queued and answer with this result.
            if (!isCurrent()) {
                return { paymentRequest: invoice?.getPaymentRequest };
            }

            runInAction(() => {
                this.invoice = invoice?.getPaymentRequest;
                this.lastInvoiceMintUrl = mintUrl;
                this.creatingInvoice = false;
            });

            if (lnurl) {
                const u = url.parse(lnurl.callback);
                const qs = querystring.parse(u.query);
                qs.k1 = lnurl.k1;
                qs.pr = invoice.getPaymentRequest;
                u.search = querystring.stringify(qs);
                u.query = querystring.stringify(qs);

                fetchLnurlUrl(url.format(u))
                    .then((response: any) => {
                        try {
                            const data = response.json();
                            return data;
                        } catch (err) {
                            return {
                                status: 'ERROR',
                                reason: response.text()
                            };
                        }
                    })
                    .catch((err: any) => ({
                        status: 'ERROR',
                        reason: err.message
                    }))
                    .then((data: any) => {
                        if (data.status === 'ERROR') {
                            Alert.alert(
                                `[error] ${u.hostname} says:`,
                                data.reason,
                                [
                                    {
                                        text: localeString('general.error'),
                                        onPress: () => void 0
                                    }
                                ],
                                { cancelable: false }
                            );
                        }
                    });
            }

            return {
                // rHash: invoice.getFormattedRhash,
                paymentRequest: invoice.getPaymentRequest
            };
        } catch (e: any) {
            if (__DEV__) {
                console.log('Cashu createInvoice err', e);
            }
            if (!isCurrent()) return;
            const error_msg = cashuErrorForDisplay(e) || 'Unknown error';
            runInAction(() => {
                this.creatingInvoiceError = true;
                this.creatingInvoice = false;
                this.error_msg = `${localeString(
                    'stores.InvoicesStore.errorCreatingInvoice'
                )}: ${error_msg}`;
            });
        }
    };

    @action
    public setWatchedInvoicePaid = (amount?: string | number) => {
        this.watchedInvoicePaid = true;
        if (amount) this.watchedInvoicePaidAmt = amount;
    };

    @action
    public checkInvoicePaid = async (
        quoteId?: string,
        quoteMintUrl?: string,
        lockedQuote?: boolean,
        skipMintCheck?: boolean
    ) => {
        const mintUrl = quoteMintUrl || this.selectedMintUrl;

        if (__DEV__) {
            console.log('checkInvoicePaid called with:', {
                quoteId,
                quoteMintUrl,
                mintUrl,
                lockedQuote,
                skipMintCheck
            });
        }

        if (!this.isProperlyConfigured()) {
            throw new Error(
                localeString('stores.CashuStore.notProperlyConfigured')
            );
        }

        const invoiceQuoteId: string = quoteId || this.quoteId || '';

        if (__DEV__) {
            console.log('checkInvoicePaid invoiceQuoteId:', invoiceQuoteId);
        }

        // Check and mint via CDK
        const result = await this.checkAndMintCDK(
            mintUrl,
            invoiceQuoteId,
            lockedQuote
        );

        if (__DEV__) {
            console.log('checkAndMintCDK result:', result);
        }

        if (result.isPaid) {
            // CDK handles storage internally, just update local state
            await this.syncCDKBalances(true); // Include transactions for activity

            let updatedInvoice: CashuInvoice | undefined;

            // If we have quote info, create invoice record
            if (result.quote) {
                const cdkQuote = result.quote;
                let decoded;
                try {
                    decoded = Bolt11Utils.decode(cdkQuote.request);
                } catch (e) {
                    if (__DEV__) {
                        console.log(
                            'error decoding Cashu bolt11',
                            cdkQuote.request
                        );
                    }
                }

                updatedInvoice = new CashuInvoice({
                    quote: cdkQuote.id,
                    request: cdkQuote.request,
                    state: 'PAID',
                    paid: true,
                    expiry: cdkQuote.expiry,
                    decoded,
                    mintUrl
                });

                // Update or add the invoice in the store
                runInAction(() => {
                    const invoiceIndex = this.invoices?.findIndex(
                        (item) => item.quote === invoiceQuoteId
                    );
                    if (invoiceIndex !== undefined && invoiceIndex > -1) {
                        this.invoices!![invoiceIndex] = updatedInvoice!;
                    } else {
                        this.invoices?.push(updatedInvoice!);
                    }
                });

                await Storage.setItem(
                    `${this.getNodeDir()}-cashu-invoices`,
                    this.invoices
                );

                activityStore.getSortedActivity();
            }

            if (!skipMintCheck) {
                this.checkAndSweepMints(mintUrl);
            }

            return {
                isPaid: true,
                minted: !!result.minted,
                amtSat: result.amount,
                paymentRequest: this.invoice || '',
                updatedInvoice
            };
        }

        // Return quote state info for better error messages
        return {
            isPaid: false,
            quoteState: result.quote?.state,
            isLegacy: result.isLegacy
        };
    };

    @action
    public restoreMintProofs = async (mintUrl: string) => {
        if (!this.cdkInitialized) {
            console.error('CDK not initialized, cannot restore proofs');
            return null;
        }

        try {
            this.restorationProgress = 0;
            if (__DEV__) {
                console.log(
                    RESTORE_PROOFS_EVENT_NAME,
                    `CDK: Starting restore for mint: "${mintUrl}"`
                );
            }

            const restoredAmount = await this.restoreCDK(mintUrl);

            this.restorationProgress = 100;
            if (__DEV__) {
                console.log(
                    RESTORE_PROOFS_EVENT_NAME,
                    `CDK: Restored ${restoredAmount} sats`
                );
            }

            this.restorationProgress = undefined;
            this.restorationKeyset = undefined;
            return true;
        } catch (error: any) {
            console.error('CDK restore error:', error);
            if (__DEV__) {
                console.log(
                    RESTORE_PROOFS_EVENT_NAME,
                    `CDK Error: ${error.message}`
                );
            }
            this.restorationProgress = undefined;
            this.restorationKeyset = undefined;
            return null;
        }
    };

    // Decodes an invoice and quotes its melt. Keeps nothing in the store:
    // the plan belongs to the caller, so the send screens, links and the
    // NWC service can't replace each other's invoice or quotes. Never
    // rejects: what went wrong is in the plan's error
    public getPayReq = async (
        bolt11Invoice: string
    ): Promise<CashuPaymentPlan> => {
        if (__DEV__) {
            console.log('getPayReq: Starting', {
                bolt11Invoice: bolt11Invoice?.substring(0, 20)
            });
        }

        const plan: CashuPaymentPlan = {
            paymentRequest: bolt11Invoice,
            meltQuotes: [],
            multiMint: false,
            plannerSkips: [],
            mintBalance: 0,
            amount: 0
        };

        try {
            if (__DEV__) {
                console.log('getPayReq: Checking isProperlyConfigured');
            }
            if (!this.isProperlyConfigured()) {
                throw new Error(
                    localeString('stores.CashuStore.notProperlyConfigured')
                );
            }
            if (__DEV__) {
                console.log('getPayReq: isProperlyConfigured passed');
            }

            if (__DEV__) {
                console.log('getPayReq: Decoding bolt11');
            }
            const data = await new Promise((resolve, reject) => {
                try {
                    resolve(Bolt11Utils.decode(bolt11Invoice || ''));
                } catch (err) {
                    reject(err);
                }
            });
            if (__DEV__) {
                console.log('getPayReq: bolt11 decoded');
            }

            const payReq = new Invoice(data);
            // Set payReq early so the view can render invoice details
            // even if melt quote preparation fails
            plan.payReq = payReq;

            // don't request melt quotes for an expired invoice: it can't
            // be paid, and the quote requests would needlessly disclose
            // the invoice to the mint(s)
            if (payReq.isExpiredNow()) {
                return plan;
            }

            // Mints know nothing of each other's payments: quoted again
            // while it is being paid, the invoice would be planned on the
            // mints that still have funds and could be paid twice
            if (this.paymentHashesInFlight.has(payReq.payment_hash)) {
                plan.error = localeString('stores.CashuStore.pending');
                return plan;
            }
            if (this.hasUnsettledPayment(bolt11Invoice)) {
                plan.error = localeString('stores.CashuStore.paymentInFlight');
                return plan;
            }

            const rawPaymentAmt = payReq.getRequestAmount
                ? payReq.getRequestAmount
                : 0;

            const isMultiMint =
                !!this.settingsStore.settings?.ecash?.enableMultiMint &&
                Array.isArray(this.multiMintSelectedUrls) &&
                this.multiMintSelectedUrls.length > 1;
            const singleSelectedMintUrl =
                !!this.settingsStore.settings?.ecash?.enableMultiMint &&
                Array.isArray(this.multiMintSelectedUrls) &&
                this.multiMintSelectedUrls.length === 1
                    ? this.multiMintSelectedUrls[0]
                    : undefined;
            const activeMintUrl = singleSelectedMintUrl || this.selectedMintUrl;
            plan.multiMint = isMultiMint;

            const normalizedMultiMintPaymentAmt =
                this.normalizeMultimintPaymentAmount(rawPaymentAmt);

            if (
                isMultiMint &&
                rawPaymentAmt > 0 &&
                normalizedMultiMintPaymentAmt === undefined
            ) {
                throw new Error(
                    localeString(
                        'stores.CashuStore.invalidMultimintPaymentAmount'
                    )
                );
            }

            const paymentAmt = isMultiMint
                ? normalizedMultiMintPaymentAmt || 0
                : rawPaymentAmt;

            let singleMeltQuote: CashuPaymentPlan['meltQuote'];
            let multiMintMeltQuotes: CashuPaymentPlan['meltQuotes'] = [];
            let computedPayReqError: string | undefined;

            // Left undefined (rather than 0) in the no-amount branch below so
            // the fee row doesn't render "0 sats" for an invoice that can't
            // be paid; every branch here assigns it before use.
            let totalFeeEstimate: number | undefined;
            let mintBalanceChecked = 0;
            let amountChecked = 0;

            if (rawPaymentAmt <= 0) {
                // Zeus doesn't yet wire up CDK's amountless-melt option
                // (MeltOptions.Amountless) from the JS side, so a no-amount
                // invoice can't be melted here today. Surface that up front
                // instead of round-tripping to the mint for a melt quote
                // request that would fail the same way.
                computedPayReqError = localeString(
                    'stores.CashuStore.noAmountInvoiceNotSupported'
                );
            } else if (isMultiMint) {
                if (paymentAmt > 0) {
                    if (__DEV__) {
                        console.log(
                            'getPayReq: preparing multi-mint melt quotes'
                        );
                    }

                    const preparedQuotes =
                        await this.prepareMultiMintMeltQuotesCDK({
                            invoice: bolt11Invoice,
                            amountToPay: paymentAmt,
                            plannerSkips: plan.plannerSkips
                        });
                    multiMintMeltQuotes = preparedQuotes;

                    const totalAllocated = preparedQuotes.reduce(
                        (sum, { meltQuote }) =>
                            sum + (Number(meltQuote.amount) || 0),
                        0
                    );

                    if (!preparedQuotes.length || totalAllocated < paymentAmt) {
                        computedPayReqError = this.notEnoughFundsMessage(
                            plan.plannerSkips
                        );
                    }

                    totalFeeEstimate = preparedQuotes.reduce(
                        (sum, { meltQuote }) =>
                            sum + (Number(meltQuote.fee_reserve) || 0),
                        0
                    );
                    // The planner stops once the invoice is covered, so the
                    // plan can leave out mints that would pay the donation
                    mintBalanceChecked = this.multiMintSpendableBalance(
                        preparedQuotes.map(({ mintUrl }) => mintUrl)
                    );
                    amountChecked = paymentAmt;
                } else {
                    totalFeeEstimate = 0;
                }
            } else {
                if (__DEV__) {
                    console.log('getPayReq: About to call createMeltQuoteCDK');
                }

                const cdkQuote = await this.createMeltQuoteCDK(
                    activeMintUrl,
                    bolt11Invoice
                );

                if (__DEV__) {
                    console.log(
                        'getPayReq: createMeltQuoteCDK completed',
                        cdkQuote
                    );
                }

                singleMeltQuote = {
                    quote: cdkQuote.id,
                    amount: cdkQuote.amount,
                    fee_reserve: cdkQuote.fee_reserve,
                    state: cdkQuote.state as any,
                    expiry: cdkQuote.expiry,
                    payment_preimage: cdkQuote.payment_preimage
                };

                const mintBalance = Number(
                    this.mintBalances[activeMintUrl] ||
                        this.mintBalances[
                            this.normalizeMintUrl(activeMintUrl)
                        ] ||
                        0
                );
                const totalNeeded =
                    (Number(singleMeltQuote.amount) || 0) +
                    (Number(singleMeltQuote.fee_reserve) || 0);

                computedPayReqError =
                    mintBalance < totalNeeded
                        ? localeString('stores.CashuStore.notEnoughFunds')
                        : undefined;

                totalFeeEstimate = Number(singleMeltQuote.fee_reserve) || 0;
                mintBalanceChecked = mintBalance;
                amountChecked = Number(singleMeltQuote.amount) || 0;
            }

            plan.meltQuote = singleMeltQuote;
            plan.mintUrl = singleMeltQuote ? activeMintUrl : undefined;
            plan.meltQuotes = multiMintMeltQuotes;
            plan.feeEstimate = totalFeeEstimate;
            plan.error = computedPayReqError;
            plan.mintBalance = mintBalanceChecked;
            plan.amount = amountChecked;
        } catch (e: any) {
            if (__DEV__) {
                console.log('getPayReq: Error caught', e?.message || e);
            }
            plan.error = errorToUserFriendly(e);
        }
        return plan;
    };

    private setInFlightPayment = (
        payment: CashuPayment,
        isDonationPayment: boolean
    ) => {
        if (isDonationPayment) return;
        runInAction(() => {
            this.inFlightPayment = payment;
        });
    };

    @action
    public payLnInvoiceFromEcash = async ({
        amount,
        plan,
        isDonationPayment = false,
        onProgress
    }: {
        amount?: string;
        // What getPayReq prepared for the invoice the caller reviewed or
        // validated: its invoice is paid with its quotes, and nothing at
        // all is paid when it is undefined
        plan: CashuPaymentPlan | undefined;
        isDonationPayment?: boolean;
        onProgress?: MultimintProgressCallback;
    }) => {
        // Refuse a second payment of an invoice that is still being paid.
        // The payment state below belongs to the first attempt, so it is
        // left as it is.
        const inFlightHash = plan?.payReq?.payment_hash;
        if (inFlightHash && this.paymentHashesInFlight.has(inFlightHash)) {
            return;
        }

        // Reset the payment result. loading is left alone: it belongs to
        // the mint and token operations that set it
        if (isDonationPayment) {
            console.log('CDK payLnInvoiceFromEcash: Starting donation payment');
        } else {
            this.paymentPreimage = '';
            this.paymentSuccess = false;
            this.paymentError = false;
            this.paymentErrorMsg = '';
            this.inFlightPayment = undefined;
            this.paymentStartTime = Date.now();
        }

        let paymentHash: string | undefined;
        // The quote being melted, kept from reconcile until its outcome is
        // recorded
        let heldQuote: string | undefined;
        // Multimint parts whose melt call outlived MELT_TIMEOUT_MS. The
        // payment hash stays guarded until all of them have returned.
        const abandonedMelts: Array<Promise<void>> = [];

        try {
            if (!plan?.paymentRequest) {
                if (!isDonationPayment) {
                    runInAction(() => {
                        this.paymentError = true;
                        this.paymentErrorMsg = localeString(
                            'stores.CashuStore.noPaymentRequestAvailable'
                        );
                    });
                }
                return;
            }
            const { payReq } = plan;
            let { meltQuote } = plan;
            let feeEstimate = plan.feeEstimate;
            const bolt11 = plan.paymentRequest;

            // The plan may have been quoted before the earlier payment was
            // left in flight. Unlike in the check above, that attempt has
            // ended, so this one reports why it did not pay.
            if (this.hasUnsettledPayment(bolt11)) {
                if (!isDonationPayment) {
                    runInAction(() => {
                        this.paymentError = true;
                        this.paymentErrorMsg = localeString(
                            'stores.CashuStore.paymentInFlight'
                        );
                    });
                }
                return;
            }

            if (payReq?.payment_hash) {
                paymentHash = payReq.payment_hash;
                this.paymentHashesInFlight.add(paymentHash);
            }

            const rawPaymentAmt = payReq?.getRequestAmount
                ? payReq?.getRequestAmount
                : Number(amount);

            // paid the way it was quoted, not by the mint selection now
            if (plan.multiMint) {
                const paymentAmt =
                    this.normalizeMultimintPaymentAmount(rawPaymentAmt);

                if (paymentAmt === undefined) {
                    if (!isDonationPayment) {
                        runInAction(() => {
                            this.paymentError = true;
                            this.paymentErrorMsg = localeString(
                                'stores.CashuStore.invalidMultimintPaymentAmount'
                            );
                        });
                    }
                    return;
                }

                return await this.payLnInvoiceFromEcashMultiMint({
                    plan,
                    paymentAmt,
                    isDonationPayment,
                    abandonedMelts,
                    onProgress
                });
            }

            // the mint that issued the quote, whichever mint is selected now
            const { mintUrl } = plan;

            const paymentAmt = rawPaymentAmt;

            if (!meltQuote || !mintUrl) {
                if (!isDonationPayment) {
                    runInAction(() => {
                        this.paymentError = true;
                        this.paymentErrorMsg = localeString(
                            'stores.CashuStore.noMeltQuoteAvailable'
                        );
                    });
                }
                return;
            }

            // Before the melt timeout starts, which would otherwise count
            // the wait as the mint taking long to settle
            await this.waitForRestoreRetry(mintUrl);

            // The stored quote is not refreshed while the review screen
            // stays open, so a Pay after the mint's quote lifetime fails
            // with the mint's "Expired quote" error.
            if (isMeltQuoteStale(meltQuote.expiry)) {
                const reviewedFee =
                    Number(plan.feeEstimate ?? meltQuote.fee_reserve) || 0;
                try {
                    const fresh = await this.createMeltQuoteCDK(
                        mintUrl,
                        bolt11
                    );
                    // A higher fee reserve is a fee the user did not
                    // review: refuse and let the review re-quote.
                    if (Number(fresh.fee_reserve) > reviewedFee) {
                        if (!isDonationPayment) {
                            runInAction(() => {
                                this.paymentError = true;
                                this.paymentErrorMsg = localeString(
                                    'stores.CashuStore.feeIncreased'
                                );
                            });
                        }
                        return;
                    }
                    meltQuote = {
                        quote: fresh.id,
                        amount: fresh.amount,
                        fee_reserve: fresh.fee_reserve,
                        state: fresh.state as any,
                        expiry: fresh.expiry,
                        payment_preimage: fresh.payment_preimage
                    };
                    // Re-run the balance check with the new fee reserve.
                    feeEstimate = Number(meltQuote.fee_reserve) || 0;
                } catch (requoteError) {
                    if (!isDonationPayment) {
                        runInAction(() => {
                            this.paymentError = true;
                            this.paymentErrorMsg =
                                cashuErrorForDisplay(requoteError);
                        });
                    }
                    return;
                }
            }

            // Check balance via CDK
            const balance = await CashuDevKit.getMintBalance(mintUrl);
            const amountToPay = feeEstimate
                ? feeEstimate + paymentAmt
                : paymentAmt;

            if (balance < amountToPay) {
                if (!isDonationPayment) {
                    runInAction(() => {
                        this.paymentError = true;
                        this.paymentErrorMsg = localeString(
                            'stores.CashuStore.notEnoughFunds'
                        );
                    });
                }
                return;
            }

            // Use existing melt quote directly instead of meltCDK
            const pendingMelt: PendingMelt = {
                quote: meltQuote.quote,
                mintUrl,
                source: 'payment',
                amount: meltQuote.amount,
                feeReserve: meltQuote.fee_reserve,
                request: bolt11,
                expiry: meltQuote.expiry,
                createdAt: Date.now()
            };

            // fee_paid is left out when only the melt quote says the
            // invoice was paid: the quote does not carry the fee
            let meltResult: Omit<CDKMelted, 'fee_paid'> & {
                fee_paid?: number;
            };
            heldQuote = pendingMelt.quote;
            // The wallet this melt is for. The Sending screen does not
            // block back, so another wallet can be loaded before the melt
            // call returns or times out
            const meltSession = this.walletSession;
            const meltNodeDir = this.getNodeDir();
            const melting = this.trackAndMelt(pendingMelt, true);
            try {
                meltResult = await this.meltInTime(melting);
            } catch (meltError) {
                if (isMeltTimeout(meltError)) {
                    // Report the payment in flight, as when the quote check
                    // below times out. The quote and the payment hash stay
                    // held until the melt call returns: settleAbandonedMelt
                    // records the outcome then and releases them. It starts
                    // before the record is written and still finds the
                    // record: recordInFlightPayment adds it before its first
                    // await.
                    this.settleAbandonedMelt(
                        melting,
                        pendingMelt,
                        meltSession,
                        meltNodeDir,
                        paymentHash
                    );
                    heldQuote = undefined;
                    paymentHash = undefined;
                    // The in-flight payment lets the NWC leg hold the budget.
                    // After a wallet switch another wallet's payments are
                    // loaded, and this melt is still tracked in its own
                    // wallet's storage, so nothing is recorded here.
                    const inFlight = this.walletChangedSince(
                        meltSession,
                        meltNodeDir
                    )
                        ? this.inFlightPaymentFor(pendingMelt, payReq)
                        : await this.recordInFlightPayment(pendingMelt, payReq);
                    this.setInFlightPayment(inFlight, isDonationPayment);
                    throw new Error(
                        localeString('stores.CashuStore.paymentInFlight')
                    );
                }
                // CDK waits while the mint reports the melt Pending, and
                // when it stops waiting (connection lost, mint unreachable)
                // it throws while its saga still holds the quote and the
                // proofs. Ask CDK which it is before calling it a failure.
                let quote: CDKMeltQuote | undefined;
                let outcome;
                try {
                    quote = await this.checkMeltQuoteInTime(
                        mintUrl,
                        meltQuote.quote
                    );
                    outcome = meltQuoteOutcome(quote);
                } catch (checkError) {
                    console.error(
                        'CDK payLnInvoiceFromEcash: Failed to check melt quote after error:',
                        checkError
                    );
                    // A mint that does not answer may still be paying. One
                    // backed by LND does not answer while the payee holds
                    // the invoice.
                    if (isMeltQuoteCheckTimeout(checkError)) {
                        outcome = 'inFlight';
                    }
                }

                if (quote && outcome === 'paid') {
                    // The mint paid while CDK was no longer waiting, and
                    // checking the quote finalized the melt: report the
                    // payment rather than an in-flight one
                    meltResult = {
                        state: quote.state,
                        amount: meltQuote.amount,
                        preimage: quote.payment_preimage
                    };
                } else {
                    if (outcome === 'unpaid') {
                        await this.untrackPendingMelt(meltQuote.quote);
                    } else if (outcome) {
                        // In flight: record it as such and let
                        // reconcilePendingMelts settle it
                        const inFlight = await this.recordInFlightPayment(
                            pendingMelt,
                            payReq
                        );
                        this.setInFlightPayment(inFlight, isDonationPayment);
                        throw new Error(
                            localeString('stores.CashuStore.paymentInFlight')
                        );
                    }
                    throw meltError;
                }
            }

            // Only a Paid melt means the mint settled the invoice. Anything
            // else is surfaced as an error rather than recorded as a payment,
            // matching the multimint path below.
            if (!isMeltPaid(meltResult.state)) {
                if (isMeltSettledUnpaid(meltResult.state)) {
                    // The mint is finished with the melt and did not pay:
                    // nothing is in flight and there is nothing to record.
                    await this.untrackPendingMelt(meltQuote.quote);
                    throw new Error(
                        localeString('stores.CashuStore.errorPayingInvoice')
                    );
                }

                // The mint has the ecash and may still pay. Record the
                // payment as in flight so it is visible and so
                // reconcilePendingMelts can settle it either way, rather
                // than leaving a payment that may complete with no trace.
                const inFlight = await this.recordInFlightPayment(
                    pendingMelt,
                    payReq
                );
                this.setInFlightPayment(inFlight, isDonationPayment);
                throw new Error(
                    localeString('stores.CashuStore.paymentInFlight')
                );
            }

            const realFee = meltResult.fee_paid;
            const paymentPreimage = meltResult.preimage || '';

            const payment = new CashuPayment({
                ...payReq,
                bolt11,
                meltResponse: {
                    quote: meltQuote,
                    change: meltResult.change
                },
                amount: meltResult.amount,
                fee: realFee ?? 0,
                ...(realFee === undefined ? { fee_unknown: true } : {}),
                payment_preimage: paymentPreimage,
                mintUrl
            });

            // Store the payment
            this.payments?.push(payment);

            await Storage.setItem(
                `${this.getNodeDir()}-cashu-payments`,
                this.payments
            );

            // Untracked only once the payment is stored. CDK history keeps
            // no outgoing record, so a kill between the two writes in the
            // other order would lose the payment. In this order reconcile
            // finds the stored entry by quote and settles it in place.
            await this.untrackPendingMelt(meltQuote.quote);

            // CDK handles balance updates internally
            await this.syncCDKBalances(true); // Include transactions for activity

            // Set payment result
            runInAction(() => {
                if (!isDonationPayment) {
                    this.paymentPreimage = paymentPreimage;
                    this.paymentSuccess = true;
                    this.paymentFee = realFee;
                    this.noteKey = payment.getNoteKey;

                    if (this.paymentStartTime) {
                        this.paymentDuration =
                            (Date.now() - this.paymentStartTime) / 1000;
                    }
                }
            });

            setTimeout(() => {
                this.modalStore.checkAndTriggerRatingModal();
            }, RATING_MODAL_TRIGGER_DELAY);

            return payment;
        } catch (err: any) {
            const errorMsg = cashuErrorForDisplay(err);
            console.error('CDK payLnInvoiceFromEcash error:', err);

            // A melt that did not pay still moved proofs: CDK reserves them
            // against the quote for as long as the mint may settle it. Only
            // the success path synced, so the balance on screen was the one
            // from before the attempt. meltCDK and sweepMint already sync
            // before their guard.
            try {
                await this.syncCDKBalances(true);
            } catch (syncError) {
                console.error(
                    'CDK payLnInvoiceFromEcash: Failed to sync balances after error:',
                    syncError
                );
            }

            if (!isDonationPayment) {
                runInAction(() => {
                    this.paymentError = true;
                    this.paymentErrorMsg = errorMsg;
                });
            }
            return;
        } finally {
            const hash = paymentHash;
            if (hash && abandonedMelts.length > 0) {
                Promise.allSettled(abandonedMelts).then(() =>
                    this.paymentHashesInFlight.delete(hash)
                );
            } else if (hash) {
                this.paymentHashesInFlight.delete(hash);
            }
            if (heldQuote) this.meltsInProgress.delete(heldQuote);
        }
    };

    private payLnInvoiceFromEcashMultiMint = async ({
        plan,
        paymentAmt,
        isDonationPayment,
        abandonedMelts,
        onProgress
    }: {
        plan: CashuPaymentPlan;
        paymentAmt: number;
        isDonationPayment: boolean;
        // Collects the settling of each part whose melt call outlives
        // MELT_TIMEOUT_MS
        abandonedMelts: Array<Promise<void>>;
        onProgress?: MultimintProgressCallback;
    }): Promise<CashuPayment | undefined> => {
        const paymentRequest = plan.paymentRequest;
        const payReq = plan.payReq;
        const emptyMints: MintProgressInfo[] = [];
        const plannedMeltQuotes = [...plan.meltQuotes];

        if (plannedMeltQuotes.length === 0) {
            if (!isDonationPayment) {
                runInAction(() => {
                    this.paymentError = true;
                    this.paymentErrorMsg = this.notEnoughFundsMessage(
                        plan.plannerSkips
                    );
                });
            }
            onProgress?.({
                step: MultinutPaymentStep.FAILED,
                mints: emptyMints,
                totalSelectedBalance: 0,
                isProcessing: false
            });
            return;
        }

        const totalPlannedAmount =
            this.getTotalAllocatedFromMeltQuotes(plannedMeltQuotes);

        if (totalPlannedAmount < paymentAmt) {
            if (!isDonationPayment) {
                runInAction(() => {
                    this.paymentError = true;
                    this.paymentErrorMsg = this.notEnoughFundsMessage(
                        plan.plannerSkips
                    );
                });
            }
            onProgress?.({
                step: MultinutPaymentStep.FAILED,
                mints: emptyMints,
                totalSelectedBalance: 0,
                isProcessing: false
            });
            return;
        }

        const mintProgressInfo: MintProgressInfo[] = plannedMeltQuotes.map(
            ({ mintUrl, meltQuote }) => ({
                mintUrl,
                mintName: this.getMintName(mintUrl),
                balance:
                    this.mintBalances[mintUrl] ||
                    this.mintBalances[this.normalizeMintUrl(mintUrl)] ||
                    0,
                selected: true,
                status: MintPaymentStatus.IDLE,
                allocatedAmount: Number(meltQuote.amount) || 0,
                error: undefined
            })
        );

        const totalSelectedBalance = mintProgressInfo.reduce(
            (sum, mint) => sum + mint.balance,
            0
        );

        onProgress?.({
            step: MultinutPaymentStep.PROCESSING,
            mints: [...mintProgressInfo],
            totalSelectedBalance,
            isProcessing: true
        });

        const meltResults = await Promise.all(
            plannedMeltQuotes.map(
                async ({ mintUrl, meltQuote, useRegularMelt }, index) => {
                    // The mint has taken the ecash for this part and may
                    // still pay it. Record it as in flight and leave it
                    // tracked, so reconcilePendingMelts settles it either way.
                    const reportInFlight = async (melt: PendingMelt) => {
                        const recorded = (this.payments || []).find(
                            (payment) =>
                                payment.meltResponse?.quote?.quote ===
                                melt.quote
                        );
                        // A reconcile pass may have settled the melt while
                        // the quote was being checked. An entry it settled
                        // says how, even before it untracks the melt.
                        if (recorded && !recorded.isInTransit) {
                            if (recorded.isFailed) {
                                throw new Error(
                                    localeString(
                                        'stores.CashuStore.errorPayingInvoice'
                                    )
                                );
                            }
                            mintProgressInfo[index].status =
                                MintPaymentStatus.SUCCESS;
                            mintProgressInfo[index].error = undefined;
                            mintProgressInfo[index].feePaid =
                                Number(recorded.fee) || 0;
                            onProgress?.({
                                step: MultinutPaymentStep.PROCESSING,
                                mints: [...mintProgressInfo],
                                totalSelectedBalance,
                                isProcessing: true
                            });
                            return {
                                ok: true as const,
                                payment: recorded
                            };
                        }
                        // Untracked with no settled entry: reconcile found
                        // the mint did not pay it
                        if (
                            !this.pendingMelts.some(
                                (pending) => pending.quote === melt.quote
                            )
                        ) {
                            throw new Error(
                                localeString(
                                    'stores.CashuStore.errorPayingInvoice'
                                )
                            );
                        }
                        // A failed write must not turn the part into a
                        // failure to retry: the melt is tracked and may
                        // still settle
                        if (!recorded) {
                            try {
                                await this.recordInFlightPayment(melt, payReq);
                            } catch (recordError) {
                                console.error(
                                    'CDK payLnInvoiceFromEcashMultiMint: Failed to record in-flight payment:',
                                    recordError
                                );
                            }
                        }
                        const reason = localeString(
                            'stores.CashuStore.paymentInFlight'
                        );
                        mintProgressInfo[index].status =
                            MintPaymentStatus.IN_FLIGHT;
                        mintProgressInfo[index].error = reason;

                        onProgress?.({
                            step: MultinutPaymentStep.PROCESSING,
                            mints: [...mintProgressInfo],
                            totalSelectedBalance,
                            isProcessing: true
                        });

                        return {
                            ok: false as const,
                            inFlight: true,
                            mintUrl,
                            reason
                        };
                    };

                    try {
                        mintProgressInfo[index].status =
                            MintPaymentStatus.REQUESTING;

                        onProgress?.({
                            step: MultinutPaymentStep.PROCESSING,
                            mints: [...mintProgressInfo],
                            totalSelectedBalance,
                            isProcessing: true
                        });

                        await this.ensureMintAdded(mintUrl);
                        await this.waitForRestoreRetry(mintUrl);

                        mintProgressInfo[index].status =
                            MintPaymentStatus.PAYING;

                        onProgress?.({
                            step: MultinutPaymentStep.PROCESSING,
                            mints: [...mintProgressInfo],
                            totalSelectedBalance,
                            isProcessing: true
                        });

                        const partialAmount = Number(meltQuote.amount) || 0;
                        // useRegularMelt: planner fell back to a single mint
                        // (only one funded, or MPP refused by destination
                        // mint). Use the prepared regular quote directly.
                        // Otherwise quote the part with CDK for its share:
                        // the planner's probe quote never reached CDK and is
                        // not paid. Quoting before the melt, rather than in
                        // the same native call, leaves the quote id known
                        // when the melt throws.
                        let quote: CDKMeltQuote;
                        if (useRegularMelt) {
                            if (isMeltQuoteStale(meltQuote.expiry)) {
                                const reviewedFee =
                                    Number(meltQuote.fee_reserve) || 0;
                                // The planner fell back to a single
                                // mint for the whole invoice; re-quote
                                // it if the stored quote has expired
                                // (#5815). meltPartial parts already
                                // quote fresh per part.
                                quote = await this.createMeltQuoteCDK(
                                    mintUrl,
                                    paymentRequest
                                );
                                // A higher fee reserve is a fee the user
                                // did not review.
                                if (Number(quote.fee_reserve) > reviewedFee) {
                                    throw new Error(
                                        localeString(
                                            'stores.CashuStore.feeIncreased'
                                        )
                                    );
                                }
                                const balance =
                                    await CashuDevKit.getMintBalance(mintUrl);
                                const needed =
                                    Number(quote.amount) +
                                    Number(quote.fee_reserve);
                                if (balance < needed) {
                                    throw new Error(
                                        this.notEnoughFundsMessage(
                                            plan.plannerSkips
                                        )
                                    );
                                }
                            } else {
                                quote = meltQuote;
                            }
                        } else {
                            quote = await CashuDevKit.createMeltQuote(
                                mintUrl,
                                paymentRequest,
                                { mpp: { amount: partialAmount * 1000 } }
                            );
                        }

                        // The native side drops MPP options it cannot parse,
                        // and a quote for the whole invoice would pay all of
                        // it from this mint
                        if (
                            !useRegularMelt &&
                            Number(quote.amount) !== partialAmount
                        ) {
                            throw new Error(
                                localeString(
                                    'stores.CashuStore.errorPayingInvoice'
                                )
                            );
                        }

                        const pendingMelt: PendingMelt = {
                            quote: quote.id,
                            mintUrl,
                            source: 'payment',
                            amount: partialAmount,
                            feeReserve: quote.fee_reserve,
                            request: paymentRequest,
                            expiry: quote.expiry,
                            createdAt: Date.now()
                        };

                        // fee_paid is left out when only the melt quote says
                        // the part was paid: the quote does not carry the fee
                        let meltResult: Omit<CDKMelted, 'fee_paid'> & {
                            fee_paid?: number;
                        };
                        // The wallet this part is melted for, in case its
                        // melt call returns after the wait below
                        const meltSession = this.walletSession;
                        const meltNodeDir = this.getNodeDir();
                        const melting = this.trackAndMelt(pendingMelt);
                        try {
                            meltResult = await this.meltInTime(melting);
                        } catch (meltError) {
                            if (isMeltTimeout(meltError)) {
                                // As in the single-mint path: report the part
                                // in flight now and record its outcome when
                                // the melt call returns. The quote stays held
                                // until then, and payLnInvoiceFromEcash keeps
                                // the payment hash guarded.
                                abandonedMelts.push(
                                    this.settleAbandonedMelt(
                                        melting,
                                        pendingMelt,
                                        meltSession,
                                        meltNodeDir
                                    )
                                );
                                return await reportInFlight(pendingMelt);
                            }
                            // As in the single-mint path: CDK throws when it
                            // stops waiting on a Pending melt, while its saga
                            // may still hold the quote and the proofs. Ask
                            // CDK which it is before calling it a failure.
                            let checked: CDKMeltQuote | undefined;
                            let outcome;
                            try {
                                checked = await this.checkMeltQuoteInTime(
                                    mintUrl,
                                    quote.id
                                );
                                outcome = meltQuoteOutcome(checked);
                            } catch (checkError) {
                                console.error(
                                    'CDK payLnInvoiceFromEcashMultiMint: Failed to check melt quote after error:',
                                    checkError
                                );
                            }

                            if (!checked || outcome !== 'paid') {
                                if (outcome === 'unpaid') {
                                    await this.untrackPendingMelt(quote.id);
                                    throw meltError;
                                }
                                // Still held by CDK, or the check failed
                                // (mint unreachable or silent past
                                // MELT_QUOTE_CHECK_TIMEOUT_MS, or CDK busy
                                // with the quote elsewhere) and the part may
                                // still settle
                                return await reportInFlight(pendingMelt);
                            }

                            meltResult = {
                                state: checked.state,
                                amount: partialAmount,
                                preimage: checked.payment_preimage
                            };
                        }

                        // Only the melt result counts: the quote's state is
                        // from before the melt, and an Unpaid fallback would
                        // drop a part the mint may still pay
                        const normalizedMeltState = normalizeMeltState(
                            meltResult.state
                        );

                        if (!isMeltPaid(normalizedMeltState)) {
                            if (isMeltSettledUnpaid(normalizedMeltState)) {
                                await this.untrackPendingMelt(quote.id);
                                throw new Error(
                                    localeString(
                                        'stores.CashuStore.errorPayingInvoice'
                                    )
                                );
                            }
                            return await reportInFlight(pendingMelt);
                        }

                        const paymentPreimage =
                            meltResult.preimage || quote.payment_preimage || '';

                        const payment = new CashuPayment({
                            ...payReq,
                            bolt11: paymentRequest,
                            meltResponse: {
                                quote: {
                                    quote: quote.id,
                                    amount: quote.amount,
                                    fee_reserve: quote.fee_reserve,
                                    state: normalizedMeltState,
                                    expiry: quote.expiry,
                                    payment_preimage: paymentPreimage || null
                                },
                                change: meltResult.change,
                                state: normalizedMeltState,
                                amount: meltResult.amount,
                                fee_paid: meltResult.fee_paid,
                                preimage: paymentPreimage
                            },
                            amount: Number(meltResult.amount) || partialAmount,
                            fee: meltResult.fee_paid ?? 0,
                            ...(meltResult.fee_paid === undefined
                                ? { fee_unknown: true }
                                : {}),
                            payment_preimage: paymentPreimage,
                            mintUrl
                        });

                        mintProgressInfo[index].status =
                            MintPaymentStatus.SUCCESS;
                        mintProgressInfo[index].error = undefined;
                        mintProgressInfo[index].feePaid =
                            Number(meltResult.fee_paid) || 0;

                        onProgress?.({
                            step: MultinutPaymentStep.PROCESSING,
                            mints: [...mintProgressInfo],
                            totalSelectedBalance,
                            isProcessing: true
                        });

                        return { ok: true as const, payment };
                    } catch (error: any) {
                        const rawMessage =
                            error?.message ||
                            localeString(
                                'stores.CashuStore.errorPayingInvoice'
                            );
                        // Mint quoted one fee and demanded a higher one at
                        // melt time. The raw error names the gap; surface a
                        // user-actionable message instead of the FFI string.
                        const insufficientInputs = rawMessage.match(
                            /not enough inputs provided for melt\.\s*Provided:\s*(\d+)\s*,\s*needed:\s*(\d+)/i
                        );
                        const errorMessage = insufficientInputs
                            ? localeString(
                                  'stores.CashuStore.meltFeeMismatch',
                                  {
                                      mintName: this.getMintName(mintUrl),
                                      provided: insufficientInputs[1],
                                      needed: insufficientInputs[2]
                                  }
                              )
                            : rawMessage;

                        mintProgressInfo[index].status =
                            MintPaymentStatus.FAILED;
                        mintProgressInfo[index].error = errorMessage;

                        onProgress?.({
                            step: MultinutPaymentStep.PROCESSING,
                            mints: [...mintProgressInfo],
                            totalSelectedBalance,
                            isProcessing: true
                        });

                        return {
                            ok: false as const,
                            inFlight: false,
                            mintUrl,
                            reason: errorMessage
                        };
                    }
                }
            )
        );

        const segmentPayments = meltResults
            .filter((r) => r.ok)
            .map((r) => r.payment);
        const failedMints = meltResults
            .filter((r) => !r.ok)
            .map((r) => ({
                mintUrl: r.mintUrl,
                reason: r.reason,
                inFlight: r.inFlight
            }));
        const inFlightPart = failedMints.find((f) => f.inFlight);

        // The parts wrote the tracked melts and in-flight entries while the
        // others ran, and those writes can land out of order. Now that all
        // of them are done, store the final state of anything in flight.
        if (inFlightPart) {
            try {
                await this.persistPendingMelts();
                await Storage.setItem(
                    `${this.getNodeDir()}-cashu-payments`,
                    this.payments
                );
            } catch (writeError) {
                console.error(
                    'CDK payLnInvoiceFromEcashMultiMint: Failed to store in-flight parts:',
                    writeError
                );
            }
        }

        if (segmentPayments.length === 0) {
            // A part that may still settle is reported over the failures:
            // the invoice may yet be paid, so this is not a failed payment
            // to retry
            const firstFailure = (inFlightPart || failedMints[0])?.reason;

            if (!isDonationPayment) {
                runInAction(() => {
                    this.paymentError = true;
                    this.paymentErrorMsg = firstFailure
                        ? cashuErrorForDisplay(firstFailure)
                        : localeString('stores.CashuStore.errorPayingInvoice');
                });
            }

            onProgress?.({
                step: MultinutPaymentStep.FAILED,
                mints: [...mintProgressInfo],
                totalSelectedBalance,
                isProcessing: false
            });

            return;
        }

        // A paid part stays tracked until every part is done, so a reconcile
        // pass in the meantime may have recorded it already. Keep one entry
        // per quote: the one from the melt result, which has the fee.
        runInAction(() => {
            const payments = [...(this.payments || [])];
            for (const payment of segmentPayments) {
                const quoteId = payment.meltResponse?.quote?.quote;
                const index = quoteId
                    ? payments.findIndex(
                          (p) => p.meltResponse?.quote?.quote === quoteId
                      )
                    : -1;
                if (index > -1) payments[index] = payment;
                else payments.push(payment);
            }
            this.payments = payments;
        });
        // The invoice is paid: a failed write must not report it as a failure
        // to retry. A part left tracked is settled in place by
        // reconcilePendingMelts, which keeps the fee recorded here.
        try {
            await Storage.setItem(
                `${this.getNodeDir()}-cashu-payments`,
                this.payments
            );
            // Untracked only once stored, as in the single-mint path. Parts
            // still in flight stay tracked.
            for (const payment of segmentPayments) {
                const paidQuote = payment.meltResponse?.quote?.quote;
                if (paidQuote) await this.untrackPendingMelt(paidQuote);
            }
        } catch (writeError) {
            console.error(
                'CDK payLnInvoiceFromEcashMultiMint: Failed to store paid parts:',
                writeError
            );
        }

        // A part known paid only from its quote has no fee, and a part still
        // in flight has not reported one yet. As in the single-mint path,
        // leave the fee out rather than show one too low.
        const totalFeePaid =
            inFlightPart || segmentPayments.some((p) => p.fee_unknown)
                ? undefined
                : segmentPayments.reduce(
                      (sum, p) => sum + (Number(p.fee) || 0),
                      0
                  );
        const firstPreimage = segmentPayments
            .map((p) => p?.payment_preimage)
            .find((v) => !!v);

        runInAction(() => {
            if (!isDonationPayment) {
                this.paymentPreimage = firstPreimage || '';
                this.paymentSuccess = true;
                this.paymentFee = totalFeePaid;
                this.noteKey = segmentPayments[0]?.getNoteKey;
                if (this.paymentStartTime) {
                    this.paymentDuration =
                        (Date.now() - this.paymentStartTime) / 1000;
                }
            }
        });

        onProgress?.({
            step: MultinutPaymentStep.COMPLETE,
            mints: [...mintProgressInfo],
            totalSelectedBalance,
            isProcessing: false
        });

        // Restore and sync balances in background after showing success
        (async () => {
            for (const { mintUrl } of plannedMeltQuotes) {
                try {
                    await CashuDevKit.restore(mintUrl);
                } catch (e) {
                    // restore may fail if CDK already handled it
                }
            }
            await this.syncCDKBalances(true);
        })();

        return segmentPayments[0];
    };

    @action
    public checkTokenSpent = async (decoded: CashuToken) => {
        const { mint } = decoded;

        // Can't check spent status without network
        if (this.isOffline) {
            return false;
        }

        if (this.cashuWallets[mint]?.errorConnecting) {
            return false;
        }

        try {
            // Get proofs - decode from encodedToken if not available
            let proofs = decoded.proofs;
            if (
                (!proofs || !Array.isArray(proofs) || proofs.length === 0) &&
                decoded.encodedToken
            ) {
                try {
                    const decodedToken = await CashuUtils.decodeCashuTokenAsync(
                        decoded.encodedToken
                    );
                    proofs = decodedToken.proofs || [];
                } catch (e) {
                    console.error('Error decoding token for spent check:', e);
                    return false;
                }
            }

            if (!proofs || !Array.isArray(proofs) || proofs.length === 0) {
                return false;
            }

            // Map proofs to CDK format
            const cdkProofs = proofs.map((p: any) => ({
                amount: p.amount,
                keyset_id: p.id || p.keyset_id || '',
                secret: p.secret,
                c: p.C || p.c || ''
            }));

            await this.ensureMintAdded(mint);

            // Use CDK to check proofs state
            const states = await CashuDevKit.checkProofsState(mint, cdkProofs);

            if (!states || !Array.isArray(states)) {
                return false;
            }

            let alreadySpent = false;
            states.forEach((state) => {
                if (alreadySpent) return;
                // CDK uses 'Unspent', 'Pending', 'Spent' (capitalized)
                if (state.state !== 'Unspent') {
                    alreadySpent = true;
                }
            });

            return alreadySpent;
        } catch (error: any) {
            let errorMessage: string;
            if (error && typeof error === 'object') {
                errorMessage = error.message || String(error);
            } else if (typeof error === 'string') {
                errorMessage = error;
            } else {
                errorMessage = String(error);
            }
            console.error('Error checking token spent status:', error);
            runInAction(() => {
                this.error = true;
                this.error_msg = errorMessage
                    ? cashuErrorForDisplay(errorMessage)
                    : localeString('stores.CashuStore.checkSpentError');
            });
            return false;
        }
    };

    @action
    public markTokenSpent = async (decoded: CashuToken) => {
        // sentTokens only holds tokens this wallet created. A scanned or
        // received token is returned marked spent but not stored.
        const sentToken = this.sentTokens?.find(
            (item) => item.encodedToken === decoded.encodedToken
        );
        if (!sentToken) {
            return new CashuToken({
                ...decoded,
                spent: true
            });
        }

        // delete old instance of token
        this.sentTokens = this.sentTokens?.filter(
            (item) => item.encodedToken !== decoded.encodedToken
        );

        const updatedToken = new CashuToken({
            ...sentToken,
            spent: true
        });

        // save new instance of token
        this.sentTokens?.push(updatedToken);
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-sent-tokens`,
            this.sentTokens
        );

        return updatedToken;
    };

    @action
    public claimTokenOffline = async (
        encodedToken: string,
        decoded: CashuToken
    ): Promise<ClaimTokenResponse> => {
        // Check for duplicates in pending queue
        const isDuplicate = this.offlinePendingTokens.some(
            (t) => t.encodedToken === encodedToken
        );
        if (isDuplicate) {
            return {
                success: false,
                errorMessage: localeString('cashu.offlinePending.duplicate')
            };
        }

        const pendingToken = new CashuToken({
            ...decoded,
            received: true,
            pendingClaim: true,
            encodedToken,
            received_at: Date.now() / 1000
        });

        runInAction(() => {
            this.offlinePendingTokens.push(pendingToken);
            this.offlinePendingBalance = this.offlinePendingTokens.reduce(
                (sum, t) => sum + t.getAmount,
                0
            );
        });

        await Storage.setItem(
            `${this.getNodeDir()}-cashu-offline-pending-tokens`,
            this.offlinePendingTokens
        );

        return {
            success: true,
            errorMessage: '',
            warningMessage: localeString(
                'cashu.offlinePending.bannerMessageSingular'
            )
        };
    };

    @action
    public removeOfflinePendingToken = async (encodedToken: string) => {
        this.offlinePendingTokens = this.offlinePendingTokens.filter(
            (t) => t.encodedToken !== encodedToken
        );
        this.offlinePendingBalance = this.offlinePendingTokens.reduce(
            (sum, t) => sum + t.getAmount,
            0
        );
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-offline-pending-tokens`,
            this.offlinePendingTokens
        );
    };

    @action
    public removeOfflineSpentToken = async (encodedToken: string) => {
        this.offlineSpentTokens = this.offlineSpentTokens.filter(
            (t) => t.encodedToken !== encodedToken
        );
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-offline-spent-tokens`,
            this.offlineSpentTokens
        );
    };

    @action
    public dismissOfflineSpentTokens = () => {
        this.showOfflineSpentAlert = false;
    };

    @action
    public sweepOfflinePendingTokens = async () => {
        if (
            this.offlinePendingTokens.length === 0 ||
            !this.cdkInitialized ||
            this.isOffline ||
            this.isSweeping ||
            // A wallet switch has started: leave the queue for this
            // wallet's next sweep rather than write it under the next
            // wallet's node dir
            this.walletNodeDir !== this.getNodeDir()
        ) {
            if (__DEV__) {
                console.log('sweepOfflinePendingTokens: skipping', {
                    count: this.offlinePendingTokens.length,
                    cdkInitialized: this.cdkInitialized,
                    isOffline: this.isOffline,
                    isSweeping: this.isSweeping,
                    walletNodeDir: this.walletNodeDir,
                    nodeDir: this.getNodeDir()
                });
            }
            return;
        }

        if (__DEV__) {
            console.log(
                `sweepOfflinePendingTokens: processing ${this.offlinePendingTokens.length} tokens`
            );
        }

        this.isSweeping = true;
        // After a wallet switch getNodeDir() and the CDK wallet handle point
        // at the next wallet, so remember which wallet this sweep is for
        const session = this.walletSession;
        const nodeDir = this.getNodeDir();

        // One sweep at a time for a wallet. A sweep that reset() stopped
        // still has a claim at the mint, and its token is in the stored
        // queue this wallet has just loaded again. Wait for that sweep and
        // go on from the queue it leaves
        const previous = this.offlineSweeps.get(nodeDir);
        const run = (async () => {
            if (previous && !(await this.waitForStoppedSweep(previous.run))) {
                this.takenOverSweeps.add(previous.session);
            }
            // Ends at once, with nothing written, if reset() came meanwhile
            await this.runOfflineSweep(session, nodeDir, !!previous);
        })();
        this.offlineSweeps.set(nodeDir, { run, session });
        try {
            await run;
        } finally {
            // A sweep reset() stopped stays listed after it ends. The
            // wallet's next connect loads the stored queue before its
            // initializeCDK waits for the stopped claim, so that queue can
            // predate what this sweep stored, and the next sweep reads it
            // again
            if (
                this.offlineSweeps.get(nodeDir)?.run === run &&
                session === this.walletSession
            ) {
                this.offlineSweeps.delete(nodeDir);
            }
        }
    };

    /**
     * Wait for a sweep reset() stopped, at most OFFLINE_SWEEP_WAIT_MS.
     * Returns false if the sweep had not ended by then
     */
    private waitForStoppedSweep = async (
        sweep: Promise<void>
    ): Promise<boolean> => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            return await Promise.race([
                sweep.then(
                    () => true,
                    () => true
                ),
                new Promise<boolean>((resolve) => {
                    timer = setTimeout(
                        () => resolve(false),
                        OFFLINE_SWEEP_WAIT_MS
                    );
                })
            ]);
        } finally {
            clearTimeout(timer);
        }
    };

    /**
     * Read a wallet's stored offline queues into the store, as left by a
     * sweep that reset() stopped. Leaves the store alone if another
     * reset() came meanwhile
     */
    private loadOfflineQueues = async (session: number, nodeDir: string) => {
        const storedPending = await Storage.getItem(
            `${nodeDir}-cashu-offline-pending-tokens`
        );
        const storedSpent = await Storage.getItem(
            `${nodeDir}-cashu-offline-spent-tokens`
        );
        if (session !== this.walletSession) return;
        const toTokens = (stored: any): CashuToken[] =>
            stored
                ? JSON.parse(stored).map((token: any) => new CashuToken(token))
                : [];
        runInAction(() => {
            this.offlinePendingTokens = toTokens(storedPending);
            this.offlinePendingBalance = this.offlinePendingTokens.reduce(
                (sum, t) => sum + t.getAmount,
                0
            );
            this.offlineSpentTokens = toTokens(storedSpent);
        });
    };

    /**
     * For a queued token the mint reports spent after an earlier claim of
     * it was cut off (claimInterrupted). The mint may have swapped the
     * token in that claim, with the reply lost on the way back (a reset
     * connection also maps to Network). Then the token is this wallet's,
     * but its new proofs are with the mint only: the second claim moved the
     * token's proofs to its own receive saga, and CDK deletes the first saga
     * without restoring its outputs once it holds no proofs. Restoring from
     * the seed brings them back.
     *
     * Native restore does not return proof ids, so any balance increase at
     * the mint is attributed to this token (unrelated lost proofs or a
     * second cut-off token at the same mint can skew the claimed/spent
     * label, though the balance is right either way).
     *
     * Tracked in receivesInFlight so initializeCDK waits before swapping
     * the native CDK handles. If the drain times out and another wallet is
     * opened meanwhile, the balance diff is discarded.
     * @returns 'claimed' when the restore added to the mint's balance,
     * 'spent' when it added nothing (the sender spent the token), 'busy'
     * when the mint's gate was busy or a wallet switch replaced the CDK
     * handles mid-restore, 'network' on a Network or timeout error, and
     * 'unknown' when the balance could not be read or the restore threw
     * another error
     */
    private restoreCutOffClaim = async (
        mintUrl: string
    ): Promise<'claimed' | 'spent' | 'busy' | 'network' | 'unknown'> => {
        const generation = this.cdkWalletGeneration;
        const restore = (async () => {
            try {
                const restored = await CashuDevKit.restoreLostProofs(mintUrl);
                if (this.cdkWalletGeneration !== generation) {
                    return 'busy' as const;
                }
                if (restored === null) return 'busy' as const;
                if (restored === undefined) return 'unknown' as const;
                return restored > 0 ? ('claimed' as const) : ('spent' as const);
            } catch (e: any) {
                console.warn(
                    'sweepOfflinePendingTokens: restore after a cut-off claim failed',
                    e?.message
                );
                if (this.cdkWalletGeneration !== generation) {
                    return 'busy' as const;
                }
                return isNetworkOrTimeoutError(e)
                    ? ('network' as const)
                    : ('unknown' as const);
            }
        })();
        this.receivesInFlight.add(restore);
        const settle = () => this.receivesInFlight.delete(restore);
        restore.then(settle, settle);

        return await restore;
    };

    private runOfflineSweep = async (
        session: number,
        nodeDir: string,
        reloadQueues: boolean
    ) => {
        let stoppedAt = -1;

        try {
            // Inside the try, so a failed read still clears isSweeping
            if (reloadQueues) await this.loadOfflineQueues(session, nodeDir);

            const results = { claimed: 0, alreadySpent: 0, failed: 0 };
            const remaining: CashuToken[] = [];
            const spent: CashuToken[] = [];

            const tokensToProcess = [...this.offlinePendingTokens];
            // Mints (mintUrlKey) that failed with a Network error this sweep
            const unreachableMints = new Set<string>();

            for (let i = 0; i < tokensToProcess.length; i++) {
                if (session !== this.walletSession) {
                    stoppedAt = i;
                    break;
                }
                const token = tokensToProcess[i];
                if (!token.encodedToken) {
                    remaining.push(token);
                    continue;
                }
                if (
                    token.mint &&
                    unreachableMints.has(this.mintUrlKey(token.mint))
                ) {
                    remaining.push(token);
                    continue;
                }
                // Set once the claim reaches the receive: only a receive
                // leaves a saga at the mint
                let receiveStarted = false;
                try {
                    // Ensure the token's mint is added to CDK before receiving
                    if (token.mint) {
                        await this.ensureMintAdded(token.mint);
                    }
                    if (session !== this.walletSession) {
                        stoppedAt = i;
                        break;
                    }

                    if (token.restorePending && token.mint) {
                        // A previous sweep already got "spent" for this
                        // cut-off claim and moved its proofs out of the old
                        // saga; retry only the restore instead of submitting
                        // the spent token again
                        const restored = await this.restoreCutOffClaim(
                            token.mint
                        );
                        if (restored === 'claimed') {
                            // CDK's restore records no transaction, so the
                            // balance updates without an Activity entry
                            results.claimed++;
                            continue;
                        }
                        if (restored === 'spent') {
                            spent.push(
                                new CashuToken({
                                    ...token,
                                    spent: true,
                                    pendingClaim: false
                                })
                            );
                            results.alreadySpent++;
                            continue;
                        }
                        if (restored === 'network') {
                            unreachableMints.add(this.mintUrlKey(token.mint));
                        }
                        remaining.push(token);
                        if (restored === 'unknown') {
                            results.failed++;
                        }
                        continue;
                    }

                    receiveStarted = true;
                    await this.receiveTokenCDK(token.encodedToken, {
                        mintUrl: token.mint
                    });

                    // CDK records the transaction internally
                    results.claimed++;
                } catch (e: any) {
                    console.warn(
                        'sweepOfflinePendingTokens: failed to claim token',
                        e?.message
                    );

                    // A claim that timed out (CDK_TIMEOUT_MESSAGE) is
                    // handled like a Network error: the mint may have
                    // received the swap, and each of its other tokens would
                    // wait as long. When the connection hangs, every mint
                    // times out and the queue stays as it was, as when the
                    // device is offline. Other Generic errors are not
                    // handled this way: a flagged token holds recovery back
                    // on its mint while it is queued, and an error that
                    // persists keeps it queued
                    if (isNetworkOrTimeoutError(e)) {
                        // Keep the token, and skip the rest of its mint's
                        // tokens for this sweep. CDK reports a mint that
                        // refuses the connection or fails DNS as "Http
                        // transport error", which mapCDKError maps to
                        // Network since #4842, so one dead mint must not
                        // stop tokens from other mints being claimed. When
                        // the device is offline every mint fails this way
                        // and the queue stays as it was
                        if (token.mint) {
                            unreachableMints.add(this.mintUrlKey(token.mint));
                        }
                        // The cut-off claim left a receive saga, which
                        // recoverIncompleteSagas must not finish while the
                        // token is queued. A failure before the receive
                        // (adding the mint) left none, and flagging it would
                        // hold back recovery of the mint's other sagas
                        if (receiveStarted) token.claimInterrupted = true;
                        remaining.push(token);
                        continue;
                    }

                    if (
                        e.message?.includes('spent') ||
                        e.message?.includes('Spent')
                    ) {
                        if (token.claimInterrupted && token.mint) {
                            if (session !== this.walletSession) {
                                stoppedAt = i;
                                break;
                            }
                            const restored = await this.restoreCutOffClaim(
                                token.mint
                            );
                            if (restored === 'claimed') {
                                // CDK's restore records no transaction, so the
                                // balance updates without an Activity entry
                                results.claimed++;
                                continue;
                            }
                            if (restored !== 'spent') {
                                // Restored on a later sweep without submitting
                                // the spent token again
                                token.restorePending = true;
                                if (restored === 'network') {
                                    unreachableMints.add(
                                        this.mintUrlKey(token.mint)
                                    );
                                }
                                remaining.push(token);
                                if (restored === 'unknown') {
                                    results.failed++;
                                }
                                continue;
                            }
                        }
                        // Token was double-spent by sender
                        spent.push(
                            new CashuToken({
                                ...token,
                                spent: true,
                                pendingClaim: false
                            })
                        );
                        results.alreadySpent++;
                    } else {
                        // Keep in pending for retry
                        remaining.push(token);
                        results.failed++;
                    }
                }
            }

            if (session !== this.walletSession) {
                // The store now holds the next wallet's state. Only update
                // the stored queues of the wallet this sweep was started for
                const processed =
                    stoppedAt === -1
                        ? tokensToProcess
                        : tokensToProcess.slice(0, stoppedAt);
                // A later sweep that stopped waiting submits these tokens
                // again, so "already spent" may be its own claim. Leave
                // such tokens queued: the wallet's next claim of one
                // either finds it gone from the stored queue or files it
                const takenOver = this.takenOverSweeps.has(session);
                const spentTokens = new Set(
                    spent.map((token) => token.encodedToken)
                );
                await this.saveStoppedSweep(
                    nodeDir,
                    processed.filter(
                        (token) =>
                            !remaining.includes(token) &&
                            !(takenOver && spentTokens.has(token.encodedToken))
                    ),
                    takenOver ? [] : spent,
                    remaining.filter(
                        (token) =>
                            token.claimInterrupted || token.restorePending
                    )
                );
                return;
            }

            runInAction(() => {
                this.offlinePendingTokens = remaining;
                this.offlinePendingBalance = remaining.reduce(
                    (sum, t) => sum + t.getAmount,
                    0
                );
                if (spent.length > 0) {
                    this.offlineSpentTokens = [
                        ...this.offlineSpentTokens,
                        ...spent
                    ];
                    this.showOfflineSpentAlert = true;
                }
            });

            // Persist arrays. Write the lists this sweep set: a reset()
            // during the first write loads the next wallet's lists into
            // the store
            const spentTokens = this.offlineSpentTokens;
            await Storage.setItem(
                `${nodeDir}-cashu-offline-pending-tokens`,
                remaining
            );
            if (spent.length > 0) {
                await Storage.setItem(
                    `${nodeDir}-cashu-offline-spent-tokens`,
                    spentTokens
                );
            }

            await this.syncCDKBalances(true);
            // After a reset() during these awaits the next wallet is open,
            // and this wallet's claim summary does not belong there
            if (session !== this.walletSession) return;

            // Show summary alert (spent tokens handled by UI modal)
            const parts: string[] = [];
            if (results.claimed > 0) {
                parts.push(
                    `${results.claimed} ${localeString(
                        'cashu.offlinePending.claimedMessage'
                    )}`
                );
            }
            if (results.failed > 0) {
                parts.push(
                    `${results.failed} ${localeString(
                        'cashu.offlinePending.failedMessage'
                    )}`
                );
            }
            if (parts.length > 0) {
                Alert.alert(
                    localeString('cashu.offlinePending.claimedTitle'),
                    parts.join('\n')
                );
            }
        } finally {
            this.takenOverSweeps.delete(session);
            // After a reset the flag belongs to the sweep started since
            if (session === this.walletSession) {
                this.isSweeping = false;
            }
        }
    };

    /**
     * Record what a sweep stopped by reset() got done in the stored queues
     * of the wallet it was started for: claimed and spent tokens leave the
     * pending queue, spent ones join the spent list, and cut-off / restore
     * flags are written onto matching queued tokens
     */
    private saveStoppedSweep = async (
        nodeDir: string,
        settled: CashuToken[],
        spent: CashuToken[],
        flagged: CashuToken[] = []
    ) => {
        if (settled.length === 0 && flagged.length === 0) return;
        const settledTokens = new Set(
            settled.map((token) => token.encodedToken)
        );
        const flaggedByEncoded = new Map(
            flagged.map((token) => [token.encodedToken, token])
        );
        const pendingKey = `${nodeDir}-cashu-offline-pending-tokens`;
        const storedPending = await Storage.getItem(pendingKey);
        const pending: any[] = storedPending ? JSON.parse(storedPending) : [];
        await Storage.setItem(
            pendingKey,
            pending
                .filter((token) => !settledTokens.has(token.encodedToken))
                .map((token) => {
                    const updated = flaggedByEncoded.get(token.encodedToken);
                    if (!updated) return token;
                    return {
                        ...token,
                        ...(updated.claimInterrupted
                            ? { claimInterrupted: true }
                            : {}),
                        ...(updated.restorePending
                            ? { restorePending: true }
                            : {})
                    };
                })
        );
        if (spent.length > 0) {
            const spentKey = `${nodeDir}-cashu-offline-spent-tokens`;
            const storedSpent = await Storage.getItem(spentKey);
            await Storage.setItem(spentKey, [
                ...(storedSpent ? JSON.parse(storedSpent) : []),
                ...spent
            ]);
        }
    };

    @action
    public claimToken = async (
        encodedToken: string,
        decoded: CashuToken,
        toSelfCustody?: boolean
    ): Promise<ClaimTokenResponse> => {
        this.loading = true;

        // When offline, queue token for later claiming
        if (this.isOffline) {
            this.loading = false;
            return await this.claimTokenOffline(encodedToken, decoded);
        }

        const mintUrl = decoded.mint;
        // reset() runs when the wallet is switched. From then on the CDK
        // wallet and the node that creates invoices are the next wallet's
        const session = this.walletSession;

        try {
            // Ensure CDK is initialized
            if (!this.cdkInitialized) {
                const initialized = await this.initializeCDK();
                if (!initialized) {
                    throw this.cdkNotInitializedError();
                }
            }

            // Check if token is valid
            const isValid = await CashuDevKit.isValidToken(encodedToken);
            if (!isValid) {
                this.loading = false;
                return {
                    success: false,
                    errorMessage: localeString('stores.CashuStore.invalidToken')
                };
            }

            if (toSelfCustody) {
                // Prepare the sweep invoice and fee probe BEFORE receiving
                // the token: receiving consumes it at the mint, so failures
                // up to that point must leave the token unclaimed and
                // retryable
                const tokenAmt = decoded.getAmount;

                const memo = `${localeString(
                    'views.Cashu.CashuToken.tokenSweep'
                )}${decoded.memo ? `: ${decoded.memo}` : ''}`;

                // silent: this sweep must not supersede an invoice request
                // a screen is waiting on (Receive, Swaps, WIF sweep), nor
                // write the fields those screens show. Backend errors are
                // thrown instead; keep their text for the result.
                const invoiceParams = {
                    expirySeconds: '3600',
                    routeHints: true,
                    noLsp: true,
                    silent: true
                };
                let createInvoiceError: string | undefined;
                const onCreateInvoiceError = (e: any) => {
                    createInvoiceError = e?.message;
                    return undefined;
                };

                // Create invoice for sweeping
                let invoice = await this.invoicesStore
                    .createInvoice({
                        ...invoiceParams,
                        memo,
                        value: String(tokenAmt)
                    })
                    .catch(onCreateInvoiceError);

                if (!invoice?.paymentRequest) {
                    this.loading = false;
                    return {
                        success: false,
                        errorMessage:
                            createInvoiceError ||
                            localeString(
                                'stores.InvoicesStore.errorCreatingInvoice'
                            )
                    };
                }

                // Probe the melt fee via CDK
                const meltQuote = await this.createMeltQuoteCDK(
                    mintUrl,
                    invoice.paymentRequest
                );

                // Input fees on the proofs already held at this mint and
                // on the melt. The proofs this receive adds are not known
                // yet, so the bound is checked again after the receive
                const preReceiveInputFee = await this.estimateMeltInputFee(
                    mintUrl,
                    tokenAmt
                );

                if (meltQuote.fee_reserve + preReceiveInputFee >= tokenAmt) {
                    this.loading = false;
                    return {
                        success: false,
                        errorMessage: localeString(
                            'stores.CashuStore.feeExceedsAmt'
                        )
                    };
                }

                // The invoice and the fee probe above each wait on the
                // network. After a wallet switch during them the receive
                // would claim the token into the next wallet
                if (session !== this.walletSession) {
                    this.loading = false;
                    return {
                        success: false,
                        errorMessage: localeString(
                            'stores.CashuStore.claimError'
                        )
                    };
                }

                // Point of no return: this consumes the token and credits
                // the wallet's own balance at the mint
                const receivedAmt = await this.receiveTokenCDK(encodedToken, {
                    mintUrl
                });
                // After a wallet switch during the receive the token is in
                // the wallet it was claimed from, and the sweep below would
                // pay the next wallet's invoice from the next wallet's ecash
                if (session !== this.walletSession) {
                    this.loading = false;
                    return {
                        success: true,
                        errorMessage: '',
                        warningMessage: localeString(
                            'stores.CashuStore.claimedButNotSwept'
                        )
                    };
                }
                await this.syncCDKBalances();

                let melted: CDKMelted | undefined;
                try {
                    // The mint may credit less than face value (input fees),
                    // so size the sweep from what was actually received,
                    // minus the input fees the melt itself will pay
                    const inputFee = await this.estimateMeltInputFee(
                        mintUrl,
                        receivedAmt
                    );
                    const receiveAmtSat =
                        receivedAmt - meltQuote.fee_reserve - inputFee;
                    if (receiveAmtSat <= 0) {
                        throw new Error(
                            localeString('stores.CashuStore.feeExceedsAmt')
                        );
                    }

                    if (receiveAmtSat !== tokenAmt) {
                        // Recreate invoice with adjusted amount
                        invoice = await this.invoicesStore.createInvoice({
                            ...invoiceParams,
                            memo: `${memo} [${localeString(
                                'views.Cashu.CashuToken.feeAdjusted'
                            )}]`,
                            value: receiveAmtSat.toString()
                        });

                        if (!invoice?.paymentRequest) {
                            throw new Error(
                                localeString(
                                    'stores.InvoicesStore.errorCreatingInvoice'
                                )
                            );
                        }
                    }

                    // Melt via CDK to pay the invoice
                    melted = await this.meltCDK(
                        mintUrl,
                        invoice.paymentRequest
                    );
                } catch (sweepError: any) {
                    // The token is now spent and its value sits in the
                    // wallet's own balance at the mint, so a failed sweep
                    // must not read as a failed claim: a retry would only
                    // hit "token already spent" against our own receive
                    console.error('CDK claimToken sweep error:', sweepError);
                    await this.syncCDKBalances(true);
                    this.loading = false;
                    return {
                        success: true,
                        errorMessage: '',
                        warningMessage: localeString(
                            'stores.CashuStore.claimedButNotSwept'
                        )
                    };
                }

                await this.syncCDKBalances(true); // Include transactions for activity

                // The melt resolving only means the mint reported it paid
                const paid = await this.isOwnInvoicePaid(
                    invoice.paymentRequest,
                    melted?.preimage
                );
                if (!paid) {
                    this.loading = false;
                    return {
                        success: false,
                        errorMessage: localeString(
                            'stores.CashuStore.invoiceNotPaid'
                        )
                    };
                }
            } else {
                // Regular receive via CDK
                await this.receiveTokenCDK(encodedToken, { mintUrl });

                // CDK handles balance updates internally and records the
                // transaction, so no need to also push to receivedTokens
                await this.syncCDKBalances(true); // Include transactions for activity

                this.checkAndSweepMints(mintUrl);
            }

            this.loading = false;
            return { success: true, errorMessage: '' };
        } catch (e: any) {
            console.error('CDK claimToken error:', e);
            if (e.message?.includes('spent') || e.message?.includes('Spent')) {
                this.loading = false;
                return {
                    success: false,
                    errorMessage: localeString('stores.CashuStore.alreadySpent')
                };
            }
            if (CashuUtils.isTokenLockedError(e)) {
                this.loading = false;
                return {
                    success: false,
                    errorMessage: localeString(
                        'stores.CashuStore.claimError.lockedToWallet'
                    )
                };
            }
            this.loading = false;
            return {
                success: false,
                errorMessage:
                    e.message || localeString('stores.CashuStore.claimError')
            };
        }
    };

    @action
    public checkAndSweepMints = async (specificMintUrl?: string) => {
        if (this.channelsStore.channels.length === 0) {
            return;
        }

        const automaticallySweep =
            this.settingsStore.settings?.ecash?.automaticallySweep;
        const sweepThresholdSats =
            this.settingsStore.settings?.ecash?.sweepThresholdSats;
        if (
            !automaticallySweep ||
            !sweepThresholdSats ||
            sweepThresholdSats <= 0
        ) {
            return;
        }

        const mintsToCheck = specificMintUrl
            ? [specificMintUrl]
            : this.mintUrls;

        for (const mintUrl of mintsToCheck) {
            const balance = this.mintBalances[mintUrl] || 0;

            if (balance > sweepThresholdSats) {
                if (__DEV__) {
                    console.log(
                        `Cashu sweep triggered for ${mintUrl}: Balance ${balance} > Threshold ${sweepThresholdSats}`
                    );
                }
                try {
                    // Auto-sweep should fail silently, and must not touch
                    // the loading and error state another view may own
                    await this.sweepMint(mintUrl, { background: true });
                } catch (error) {
                    console.error(`Error sweeping mint ${mintUrl}:`, error);
                }
            } else {
                if (__DEV__) {
                    console.log(
                        `Cashu sweep check for ${mintUrl}: Balance ${balance} <= Threshold ${sweepThresholdSats}`
                    );
                }
            }
        }
    };

    @action
    public sweepMint = async (
        mintUrl: string,
        { background = false }: { background?: boolean } = {}
    ): Promise<boolean> => {
        if (__DEV__) {
            console.log(`Attempting to sweep funds from mint: ${mintUrl}`);
        }
        if (!background) this.loading = true;

        try {
            // Get balance from CDK
            const amountToSweep = await CashuDevKit.getMintBalance(mintUrl);
            if (amountToSweep <= 0) {
                if (__DEV__) {
                    console.log(`Sweep skipped for ${mintUrl}: Zero balance.`);
                }
                if (!background) this.loading = false;
                return true;
            }

            const memo = `${localeString(
                'stores.CashuStore.autoSweep'
            )} ${mintUrl}`;
            // silent: an auto-sweep must not supersede an invoice request a
            // screen is waiting on (Receive, Swaps, WIF sweep), nor write
            // the fields those screens show. A backend error is thrown and
            // reported by the catch below with its own text.
            const invoiceParams = {
                expirySeconds: '3600',
                routeHints: true,
                noLsp: true,
                silent: true
            };

            // 1. Create initial invoice for full amount to estimate fee
            if (__DEV__) {
                console.log(
                    `Sweep ${mintUrl}: Creating initial invoice for ${amountToSweep} sats`
                );
            }
            const initialInvoice = await this.invoicesStore.createInvoice({
                ...invoiceParams,
                memo,
                value: String(amountToSweep)
            });
            if (!initialInvoice?.paymentRequest)
                throw new Error(
                    'Failed to create initial invoice for fee estimation.'
                );

            // 2. Get melt quote from CDK for fee estimation
            if (__DEV__) {
                console.log(
                    `Sweep ${mintUrl}: Getting melt quote for fee estimation`
                );
            }
            const initialMeltQuote = await CashuDevKit.createMeltQuote(
                mintUrl,
                initialInvoice.paymentRequest
            );
            const feeReserve = initialMeltQuote.fee_reserve;
            if (__DEV__) {
                console.log(
                    `Sweep ${mintUrl}: Estimated fee reserve: ${feeReserve} sats`
                );
            }

            // 3. Calculate actual receive amount and create final invoice
            const inputFee = await this.estimateMeltInputFee(
                mintUrl,
                amountToSweep
            );
            const receiveAmtSat = amountToSweep - feeReserve - inputFee;
            if (receiveAmtSat <= 0) {
                console.warn(
                    `Sweep ${mintUrl}: Fee reserve (${feeReserve}) plus input fees (${inputFee}) exceed or equal amount to sweep (${amountToSweep}). Cannot sweep.`
                );
                if (!background) this.loading = false;
                return false;
            }

            if (__DEV__) {
                console.log(
                    `Sweep ${mintUrl}: Creating final invoice for ${receiveAmtSat} sats`
                );
            }
            const finalInvoice = await this.invoicesStore.createInvoice({
                ...invoiceParams,
                memo: `${memo} [${localeString(
                    'views.Cashu.CashuToken.feeAdjusted'
                )}]`,
                value: String(receiveAmtSat)
            });
            if (!finalInvoice?.paymentRequest)
                throw new Error('Failed to create final invoice for sweep.');

            // 4. Create melt quote for final invoice and execute melt
            if (__DEV__) {
                console.log(
                    `Sweep ${mintUrl}: Creating melt quote for final invoice`
                );
            }
            const finalMeltQuote = await CashuDevKit.createMeltQuote(
                mintUrl,
                finalInvoice.paymentRequest
            );
            if (__DEV__) {
                console.log(`Sweep ${mintUrl}: Executing melt via CDK`);
            }
            const meltResponse = await this.trackAndMelt({
                quote: finalMeltQuote.id,
                mintUrl,
                source: 'sweep',
                amount: finalMeltQuote.amount,
                feeReserve: finalMeltQuote.fee_reserve,
                request: finalInvoice.paymentRequest,
                expiry: finalMeltQuote.expiry,
                createdAt: Date.now()
            });
            if (__DEV__) {
                console.log(
                    `Sweep ${mintUrl}: Melt response received`,
                    meltResponse
                );
            }

            // 6. Update balances from CDK
            await this.syncCDKBalances(true);

            // The sweep only moved funds if the mint paid the invoice it was
            // handed. A Pending melt leaves the sats at the mint, so reporting
            // a successful sweep would be wrong. It stays tracked unless the
            // mint settled it without paying, so a sweep that completes later
            // is still reconciled.
            if (!isMeltPaid(meltResponse.state)) {
                if (isMeltSettledUnpaid(meltResponse.state)) {
                    await this.untrackPendingMelt(finalMeltQuote.id);
                }
                throw new Error(
                    localeString('stores.CashuStore.errorPayingInvoice')
                );
            }

            await this.untrackPendingMelt(finalMeltQuote.id);

            // 7. Confirm the payment reached our node
            const paid = await this.isOwnInvoicePaid(
                finalInvoice.paymentRequest,
                meltResponse?.preimage
            );
            if (!paid)
                throw new Error(
                    localeString('stores.CashuStore.invoiceNotPaid')
                );

            if (__DEV__) {
                console.log(
                    `Sweep ${mintUrl}: Successfully swept ${receiveAmtSat} sats.`
                );
            }
            if (!background) this.loading = false;
            return true;
        } catch (e: any) {
            const error = e;
            console.error(`Sweep failed for mint ${mintUrl}:`, error);
            if (background) return false;
            runInAction(() => {
                this.loading = false;
                this.error = true;
                this.error_msg = `${localeString(
                    'stores.CashuStore.sweepError'
                )} (${mintUrl}): ${cashuErrorForDisplay(error)}`;
            });
            return false;
        }
    };

    @action
    /**
     * Record a token created by sendTokenCDK in the sent-token history, so it
     * shows in activity and can be reclaimed while unspent
     */
    private recordSentToken = async (
        mintUrl: string,
        cdkToken: CDKToken,
        memo?: string
    ): Promise<CashuToken> => {
        const decoded = new CashuToken({
            mint: mintUrl,
            memo,
            unit: 'sat',
            sent: true,
            proofs: cdkToken.proofs,
            encodedToken: cdkToken.encoded,
            created_at: Date.now() / 1000,
            spent: false,
            value: cdkToken.value
        });

        this.sentTokens?.push(decoded);
        await Storage.setItem(
            `${this.getNodeDir()}-cashu-sent-tokens`,
            this.sentTokens
        );

        return decoded;
    };

    /**
     * Create a token for a Cashu payment request (CREQ) from a given mint and
     * record it like a token from mintToken
     */
    public sendTokenForRequest = async (
        mintUrl: string,
        amount: number,
        memo?: string
    ): Promise<{ token: string; decoded: CashuToken }> => {
        const cdkToken = await this.sendTokenCDK(mintUrl, amount, memo);
        const decoded = await this.recordSentToken(mintUrl, cdkToken, memo);
        return { token: cdkToken.encoded, decoded };
    };

    public mintToken = async ({
        memo,
        value,
        pubkey,
        lockTime
    }: {
        memo: string;
        value: string;
        pubkey?: string;
        lockTime?: number;
    }): Promise<{ token: string; decoded: CashuToken } | undefined> => {
        runInAction(() => {
            this.mintingToken = true;
            this.mintingTokenError = false;
            this.error_msg = undefined;
        });

        const mintUrl = this.selectedMintUrl;

        try {
            // Check balance via CDK
            const balance = await CashuDevKit.getMintBalance(mintUrl);
            if (balance < Number(value)) {
                runInAction(() => {
                    this.mintingTokenError = true;
                    this.mintingToken = false;
                    this.error_msg = localeString(
                        'stores.CashuStore.insufficientBalance'
                    );
                });
                return;
            }

            // When offline, estimate overpay via direct proof selection
            if (this.isOffline) {
                const allProofs = await CashuDevKit.getUnspentProofs(mintUrl);
                const { overpay } = this.selectProofsForAmount(
                    allProofs,
                    Number(value)
                );

                if (overpay > 0) {
                    const overpayInfo = `\n\n${localeString(
                        'cashu.offlineSend.overpayEstimate'
                    )}: +${overpay} sats`;

                    const confirmed = await new Promise<boolean>((resolve) => {
                        Alert.alert(
                            localeString('cashu.offlineSend.overpayTitle'),
                            localeString('cashu.offlineSend.overpayMessage') +
                                overpayInfo,
                            [
                                {
                                    text: localeString('general.cancel'),
                                    style: 'cancel',
                                    onPress: () => resolve(false)
                                },
                                {
                                    text: localeString('general.confirm'),
                                    onPress: () => resolve(true)
                                }
                            ]
                        );
                    });
                    if (!confirmed) {
                        runInAction(() => {
                            this.mintingToken = false;
                        });
                        return;
                    }
                }
            }

            // Send token via CDK (normalize pubkey so we never create P2PK by mistake)
            if (__DEV__) {
                console.log('mintToken: calling sendTokenCDK', {
                    mintUrl,
                    value: Number(value),
                    isOffline: this.isOffline
                });
            }
            const cdkToken = await this.sendTokenCDK(
                mintUrl,
                Number(value),
                memo,
                pubkey,
                lockTime
            );

            const token = cdkToken.encoded;
            const decoded = await this.recordSentToken(mintUrl, cdkToken, memo);

            // CDK handles balance updates internally
            await this.syncCDKBalances();

            runInAction(() => {
                this.mintingToken = false;
            });

            return { token, decoded };
        } catch (e: any) {
            const errorMsg =
                cashuErrorForDisplay(e) ||
                localeString('stores.CashuStore.errorMintingToken');
            console.error('CDK mintToken error:', e);
            runInAction(() => {
                this.mintingTokenError = true;
                this.mintingToken = false;
                this.error_msg = errorMsg;
            });
            return;
        }
    };

    @action
    public deleteCashuData = async () => {
        // Deletion can block on the empty-backup publish below (up to 10s
        // against unreachable relays), so guard against concurrent runs from
        // repeated taps
        if (this.loading) return;
        this.loading = true;
        const lndDir = this.getNodeDir();

        try {
            // Remove all mints from CDK
            for (const mintUrl of this.mintUrls) {
                try {
                    await CashuDevKit.removeMint(mintUrl);
                    if (__DEV__) {
                        console.log(`CDK: Removed mint ${mintUrl}`);
                    }
                } catch (e) {
                    console.warn(`CDK: Failed to remove mint ${mintUrl}:`, e);
                }

                // Clean up legacy local storage for this mint
                const walletId = `${lndDir}==${mintUrl}`;
                await Storage.removeItem(`${walletId}-mintInfo`);
                await Storage.removeItem(`${walletId}-counter`);
                await Storage.removeItem(`${walletId}-proofs`);
                await Storage.removeItem(`${walletId}-balance`);
                await Storage.removeItem(`${walletId}-pubkey`);
            }

            // Close the CDK handles and delete the proof database file itself.
            // removeMint above only clears rows; the plaintext SQLite file (with
            // its bearer proofs) must be unlinked or it survives "Delete Cashu
            // data". Native uses the tracked db path, so this is independent of
            // the seed-phrase key removed below. A failure here must not abort
            // the rest of the cleanup.
            try {
                await CashuDevKit.deleteWalletDatabase();
            } catch (e) {
                console.warn('CDK: Failed to delete wallet database:', e);
            }

            // Overwrite the relay backup with an empty one before the seed
            // (which derives the backup keypair) is removed below. Without
            // this, reinstalling and restoring from the same seed would pull
            // the stale non-empty backup and resurrect every mint deleted
            // here. Calls backupMintsToNostr directly rather than
            // nostrBackupMints so nothing is persisted mid-delete: a publish
            // outlasting the race below would otherwise re-create the
            // timestamp key after it is removed. Best-effort: bounded so
            // unreachable relays cannot stall deletion, and failure
            // (e.g. offline) must not abort cleanup
            const backupSeed = this.getNostrBackupSeed();
            if (backupSeed) {
                const { privateKeyHex, publicKeyHex } =
                    deriveMintBackupKeypair(backupSeed);
                await Promise.race([
                    backupMintsToNostr(
                        privateKeyHex,
                        publicKeyHex,
                        [],
                        DEFAULT_NOSTR_RELAYS
                    ).catch((e) =>
                        console.warn(
                            'Nostr empty mint backup failed during delete:',
                            e
                        )
                    ),
                    new Promise((resolve) => setTimeout(resolve, 10000))
                ]);
            }

            // Persist an empty mint list instead of removing the key.
            // Boot treats a missing key as a fresh install or recovery and
            // restores the mint list from the Nostr backup (and re-adds the
            // onboarding mints); the empty-backup publish above is
            // best-effort, so the stale non-empty backup can still be the
            // freshest on relays. An empty list records that the user
            // deliberately deleted their mints, matching removeMint
            await Storage.setItem(
                `${lndDir}-cashu-mintUrls`,
                JSON.stringify([])
            );
            await Storage.removeItem(`${lndDir}-cashu-totalBalanceSats`);
            await Storage.removeItem(
                `${lndDir}-cashu-nostrMintBackupTimestamp`
            );
            await Storage.removeItem(`${lndDir}-cashu-pendingRestoreMints`);
            await Storage.removeItem(`${lndDir}-cashu-nostrMintRestorePending`);

            // Clean up app-specific storage
            await Storage.removeItem(`${lndDir}-cashu-selectedMintUrl`);
            await Storage.removeItem(`${lndDir}-cashu-selectedMintUrls`);
            await Storage.removeItem(`${lndDir}-cashu-multiMintSelectedUrls`);
            await Storage.removeItem(`${lndDir}-cashu-invoices`);
            await Storage.removeItem(`${lndDir}-cashu-payments`);
            await Storage.removeItem(`${lndDir}-cashu-received-tokens`);
            await Storage.removeItem(`${lndDir}-cashu-offline-pending-tokens`);
            await Storage.removeItem(`${lndDir}-cashu-offline-spent-tokens`);
            await Storage.removeItem(`${lndDir}-cashu-sent-tokens`);
            await Storage.removeItem(`${lndDir}-cashu-pending-melts`);

            // Storage.removeItem clears only the device-local partition. A
            // pre-desync synchronizable twin of the seed survives until the
            // auto-purge completes, and recoverSeedFromSyncPartition would
            // re-adopt the deliberately deleted seed on the next
            // initializeCDK. Clear the twins first (before the local
            // copies), so a failure here leaves the local seed in place and
            // the whole deletion retryable instead of resurrectable.
            if (Platform.OS === 'ios') {
                await removeRawItem(
                    `${KEY_PREFIX}${lndDir}-cashu-seed-phrase`,
                    true
                );
                await removeRawItem(
                    `${KEY_PREFIX}${lndDir}-cashu-seed-version`,
                    true
                );
                await removeRawItem(`${KEY_PREFIX}${lndDir}-cashu-seed`, true);
            }
            await Storage.removeItem(`${lndDir}-cashu-seed-version`);
            await Storage.removeItem(`${lndDir}-cashu-seed-phrase`);
            await Storage.removeItem(`${lndDir}-cashu-seed`);
            await Storage.removeItem(`${lndDir}-cashu-randomizeMintSelection`);

            // Reset store state
            this.reset();
            this.cdkInitialized = false;

            runInAction(() => {
                this.loading = false;
            });

            Alert.alert(
                localeString('general.success'),
                localeString('stores.CashuStore.dataDeletedMessage')
            );
        } catch (error: any) {
            console.error('Error deleting Cashu data:', error);
            runInAction(() => {
                this.loading = false;
                this.error = true;
            });
            Alert.alert(
                localeString('general.error'),
                localeString('stores.CashuStore.errorDeletingData') +
                    `: ${error.message}`
            );
        }
    };
}
