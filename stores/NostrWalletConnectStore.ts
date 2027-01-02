import { action, computed, observable, reaction, runInAction } from 'mobx';
import {
    NWCWalletService,
    NWCWalletServiceKeyPair,
    Nip47GetInfoResponse,
    Nip47GetBalanceResponse,
    Nip47PayInvoiceRequest,
    Nip47PayResponse,
    Nip47MakeInvoiceRequest,
    Nip47LookupInvoiceRequest,
    Nip47ListTransactionsRequest,
    Nip47ListTransactionsResponse,
    Nip47Transaction,
    Nip47SignMessageResponse,
    Nip47SignMessageRequest,
    Nip47Method,
    Nip47NotificationType,
    NWCWalletServiceRecordEventResult,
    NWCWalletServiceRequestHandler,
    NWCWalletServiceResponsePromise
} from '@getalby/sdk';

import { getPublicKey, generateSecretKey } from 'nostr-tools';
import { bytesToHex } from '@noble/hashes/utils.js';

import {
    Platform,
    NativeModules,
    DeviceEventEmitter,
    AppState,
    EmitterSubscription
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { v4 as uuidv4 } from 'uuid';

import BackendUtils from '../utils/BackendUtils';
import { sha256StringToHex } from '../utils/HashingUtils';
import { localeString } from '../utils/LocaleUtils';
import { errorToUserFriendly } from '../utils/ErrorUtils';
import { mayHaveBeenSent } from '../utils/OnchainSendUtils';
import { isPaymentRefusedAsDuplicate } from '../utils/PaymentLookupUtils';
import NostrConnectUtils, {
    DEFAULT_INVOICE_EXPIRY_SECONDS,
    Nip47ErrorCode,
    WalletConfigFields
} from '../utils/NostrConnectUtils';
import IOSAudioKeepAliveUtils from '../utils/IOSAudioKeepAliveUtils';
import { satsToMillisats, millisatsToSats } from '../utils/AmountUtils';
import { retry } from '../utils/SleepUtils';
import { isReservedSigningMessage } from '../utils/LnurlAuthUtils';
import { isServiceAuthChallengeMessage } from '../utils/AuthChallengeUtils';
import NWCConnection, {
    BudgetRenewalType,
    ConnectionActivity,
    ConnectionActivityStatus,
    ConnectionActivityType,
    ConnectionPaymentSourceType,
    ConnectionWarningType,
    ExpiryPreset,
    NWCConnectionData,
    TimeUnit
} from '../models/NWCConnection';
import Invoice from '../models/Invoice';
import CashuInvoice from '../models/CashuInvoice';
import Payment from '../models/Payment';
import CashuPayment from '../models/CashuPayment';

import Storage from '../storage';

import SettingsStore from './SettingsStore';
import BalanceStore from './BalanceStore';
import NodeInfoStore from './NodeInfoStore';
import TransactionsStore from './TransactionsStore';
import PaymentsStore from './PaymentsStore';
import CashuStore from './CashuStore';
import InvoicesStore from './InvoicesStore';
import MessageSignStore from './MessageSignStore';
import LightningAddressStore from './LightningAddressStore';
import ModalStore from './ModalStore';

export const NWC_CONNECTIONS_KEY = 'zeus-nwc-connections';
export const NWC_CLIENT_KEYS = 'zeus-nwc-client-keys';
export const NWC_SERVICE_KEYS = 'zeus-nwc-service-keys';
// Request event ids already claimed, by connection id. Kept apart from the
// connections so a request does not rewrite them and a reload cannot drop a
// claim. The same value holds the request marks (see acceptRequestEvent).
export const NWC_PROCESSED_EVENTS_KEY = 'zeus-nwc-processed-events';
// The entry of that value with the created_at of the newest request each
// connection accepted, by connection id. The other entries are id lists.
const REQUEST_MARKS_ENTRY = 'marks';
export const NWC_CASHU_ENABLED = 'zeus-nwc-cashu-enabled';
export const NWC_LUD16_ENABLED = 'zeus-nwc-lud16-enabled';

export const NWC_PERSISTENT_SERVICE_ENABLED = 'persistentNWCServicesEnabled';

const MAX_RELAY_ATTEMPTS = 5;
const SUBSCRIPTION_DELAY_MS = 1000;
const SERVICE_START_DELAY_MS = 2000;
const PAYMENT_TIMEOUT_SECONDS = 120;
const PAYMENT_FEE_LIMIT_SATS = 1000;
/**
 * Max time a queued pay_invoice may wait behind another payment before it
 * is rejected with RATE_LIMITED instead of executing late. Kept well under
 * typical NWC client timeouts so we never pay an invoice whose client has
 * already given up on the request.
 */
const MAX_PAYMENT_QUEUE_WAIT_MS = 30_000;
// One save reads and writes the whole connections record: about 70 ms for
// 3 connections with 100 payments each on an Android 15 emulator
const SAVE_CONNECTIONS_DEBOUNCE_MS = 1000;
/** Min time a pay_invoice must stay pending before getActivities polls the node */
const PENDING_PAYMENT_STATUS_MIN_AGE_MS = 5_000;
/** Per-connection debounce for pending pay_invoice status refresh in getActivities */
const PENDING_PAYMENT_STATUS_REFRESH_MS = 30_000;
/**
 * How long a pending pay_invoice lookup waits on TrackPaymentV2 before
 * falling back to the payment list scan. LND REST holds the track request
 * open for as long as the payment is in flight, and list_transactions
 * waits on this refresh: Alby SDK clients give that request 10s.
 */
const PENDING_PAYMENT_LOOKUP_TRACK_TIMEOUT_MS = 2_000;
/**
 * How far before an invoice's creation time the lookup before a pay_invoice
 * send reaches, to absorb clock skew between the payee and the node. Same
 * value as TransactionsStore's PAYMENT_LOOKUP_CREATION_SLACK_MS, which is
 * not imported: this store uses TransactionsStore as a type only.
 */
const INVOICE_PAYMENT_LOOKUP_SLACK_MS = 10 * 60 * 1000;
/** Per-connection make_invoice rate limit (remote abuse protection; in-memory, resets on app restart). */
const MAKE_INVOICE_RATE_WINDOW_MS = 60_000;
const MAX_MAKE_INVOICE_PER_WINDOW = 5;
const MAX_PENDING_MAKE_INVOICES_PER_CONNECTION = 10;
const MAX_CONNECTION_ACTIVITY_ENTRIES = 100;
/** Cap persisted NWC request event ids per connection (replay protection). */
const MAX_PROCESSED_NWC_EVENT_IDS = 2000;
/** Characters of each event id kept (64 bits of the sha256 hex). */
const PROCESSED_NWC_EVENT_ID_LENGTH = 16;
/** Grace before closing an unused relay after delete awaited in-flight handlers. */
export const RELAY_RELEASE_GRACE_MS = 5000;
/** Longest a request can stay in flight: the payment queue wait plus the payment wait. */
export const MAX_IN_FLIGHT_HANDLER_MS =
    MAX_PAYMENT_QUEUE_WAIT_MS + (PAYMENT_TIMEOUT_SECONDS + 5) * 1000;

export const DEFAULT_NOSTR_RELAYS = [
    'wss://relay.getalby.com/v1',
    'wss://relay.snort.social',
    'wss://relay.damus.io'
];

type AppStateSubscription = ReturnType<typeof AppState.addEventListener>;
type Nip47NotifyType = Extract<
    Nip47NotificationType,
    'payment_sent' | 'payment_received'
>;

type PendingConnectionMutation = 'delete' | 'update' | 'rotate';

type Nip47ErrorResponse = ReturnType<typeof NostrConnectUtils.createNip47Error>;

interface SubscribeAttempt {
    pubkey: string;
    secretKey?: string;
    service?: NWCWalletService;
    handlerConfig: string;
    // Resolves when the attempt stored its handle, dropped it as stale, or
    // gave up
    done: Promise<void>;
    // Set when the attempt gave up on an error, even after a newer attempt or
    // reset replaced it. Waiters then retry once with the stored connection.
    failed?: boolean;
}

interface ClientKeys {
    [pubkey: string]: string;
}

interface WalletServiceKeys {
    privateKey: string;
    publicKey: string;
}

// Outcome of a single pay_invoice payment, private to the request that sent it
interface LightningPaymentState {
    loading: boolean;
    status: string | number | null;
    isIncomplete: boolean | null;
    error: boolean;
    // set when the send request was rejected: whether it may still have
    // reached the node (connection lost, a proxy's error), as opposed to
    // the node's own refusal, which shows that it sent nothing
    mayHaveBeenSent?: boolean;
    error_msg: string | null;
    payment_error: string | null;
    payment_hash: string | null;
    payment_preimage: string | null;
    payment_fee: string | null;
    // the node rejected the send because it already has a payment for the
    // hash (LND: AlreadyExists)
    refusedAsDuplicate: boolean;
}

// A pay_invoice hold written before the payment is sent
interface PaymentHold {
    connection: NWCConnection;
    id: string;
    paymentHash?: string;
    // the row the hold replaced (an earlier failed attempt), put back when
    // the payment is not sent
    previous?: ConnectionActivity;
}

export interface CreateConnectionParams {
    id?: string; // For Regenerating connections with the same Id
    name: string;
    relayUrl: string;
    permissions?: Nip47Method[];
    budgetAmount?: number;
    budgetRenewal?: BudgetRenewalType;
    expiresAt?: Date;
    createdAt?: Date;
    customExpiryValue?: number;
    customExpiryUnit?: TimeUnit;
    expiryPreset?: ExpiryPreset;
    totalSpendSats?: number;
    lastBudgetReset?: Date;
    activity?: ConnectionActivity[];
}
export default class NostrWalletConnectStore {
    @observable public loading = false;
    @observable public error = false;
    @observable public errorMessage = '';
    @observable public loadingMsg?: string;
    @observable public connections: NWCConnection[] = [];
    @observable private nwcWalletServices: Map<string, NWCWalletService> =
        new Map();
    @observable public isInitialized: boolean = false;
    @observable private activeSubscriptions: Map<string, () => void> =
        new Map();
    @observable private publishedRelays: Set<string> = new Set();
    @observable public waitingForConnection = false;
    @observable public waitingForInFlightHandlers = false;
    @observable public currentConnectionId?: string;
    @observable public connectionJustSucceeded = false;
    @observable private walletServiceKeys: WalletServiceKeys | null = null;
    @observable public cashuEnabled: boolean = false;
    @observable public lud16Enabled: boolean = true;
    @observable public persistentNWCServiceEnabled: boolean = false;
    @observable private lastConnectionAttempt: number = 0;
    @observable public maxBudgetLimit: number = 0; // Max wallet balance
    // Which balance maxBudgetLimit was read from, so UI copy describes the
    // number on screen rather than the live isCashuConfigured predicate.
    @observable public maxBudgetSource: 'lightning' | 'cashu' = 'lightning';
    private maxBudgetLoadInFlight: Promise<void> | null = null;
    private maxBudgetRefreshNeeded: boolean = false;
    private scheduledMaxBudgetRefresh: ReturnType<typeof setTimeout> | null =
        null;
    @observable public iosAudioKeepAliveActive: boolean = false;
    @observable public iosAudioKeepAliveUptime: number = 0;
    @observable public iosAudioKeepAliveDisconnects: number = 0;
    // Tail of the payment-handler queue; see enqueuePayment
    private paymentQueue: Promise<unknown> = Promise.resolve();
    // Holds whose payment is being sent. The node or CashuStore may not have
    // the payment yet, or only an earlier attempt, so a reconcile leaves
    // these rows to the pay handler.
    private sendingHolds = new Set<PaymentHold>();
    private iosAudioUptimeInterval: ReturnType<typeof setInterval> | null =
        null;
    private iosAudioInterruptedUnsub: (() => void) | null = null;
    private iosAudioInterruptionEndedUnsub: (() => void) | null = null;
    private iosAudioRouteChangedUnsub: (() => void) | null = null;
    private iosAudioStatusUpdateUnsub: (() => void) | null = null;
    private iosAudioSuspendedUnsub: (() => void) | null = null;
    private iosAudioAppStateListener: AppStateSubscription | null = null;
    private androidReconnectionListener: EmitterSubscription | null = null;
    private androidServiceStoppedListener: EmitterSubscription | null = null;
    private appStateListener: AppStateSubscription | null = null;
    private androidLogListener: EmitterSubscription | null = null;
    private _scheduledSave: ReturnType<typeof setTimeout> | null = null;
    // Tail of the queue that serializes read-modify-write cycles on the
    // stored connections (see withConnectionsWrite)
    private _connectionsWrite: Promise<void> = Promise.resolve();
    // Request event ids already claimed, by connection id (see
    // recordNwcRequestEvent). Loaded from NWC_PROCESSED_EVENTS_KEY on first use.
    private processedEventIds = new Map<string, string[]>();
    private processedEventIdsLoad: Promise<void> | undefined;
    private _processedEventsWrite: Promise<void> = Promise.resolve();
    // The write queued behind the running one, if it has not started yet
    private queuedProcessedEventsWrite: Promise<void> | undefined;
    // The created_at of the newest request each connection accepted, loaded
    // and saved with the ids above. Requests older than the replay window
    // behind it are ignored, which covers the events whose ids are no longer
    // remembered.
    private requestMarks = new Map<string, number>();
    private resetInFlight: Promise<void> | null = null;
    // Bumped by every teardown, so an initializeService() that a reset ran
    // during (node switch, Android Stop Service) does not finish over it
    private resetGeneration = 0;
    private _scheduledSaveRetries = true;
    // The last loadConnections could not read storage, so memory is not the
    // current wallet's full set of connections
    private connectionsLoadFailed = false;
    // Connections removed by deleteConnection whose stored record no
    // write has removed yet. A save that keeps stored records it has no
    // connection in memory for (see saveConnections) removes these.
    private deletedConnectionIds = new Set<string>();
    private initializeInFlight: Promise<void> | null = null;
    private lastPendingPaymentStatusFetchByConnection = new Map<
        string,
        number
    >();
    private lastPendingInvoiceStatusFetchByConnection = new Map<
        string,
        number
    >();
    private lastPendingMakeInvoiceCheckByKey = new Map<string, number>();
    private pendingMakeInvoiceRefresh: Promise<void> | null = null;
    private lastPendingMakeInvoiceRefreshAt = 0;
    // Activity objects already looked up during the current single-flight
    // cycle, so a queued trailing run skips them. Keyed by object identity:
    // loadConnections keeps the objects of connections already in memory, so
    // only an entry rebuilt from storage is a new object and is checked again.
    private pendingMakeInvoiceCheckedThisCycle = new WeakSet<object>();
    private pendingMakeInvoiceRefreshQueued = false;
    private makeInvoiceTimestampsByConnection = new Map<string, number[]>();
    // make_invoice requests past the limit checks and not yet recorded,
    // counted by the limits so a burst cannot all pass them together
    private inFlightMakeInvoicesByConnection = new Map<string, number>();
    // A list, not a single slot: overlapping mutations of the same kind
    // (e.g. two updates, or two rotations) on one connection must each keep
    // their own marker alive for the duration of their own critical section.
    // A single overwritable slot lets the first one's cleanup clear the
    // second one's marker out from under it, leaving its window unguarded.
    // See pushPendingMutation/popPendingMutation/mutationRejection below.
    private pendingConnectionMutations = new Map<
        string,
        PendingConnectionMutation[]
    >();
    private inFlightHandlersByConnection = new Map<
        string,
        Set<Promise<unknown>>
    >();
    private scheduledRelayReleases = new Map<
        string,
        ReturnType<typeof setTimeout>
    >();
    // The latest subscribe started per connection. A later subscribe for
    // the same configuration waits for it; one with a different
    // configuration, an unsubscribe, or a reset replaces or removes the
    // entry, and an attempt that is no longer here when the relay answers
    // unsubscribes at once instead of overwriting (and orphaning) the live
    // subscription.
    private subscribeAttempts = new Map<string, SubscribeAttempt>();

    settingsStore: SettingsStore;
    balanceStore: BalanceStore;
    nodeInfoStore: NodeInfoStore;
    transactionsStore: TransactionsStore;
    cashuStore: CashuStore;
    invoicesStore: InvoicesStore;
    messageSignStore: MessageSignStore;
    lightningAddressStore: LightningAddressStore;
    modalStore: ModalStore;
    paymentsStore: PaymentsStore;

    constructor(
        settingsStore: SettingsStore,
        balanceStore: BalanceStore,
        nodeInfoStore: NodeInfoStore,
        transactionsStore: TransactionsStore,
        cashuStore: CashuStore,
        invoicesStore: InvoicesStore,
        messageSignStore: MessageSignStore,
        lightningAddressStore: LightningAddressStore,
        modalStore: ModalStore,
        paymentsStore: PaymentsStore
    ) {
        this.settingsStore = settingsStore;
        this.balanceStore = balanceStore;
        this.nodeInfoStore = nodeInfoStore;
        this.transactionsStore = transactionsStore;
        this.cashuStore = cashuStore;
        this.invoicesStore = invoicesStore;
        this.messageSignStore = messageSignStore;
        this.lightningAddressStore = lightningAddressStore;
        this.modalStore = modalStore;
        this.paymentsStore = paymentsStore;

        // Node switch: `reset(true)` clears `isInitialized` synchronously and exposes
        // `resetInFlight` so `initializeService` waits for teardown before starting.
        reaction(
            () => this.settingsStore.connecting,
            (connecting) => {
                if (connecting) {
                    console.log('NWC: node switch - resetting service');
                    void this.reset(true);
                }
            }
        );
    }

    @action
    public initializeService = async () => {
        if (this.resetInFlight) {
            await this.resetInFlight;
        }
        if (this.isInitialized) {
            console.log('NWC: skipping initialization - already initialized');
            return;
        }
        // A second caller (AppState 'active' while the call made after
        // connecting still runs) waits for that run: a second run would arm
        // a second subscribe pass and orphan subscriptions
        if (this.initializeInFlight) {
            return this.initializeInFlight;
        }
        const run = this.runInitializeService();
        this.initializeInFlight = run;
        try {
            await run;
        } finally {
            if (this.initializeInFlight === run) {
                this.initializeInFlight = null;
            }
        }
    };

    private runInitializeService = async () => {
        const generation = this.resetGeneration;
        await this.loadInitialSettings();
        const hasActiveConnections = this.activeConnections.length > 0;
        if (!hasActiveConnections) {
            console.log('NWC: no active connections - skipping initialization');
            return;
        }

        runInAction(() => {
            this.error = false;
            this.loading = true;
            this.loadingMsg = localeString(
                'stores.NostrWalletConnectStore.initializingService'
            );
        });
        try {
            await this.initializeNWCWalletServices();
            const started = await this.startService(
                hasActiveConnections,
                generation
            );
            // The reset already cleared this state, and a newer
            // initializeService() may be running
            if (this.wasResetSince(generation)) return;
            if (!started) {
                runInAction(() => {
                    this.isInitialized = false;
                    this.loading = false;
                    this.loadingMsg = undefined;
                });
                return;
            }
            await this.loadMaxBudget();
            await this.checkAndResetAllBudgets();
            if (this.wasResetSince(generation)) return;
            if (Platform.OS === 'android') {
                this.setupAndroidReconnectionListener();
                this.setupAppStateMonitoring();
                this.setupAndroidLogListener();
            }
            if (Platform.OS === 'ios') {
                // Auto-start background keep-alive whenever at least one connection exists.
                this.setupIOSAppStateMonitoring();
            }
            runInAction(() => {
                this.loadingMsg = undefined;
                this.loading = false;
                this.isInitialized = true;
            });
        } catch (error) {
            console.error('Failed to initialize NWC service:', error);
            if (this.wasResetSince(generation)) return;
            const errorMessage =
                (error instanceof Error ? error.message : String(error)) ||
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToInitializeService'
                );
            runInAction(() => {
                this.setError(errorMessage);
                this.loading = false;
                this.loadingMsg = undefined;
                this.isInitialized = false;
            });
        }
    };

    private async loadInitialSettings() {
        await Promise.all([
            this.loadWalletServiceKeys(),
            this.loadPersistentServiceSetting(),
            this.loadCashuSetting(),
            this.loadLud16Enabled(),
            this.loadConnections()
        ]);
    }

    private initializeNWCWalletServices = async () => {
        let successfulRelays = 0;
        const relays = this.activeConnections.map((conn) => conn.relayUrl);
        const uniqueRelaysArr = [...new Set(relays)];
        for (const relayUrl of uniqueRelaysArr) {
            if (this.nwcWalletServices.has(relayUrl)) {
                successfulRelays++;
                continue;
            }

            try {
                this.nwcWalletServices.set(
                    relayUrl,
                    this.createWalletService(relayUrl)
                );
                successfulRelays++;
            } catch (relayError) {
                console.warn(
                    `Failed to initialize relay ${relayUrl}:`,
                    relayError
                );
            }
        }

        if (successfulRelays === 0) {
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToInitializeRelays'
                )
            );
        }
    };

    private createWalletService(relayUrl: string): NWCWalletService {
        const service = new NWCWalletService({ relayUrls: [relayUrl] });
        this.gateRequestEvents(service);
        return service;
    }

    /**
     * The SDK passes handlers only the decrypted params, so a request
     * event's created_at and NIP-40 expiration tag are checked here, on the
     * service's relay pool, before the SDK decrypts and dispatches it.
     * The test file checks this hook against the real SDK.
     */
    private gateRequestEvents(service: NWCWalletService): void {
        const pool: any = (service as any)?.pool;
        if (typeof pool?.subscribe !== 'function') {
            console.warn(
                'NWC: SDK service has no pool.subscribe, request event age and expiration are not checked'
            );
            return;
        }
        const subscribe = pool.subscribe.bind(pool);
        pool.subscribe = (relays: string[], filter: any, params: any) => {
            const onevent = params?.onevent;
            if (typeof onevent !== 'function') {
                return subscribe(relays, filter, params);
            }
            return subscribe(relays, filter, {
                ...params,
                onevent: async (event: any) => {
                    if (await this.acceptRequestEvent(service, event)) {
                        return onevent(event);
                    }
                }
            });
        };
    }

    /**
     * Refuses a request whose expiration tag has passed, and a pay request
     * whose created_at is not within
     * PAY_REQUEST_MAX_CLOCK_DIFFERENCE_SECONDS of now: its client has
     * stopped waiting, and paying it late would pay an invoice the client
     * may have settled another way. Other requests are not limited by age.
     */
    private async acceptRequestEvent(
        service: NWCWalletService,
        event: any
    ): Promise<boolean> {
        const nowSeconds = Math.floor(Date.now() / 1000);
        if (NostrConnectUtils.isRequestEventExpired(event, nowSeconds)) {
            console.warn('NWC: ignoring expired request', event?.id);
            return false;
        }

        // A request older than the replay window behind the newest one this
        // connection accepted is a replay or a late delivery
        const connection = this.connections.find(
            (c) => c.pubkey === event?.pubkey
        );
        if (connection) {
            await this.tryLoadRequestMarks();
            if (
                NostrConnectUtils.isRequestEventBehindMark(
                    event,
                    this.requestMarks.get(connection.id),
                    nowSeconds
                )
            ) {
                console.warn(
                    'NWC: ignoring request behind the mark',
                    event?.id
                );
                return false;
            }
        }

        if (NostrConnectUtils.isRequestEventRecent(event, nowSeconds)) {
            this.advanceRequestMark(connection, event, nowSeconds);
            return true;
        }

        let method: string | undefined;
        try {
            const keypair = new NWCWalletServiceKeyPair(
                this.walletServiceKeys!.privateKey,
                event.pubkey
            );
            const encryptionType =
                event.tags?.find(
                    (t: string[]) => t?.[0] === 'encryption'
                )?.[1] || 'nip04';
            method = JSON.parse(
                await service.decrypt(keypair, event.content, encryptionType)
            )?.method;
        } catch {
            // undecryptable: the SDK would drop it as well
            return false;
        }
        if (
            method === undefined ||
            NostrConnectUtils.PAY_REQUEST_METHODS.includes(method)
        ) {
            console.warn(
                'NWC: ignoring pay request outside the accepted time window',
                event?.id
            );
            return false;
        }
        this.advanceRequestMark(connection, event, nowSeconds);
        return true;
    }

    // A failed read is logged by recordNwcRequestEvent, which reads the same
    // value and skips the request
    private async tryLoadRequestMarks(): Promise<void> {
        try {
            await this.loadProcessedEventIds();
        } catch {}
    }

    /**
     * Moves a connection's mark up to the created_at of a request it
     * accepted, but never past now: a request dated in the future must not
     * make the ones that follow it look old. The mark is not saved here:
     * recordNwcRequestEvent saves it with the request's id.
     */
    private advanceRequestMark(
        connection: NWCConnection | undefined,
        event: { created_at?: number },
        nowSeconds: number
    ): void {
        const createdAt = event?.created_at;
        if (
            !connection ||
            typeof createdAt !== 'number' ||
            !Number.isFinite(createdAt)
        ) {
            return;
        }
        const mark = Math.min(createdAt, nowSeconds);
        const current = this.requestMarks.get(connection.id);
        if (current !== undefined && mark <= current) return;
        this.requestMarks.set(connection.id, mark);
    }

    @action
    private startService = async (
        hasActiveConnections = false,
        generation = this.resetGeneration
    ) => {
        try {
            if (!this.walletServiceKeys?.privateKey) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.walletServiceKeyNotFound'
                    )
                );
            }
            if (hasActiveConnections && this.persistentNWCServiceEnabled) {
                await this.initializeAndroidPersistentService();
            }
            await this.verifyServiceHealth();
            const successfulPublishes = await this.publishToAllRelays();
            if (successfulPublishes === 0) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.failedToPublishToRelays'
                    )
                );
            }
            setTimeout(async () => {
                if (this.wasResetSince(generation)) return;
                await this.subscribeToAllConnections();
            }, SERVICE_START_DELAY_MS);
            return true;
        } catch (error) {
            console.error('Failed to start NWC service:', error);
            if (this.wasResetSince(generation)) return false;
            const errorMessage =
                (error instanceof Error ? error.message : String(error)) ||
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToStartService'
                );
            runInAction(() => {
                this.setError(errorMessage);
            });
            return false;
        }
    };

    // Skip full teardown when not forcing a node switch and NWC should stay
    // attached:
    //   iOS — at least one active connection (`inactive` runs before background;
    //   do not require `iosAudioKeepAliveActive`).
    //   Android — persistent foreground service enabled.
    @action
    public reset = async (forceReset = false) => {
        const skipTeardown =
            !forceReset &&
            ((Platform.OS === 'ios' && this.activeConnections.length > 0) ||
                (Platform.OS === 'android' &&
                    this.persistentNWCServiceEnabled));
        if (!skipTeardown) {
            this.isInitialized = false;
            this.resetGeneration++;
            // The next initializeService starts over instead of waiting on
            // the run this reset interrupted
            this.initializeInFlight = null;
            const previousReset = this.resetInFlight;
            const teardown = (async () => {
                if (previousReset) {
                    await previousReset;
                }
                console.log('NWC: resetting service');
                this.cancelScheduledMaxBudgetRefresh();
                this.maxBudgetRefreshNeeded = false;
                // If this write fails, the retry it schedules can fire
                // after the switch. The next wallet's loadConnections
                // flushes first, which stores the previous wallet's change
                // under its own records. If that write fails too, the load
                // replaces memory and the change is lost: accepted, as for
                // any change whose write fails twice in a row.
                await this.flushScheduledSave();
                if (Platform.OS === 'ios') {
                    this.teardownIOSAppStateMonitor();
                    await this.stopIOSAudioKeepAlive();
                }
                if (this.androidReconnectionListener) {
                    this.androidReconnectionListener.remove();
                    this.androidReconnectionListener = null;
                }
                if (this.appStateListener) {
                    this.appStateListener.remove();
                    this.appStateListener = null;
                }
                if (this.androidLogListener) {
                    this.androidLogListener.remove();
                    this.androidLogListener = null;
                }
                this.error = false;
                this.walletServiceKeys = null;
                this.errorMessage = '';
                this.waitingForConnection = false;
                this.waitingForInFlightHandlers = false;
                this.currentConnectionId = undefined;
                this.connectionJustSucceeded = false;
                this.lastConnectionAttempt = 0;
                this.cashuEnabled = false;
                try {
                    await this.unsubscribeFromAllConnections();
                } finally {
                    // Cancel after the await so a release scheduled while it
                    // ran cannot fire on a relay the next start reopens
                    this.cancelAllScheduledRelayReleases();
                    const retiredServices = Array.from(this.nwcWalletServices);
                    this.nwcWalletServices.clear();
                    this.publishedRelays.clear();
                    this.closeRetiredRelayServices(retiredServices);
                }
            })();
            this.resetInFlight = teardown;
            try {
                await teardown;
            } finally {
                if (this.resetInFlight === teardown) {
                    this.resetInFlight = null;
                }
            }
        }
        runInAction(() => {
            this.loading = false;
            this.loadingMsg = undefined;
        });
    };

    private wasResetSince(generation: number): boolean {
        return this.resetGeneration !== generation;
    }

    public isServiceReady(): boolean {
        return (
            this.walletServiceKeys?.privateKey !== undefined &&
            this.nwcWalletServices.size > 0 &&
            !this.error
        );
    }

    private async verifyServiceHealth(): Promise<void> {
        if (!this.walletServiceKeys?.privateKey) {
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.walletServiceKeysNotInitialized'
                )
            );
        }
        if (this.nwcWalletServices.size === 0) {
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.noRelaysAvailable'
                )
            );
        }
        try {
            if (BackendUtils.supportsNodeInfo()) {
                await this.nodeInfoStore.getNodeInfo();
            } else {
                await this.balanceStore.getLightningBalance(true);
            }
        } catch (error) {
            console.warn('NWC: Backend not accessible, but continuing:', error);
        }
    }

    /**
     * Creates a new NWC connection with the specified parameters.
     * @param params Configuration for the new connection.
     * @returns The connection URL or null if creation fails.
     * @throws Error if the connection name is invalid or the relay is unavailable.
     */
    @action
    public createConnection = async (
        params: CreateConnectionParams
    ): Promise<string> => {
        try {
            if (!params.name.trim()) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.connectionNameRequired'
                    )
                );
            }
            const { connection: existingConnection } = this.getConnection({
                connectionName: params.name
            });
            if (existingConnection) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.connectionNameExists'
                    )
                );
            }

            if (!this.walletServiceKeys?.privateKey) {
                await this.loadWalletServiceKeys();
            }
            if (
                BackendUtils.supportsNodeInfo() &&
                !this.getCurrentWalletPubkey()
            ) {
                await this.nodeInfoStore.getNodeInfo();
            }
            const nodePubkey = this.getCurrentWalletPubkey();
            const { implementation } = this.settingsStore;
            if (!nodePubkey) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
                    )
                );
            }

            await this.ensureRelayService(
                params.relayUrl,
                'connection creation'
            );

            const { connectionUrl, connectionPrivateKey, connectionPublicKey } =
                this.generateConnectionSecret(params.relayUrl);

            let expiresAt = params.expiresAt;
            let customExpiryValue = params.customExpiryValue;
            let customExpiryUnit = params.customExpiryUnit;
            let expiryPreset = params.expiryPreset;
            if (params.id && params.createdAt) {
                const refreshed = NostrConnectUtils.refreshExpiryForRegenerate({
                    expiresAt: params.expiresAt,
                    createdAt: params.createdAt,
                    expiryPreset: params.expiryPreset,
                    customExpiryValue: params.customExpiryValue,
                    customExpiryUnit: params.customExpiryUnit
                });
                expiresAt = refreshed.expiresAt;
                customExpiryValue = refreshed.customExpiryValue;
                customExpiryUnit = refreshed.customExpiryUnit;
                expiryPreset = refreshed.expiryPreset;
            }

            const connectionData = {
                id: params.id || uuidv4(),
                name: params.name.trim(),
                pubkey: connectionPublicKey,
                relayUrl: params.relayUrl,
                permissions:
                    params.permissions ||
                    NostrConnectUtils.getFullAccessPermissions(),
                totalSpendSats:
                    params.totalSpendSats !== undefined
                        ? params.totalSpendSats
                        : 0,
                createdAt: new Date(),
                maxAmountSats: params.budgetAmount,
                budgetRenewal: params.budgetRenewal || BudgetRenewalType.Never,
                expiresAt,
                lastBudgetReset:
                    params.lastBudgetReset !== undefined
                        ? params.lastBudgetReset
                        : params.budgetAmount
                        ? new Date()
                        : undefined,
                customExpiryValue,
                customExpiryUnit,
                expiryPreset,
                nodePubkey,
                implementation,
                walletConfigId: NostrConnectUtils.getWalletConfigId(
                    this.settingsStore
                ),
                activity: params.activity || []
            };

            const connection = new NWCConnection(connectionData);
            await this.storeClientKeys(
                connectionPublicKey,
                connectionPrivateKey
            );
            runInAction(() => {
                this.connections.unshift(connection);
            });
            await this.saveConnections();
            await this.subscribeToConnection(connection);
            this.ensureIOSNWCBackgroundMonitoring();
            return connectionUrl;
        } catch (error: any) {
            throw error;
        }
    };

    /**
     * Delete an existing NWC connection and cleans up associated resources.
     * @param connectionId The unique identifier of the connection to delete.
     * @returns Promise<boolean> - True if deletion was successful, false otherwise.
     * @throws Error if the connection is not found or deletion fails.
     */
    @action
    public deleteConnection = async (connectionId: string) => {
        try {
            const { connection } = this.getConnection({ connectionId });
            if (!connection) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.connectionNotFound'
                    )
                );
            }
            this.pushPendingMutation(connectionId, 'delete');
            try {
                const relayUrl = connection.relayUrl;
                const hadActiveSubscription =
                    this.activeSubscriptions.has(connectionId);
                this.unsubscribeFromConnection(connectionId);
                this.lastPendingPaymentStatusFetchByConnection.delete(
                    connectionId
                );
                this.lastPendingInvoiceStatusFetchByConnection.delete(
                    connectionId
                );
                this.makeInvoiceTimestampsByConnection.delete(connectionId);
                this.requestMarks.delete(connectionId);
                let hadInFlight = false;
                if (this.inFlightHandlersByConnection.get(connectionId)?.size) {
                    runInAction(() => {
                        this.waitingForInFlightHandlers = true;
                    });
                    try {
                        hadInFlight = await this.awaitInFlightHandlers(
                            connectionId
                        );
                    } finally {
                        runInAction(() => {
                            this.waitingForInFlightHandlers = false;
                        });
                    }
                }
                await this.deleteClientKeys(connection.pubkey);
                const { index: liveIndex } = this.getConnection({
                    connectionId
                });
                this.deletedConnectionIds.add(connectionId);
                runInAction(() => {
                    if (liveIndex !== -1) {
                        this.connections.splice(liveIndex, 1);
                    }
                });
                // Defer when a handler was in flight or the connection had been
                // subscribed: the SDK may still be flushing the NIP-47 response.
                if (hadInFlight || hadActiveSubscription) {
                    this.scheduleReleaseUnusedRelayService(relayUrl);
                } else {
                    this.releaseUnusedRelayService(relayUrl);
                }
                await this.saveConnections();
            } finally {
                // Pop only our own 'delete' entry: a concurrent update/rotate
                // that pushed its own marker while this delete was in flight
                // (see updateConnection) keeps its marker in the list.
                this.popPendingMutation(connectionId, 'delete');
            }
        } catch (error: any) {
            runInAction(() => {
                this.setError(
                    error?.message ||
                        localeString(
                            'stores.NostrWalletConnectStore.error.failedToDeleteConnection'
                        )
                );
            });

            throw error;
        }
    };

    /**
     * Stops the service and deletes every connection of the current wallet,
     * including its client key. Called when the wallet's config is deleted,
     * before the config is removed: connections are matched by the wallet's
     * node pubkey and implementation, which are only known while it is the
     * current wallet.
     */
    public deleteCurrentWalletConnections = async (): Promise<void> => {
        await this.reset(true);
        await this.loadConnections();
        for (const { id } of [...this.connections]) {
            await this.deleteConnection(id);
        }
    };

    /**
     * Deletes the stored connections and client keys of a wallet config
     * that is not the current wallet, when that config is deleted. They are
     * matched by the wallet config id stamped on them when the wallet last
     * loaded them (loadConnections); connections not loaded since carry no
     * id and stay until the last wallet is deleted. Skipped when a
     * remaining config has the same id (a duplicated wallet), since the
     * connections are that wallet's too.
     */
    public deleteWalletConfigConnections = async (
        node: WalletConfigFields | undefined,
        remainingNodes: WalletConfigFields[]
    ): Promise<void> => {
        const walletConfigId = NostrConnectUtils.getWalletConfigId(node);
        if (
            !walletConfigId ||
            remainingNodes.some(
                (other) =>
                    NostrConnectUtils.getWalletConfigId(other) ===
                    walletConfigId
            )
        ) {
            return;
        }
        const deleted = await this.withConnectionsWrite(async () => {
            const connectionsData = await Storage.getItem(NWC_CONNECTIONS_KEY);
            if (!connectionsData) return [];
            const stored: NWCConnectionData[] = JSON.parse(connectionsData);
            const matched = stored.filter(
                (c) =>
                    c.walletConfigId === walletConfigId &&
                    !this.connectionBelongsToCurrentWallet(c)
            );
            if (matched.length > 0) {
                await Storage.setItem(
                    NWC_CONNECTIONS_KEY,
                    JSON.stringify(stored.filter((c) => !matched.includes(c)))
                );
            }
            return matched;
        });
        if (deleted.length === 0) return;
        const storedKeys = await Storage.getItem(NWC_CLIENT_KEYS);
        if (storedKeys) {
            const keys: ClientKeys = JSON.parse(storedKeys);
            for (const { pubkey } of deleted) {
                delete keys[pubkey];
            }
            await Storage.setItem(NWC_CLIENT_KEYS, JSON.stringify(keys));
        }
    };

    /**
     * Moves connections to a wallet config's new id when the config is
     * edited, so deleteWalletConfigConnections still finds them after a
     * change of host, port or account while the wallet is not current.
     * Skipped when a remaining config still has the old id (a duplicated
     * wallet), since the connections are that wallet's too.
     */
    public rekeyWalletConfigConnections = async (
        oldNode: WalletConfigFields | undefined,
        newNode: WalletConfigFields,
        remainingNodes: WalletConfigFields[]
    ): Promise<void> => {
        const oldId = NostrConnectUtils.getWalletConfigId(oldNode);
        const newId = NostrConnectUtils.getWalletConfigId(newNode);
        if (
            !oldId ||
            oldId === newId ||
            remainingNodes.some(
                (other) => NostrConnectUtils.getWalletConfigId(other) === oldId
            )
        ) {
            return;
        }
        // In-memory connections of the current wallet are written back by
        // saveConnections, so they have to carry the new id too
        runInAction(() => {
            for (const connection of this.connections) {
                if (connection.walletConfigId === oldId) {
                    connection.walletConfigId = newId;
                }
            }
        });
        await this.withConnectionsWrite(async () => {
            const connectionsData = await Storage.getItem(NWC_CONNECTIONS_KEY);
            if (!connectionsData) return;
            const stored: NWCConnectionData[] = JSON.parse(connectionsData);
            if (!stored.some((c) => c.walletConfigId === oldId)) return;
            await Storage.setItem(
                NWC_CONNECTIONS_KEY,
                JSON.stringify(
                    stored.map((c) =>
                        c.walletConfigId === oldId
                            ? { ...c, walletConfigId: newId }
                            : c
                    )
                )
            );
        });
    };

    /**
     * Stops the service and removes all stored NWC connections, client keys
     * and service keys. Called when the last wallet config is deleted, so
     * connections that could not be matched to their wallet when it was
     * deleted (no wallet config id yet) do not remain.
     */
    public deleteAllConnectionData = async (): Promise<void> => {
        await this.reset(true);
        runInAction(() => {
            this.connections = [];
        });
        await this.withConnectionsWrite(() =>
            Storage.removeItem(NWC_CONNECTIONS_KEY)
        );
        await Storage.removeItem(NWC_CLIENT_KEYS);
        await Storage.removeItem(NWC_SERVICE_KEYS);
        this.processedEventIds.clear();
        this.requestMarks.clear();
        await this._processedEventsWrite;
        await Storage.removeItem(NWC_PROCESSED_EVENTS_KEY);
    };

    /**
     * Update an existing NWC connection with new parameters.
     * @param connectionId The unique identifier of the connection to update.
     * @param updates Partial object containing the fields to update.
     * @returns Promise<boolean> - True if update was successful, false otherwise.
     * @throws Error if the connection is not found, name is invalid or duplicate, or update fails.
     */
    @action
    public updateConnection = async (
        connectionId: string,
        updates: Partial<NWCConnection>
    ): Promise<{ nostrUrl?: string; success: boolean }> => {
        try {
            runInAction(() => {
                this.error = false;
            });
            const { connection } = this.getConnection({ connectionId });
            if (!connection) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.connectionNotFound'
                    )
                );
            }
            // An expired connection is unsubscribed, see withGlobalHandler
            const wasExpired = connection.isExpiredNow();
            if (updates.name !== undefined) {
                const newName =
                    typeof updates.name === 'string' ? updates.name.trim() : '';
                if (!newName) {
                    throw new Error(
                        localeString(
                            'stores.NostrWalletConnectStore.error.connectionNameRequired'
                        )
                    );
                }
                const { connection: sameName } = this.getConnection({
                    connectionName: newName
                });
                if (sameName && sameName.id !== connectionId) {
                    throw new Error(
                        localeString(
                            'stores.NostrWalletConnectStore.error.connectionNameExists'
                        )
                    );
                }
                updates.name = newName;
            }
            const oldPubkey = connection.pubkey;
            const oldRelayUrl = connection.relayUrl;
            const newRelayUrl = updates.relayUrl;
            const relayUrlChanged = !!(
                newRelayUrl && newRelayUrl !== oldRelayUrl
            );

            // Fallible rotation work runs before unsubscribe so a failed attempt
            // leaves relayUrl and the live subscription unchanged; retries still
            // detect the change and return a new pairing URL.
            let rotatedSecret:
                | {
                      connectionUrl: string;
                      connectionPrivateKey: string;
                      connectionPublicKey: string;
                  }
                | undefined;

            // A relay change rotates the client pubkey (see below) and
            // permanently invalidates the old pairing once it commits, so it
            // is marked 'rotate' and treated like a delete by withGlobalHandler
            // rather than the retryable 'update' signal.
            const ownMutationKind: PendingConnectionMutation = relayUrlChanged
                ? 'rotate'
                : 'update';
            // Push our own marker regardless of what else is pending: a
            // concurrent delete/rotate keeps its own entry in the list (see
            // mutationRejection, which reports the most severe kind present),
            // and a second overlapping update/rotate gets its own entry too
            // so this mutation's finally can't clear it out early.
            this.pushPendingMutation(connectionId, ownMutationKind);
            try {
                const hadActiveSubscription =
                    this.activeSubscriptions.has(connectionId);

                const hadInFlight = await this.awaitInFlightHandlers(
                    connectionId
                );

                if (relayUrlChanged) {
                    if (!this.walletServiceKeys?.privateKey) {
                        await this.loadWalletServiceKeys();
                    }

                    rotatedSecret = this.generateConnectionSecret(newRelayUrl!);
                    await this.storeClientKeys(
                        rotatedSecret.connectionPublicKey,
                        rotatedSecret.connectionPrivateKey
                    );

                    await this.ensureRelayService(
                        newRelayUrl!,
                        'connection update'
                    );

                    this.unsubscribeFromConnection(connectionId);
                }

                // The connections may have been reloaded while in-flight
                // requests finished, so update the stored object
                const stored = this.storedConnection(connection);
                runInAction(() => {
                    // a connection saved without a renewal never renews, so
                    // the form sending Never for it is not a change
                    const oldBudgetRenewal =
                        stored.budgetRenewal ?? BudgetRenewalType.Never;
                    const newBudgetRenewal = updates.budgetRenewal;

                    // Read before the assign, or an added or removed budget
                    // is never seen as a change
                    const hadBudget = stored.hasBudgetLimit;
                    Object.assign(stored, updates);
                    if (rotatedSecret) {
                        stored.pubkey = rotatedSecret.connectionPublicKey;
                    }

                    // An update that omits maxAmountSats leaves the limit as is
                    const hasBudget = stored.hasBudgetLimit;
                    const budgetRenewalChanged =
                        newBudgetRenewal !== undefined &&
                        newBudgetRenewal !== oldBudgetRenewal;

                    if (!hadBudget && hasBudget) {
                        stored.resetBudget();
                    } else if (hadBudget && !hasBudget) {
                        stored.lastBudgetReset = undefined;
                        stored.totalSpendSats = 0;
                    } else if (hasBudget && budgetRenewalChanged) {
                        stored.resetBudget();
                    }
                    this.findAndUpdateConnection(stored);
                });

                // An update that extends an expired connection brings it back
                const revived = wasExpired && !stored.isExpiredNow();

                if (relayUrlChanged) {
                    if (hadInFlight || hadActiveSubscription) {
                        this.scheduleReleaseUnusedRelayService(oldRelayUrl);
                    } else {
                        this.releaseUnusedRelayService(oldRelayUrl);
                    }
                }

                if (relayUrlChanged && rotatedSecret) {
                    // Rotation (new key stored + pubkey rebound) is already durable.
                    // If subscribe/save fails here, still return the pairing URL so
                    // the UI can show the QR; subscription recovers on restart.
                    try {
                        await this.subscribeToConnection(stored);
                        await this.saveConnections();
                        if (revived) await this.startRevivedConnection();
                    } catch (error) {
                        console.warn(
                            'NWC: Relay change rotation persisted but subscribe/save failed; returning pairing URL anyway:',
                            error
                        );
                    }
                    await this.deleteClientKeys(oldPubkey);

                    return {
                        nostrUrl: rotatedSecret.connectionUrl,
                        success: true
                    };
                }

                // Its relay has no wallet service when no active connection
                // used it as the service started
                if (revived) {
                    await this.ensureRelayService(
                        stored.relayUrl,
                        'connection update'
                    );
                }
                // Subscribe here even when the service is not initialized: a
                // start that is still running may have passed its subscribe
                // step already
                await this.subscribeToConnection(stored);
                if (revived) {
                    // The update's own save is debounced; write it before a
                    // start, which can take a while (budgets wait on the
                    // balance)
                    if (!this.isInitialized) await this.saveConnections();
                    await this.startRevivedConnection();
                }
                return { success: true };
            } finally {
                // Pop only our own entry: a concurrent delete or another
                // overlapping update/rotate keeps its marker in the list
                // until its own finally runs.
                this.popPendingMutation(connectionId, ownMutationKind);
            }
        } catch (error: any) {
            console.error('Failed to update NWC connection:', error);
            runInAction(() => {
                this.setError(
                    (error as Error).message ||
                        localeString(
                            'stores.NostrWalletConnectStore.error.failedToUpdateConnection'
                        )
                );
            });
            return { success: false };
        }
    };
    /** Stable node pubkey used to scope NWC connections to the active node/account. */
    private getCurrentWalletPubkey(): string {
        const nodeId = this.nodeInfoStore.nodeInfo?.nodeId;
        if (nodeId) return nodeId;

        const { implementation, lndhubUrl, username } = this.settingsStore;
        if (implementation === 'lndhub' && lndhubUrl && username) {
            return `lndhub:${lndhubUrl}:${username}`;
        }
        return '';
    }

    private connectionBelongsToCurrentWallet(
        connection: Pick<NWCConnectionData, 'nodePubkey' | 'implementation'>
    ): boolean {
        const currentNodePubkey = this.getCurrentWalletPubkey();
        if (!currentNodePubkey || !connection.nodePubkey) {
            return false;
        }
        return (
            connection.implementation === this.settingsStore.implementation &&
            connection.nodePubkey === currentNodePubkey
        );
    }

    private hasWalletContext(): boolean {
        return Boolean(
            this.settingsStore.implementation && this.getCurrentWalletPubkey()
        );
    }

    @action
    public loadConnections = async () => {
        // storage lags behind memory while a save is scheduled; write it
        // first so the reload doesn't drop changes such as a budget debit
        await this.flushScheduledSave();
        try {
            const connectionsData = await Storage.getItem(NWC_CONNECTIONS_KEY);
            const connections = connectionsData
                ? JSON.parse(connectionsData)
                : undefined;
            this.connectionsLoadFailed = false;
            if (connections) {
                void this.pruneProcessedEventIds(
                    new Set(connections.map((c: NWCConnectionData) => c.id))
                ).catch((error) =>
                    console.error(
                        'NWC: failed to prune processed event ids:',
                        error
                    )
                );
                // Stamp the current wallet config on its connections, so
                // they can be deleted with that config while another
                // wallet is current (deleteWalletConfigConnections)
                const walletConfigId = NostrConnectUtils.getWalletConfigId(
                    this.settingsStore
                );
                let stamped = false;
                runInAction(() => {
                    const filtered = this.hasWalletContext()
                        ? connections.filter((c: NWCConnectionData) =>
                              this.connectionBelongsToCurrentWallet(c)
                          )
                        : [];

                    // Keep the object of a connection already in memory: the
                    // subscribed request handlers are bound to it and debit
                    // it, and saveConnections writes from it. A new object
                    // would let updateConnection save over those debits.
                    const inMemory = new Map(
                        this.connections.map((c) => [c.id, c])
                    );
                    this.connections = filtered.map(
                        (data: NWCConnectionData) => {
                            const needsStamp =
                                !!walletConfigId &&
                                data.walletConfigId !== walletConfigId;
                            if (needsStamp) stamped = true;
                            const existing = inMemory.get(data.id);
                            if (existing) {
                                if (needsStamp) {
                                    existing.walletConfigId = walletConfigId;
                                }
                                return existing;
                            }
                            return new NWCConnection(
                                needsStamp ? { ...data, walletConfigId } : data
                            );
                        }
                    );
                });
                if (stamped) this.scheduleSave();
                await this.checkAndResetAllBudgets();
            } else {
                runInAction(() => {
                    this.connections = [];
                });
                console.log('NWC: No connections found in storage');
            }
        } catch (error: any) {
            console.error('Failed to load NWC connections:', error);
            this.connectionsLoadFailed = true;
            runInAction(() => {
                this.connections = [];
                this.setError(
                    localeString(
                        'stores.NostrWalletConnectStore.error.failedToLoadConnections'
                    )
                );
            });
        }
    };
    private cancelScheduledSave(): void {
        if (this._scheduledSave !== null) {
            clearTimeout(this._scheduledSave);
            this._scheduledSave = null;
        }
    }
    // Leave a scheduled save in place: it writes the state as of when it
    // fires, so every change reaches storage within
    // SAVE_CONNECTIONS_DEBOUNCE_MS. Restarting the timer on each call would
    // let a steady stream of requests (each marks its connection as used)
    // put off the save indefinitely.
    private scheduleSave({ retry = true } = {}): void {
        if (this._scheduledSave !== null) {
            // a change made while a retry is pending gets its own retry
            if (retry) this._scheduledSaveRetries = true;
            return;
        }
        this._scheduledSaveRetries = retry;
        this._scheduledSave = setTimeout(() => {
            this._scheduledSave = null;
            void this.writeScheduledSave({
                retry: this._scheduledSaveRetries
            });
        }, SAVE_CONNECTIONS_DEBOUNCE_MS);
    }
    private async flushScheduledSave(): Promise<void> {
        if (this._scheduledSave === null) return;
        this.cancelScheduledSave();
        await this.writeScheduledSave({ retry: true });
    }
    // If the write fails, the changes are still only in memory, so write
    // them once more on the timer
    private async writeScheduledSave({ retry }: { retry: boolean }) {
        try {
            await this.saveConnections();
        } catch (err) {
            console.error('NWC: scheduled save failed:', err);
            if (retry) this.scheduleSave({ retry: false });
        }
    }

    /**
     * Runs a read-modify-write of the stored connections after the ones
     * already queued. Without it, a save that read the records before a
     * wallet's connections were deleted writes them back after.
     */
    private withConnectionsWrite<T>(write: () => Promise<T>): Promise<T> {
        const run = this._connectionsWrite.then(write);
        this._connectionsWrite = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    @action
    public saveConnections = async () => {
        this.cancelScheduledSave();
        try {
            await this.withConnectionsWrite(async () => {
                const existingData = await Storage.getItem(NWC_CONNECTIONS_KEY);
                const allConnections: any[] = existingData
                    ? JSON.parse(existingData)
                    : [];
                // After a reset for a wallet switch, memory holds the
                // previous wallet's connections until the next load.
                // Replacing the current wallet's records with them would
                // remove its connections, so only update their own records.
                // The same applies after a load that could not read storage:
                // memory is empty then, and replacing would remove every
                // stored connection of the current wallet. A deleted
                // connection's record is removed either way: kept, it
                // would be subscribed again on the next load.
                const replacesCurrentWallet =
                    !this.connectionsLoadFailed &&
                    this.connections.every((c) =>
                        this.connectionBelongsToCurrentWallet(c)
                    );
                const deletedIds = new Set(this.deletedConnectionIds);
                const filteredExisting = allConnections.filter(
                    (c: NWCConnectionData) =>
                        !deletedIds.has(c.id) &&
                        !(
                            replacesCurrentWallet &&
                            this.connectionBelongsToCurrentWallet(c)
                        )
                );
                const mergedConnections = [
                    ...filteredExisting,
                    ...this.connections
                ];
                const dedupedById = new Map<string, any>();
                for (const conn of mergedConnections) {
                    if (conn && conn.id) {
                        dedupedById.set(conn.id, conn);
                    }
                }
                await Storage.setItem(
                    NWC_CONNECTIONS_KEY,
                    JSON.stringify(Array.from(dedupedById.values()))
                );
                for (const id of deletedIds) {
                    this.deletedConnectionIds.delete(id);
                }
            });
        } catch (error: any) {
            console.error('Failed to save NWC connections:', error);
            runInAction(() => {
                this.setError(
                    localeString(
                        'stores.NostrWalletConnectStore.error.failedToSaveConnections'
                    )
                );
            });
            throw error;
        }
    };

    public getConnection = ({
        connectionId,
        connectionName
    }: {
        connectionId?: string;
        connectionName?: string;
    }): { connection: NWCConnection | undefined; index: number } => {
        const index = this.connections.findIndex((c) => {
            if (!this.connectionBelongsToCurrentWallet(c)) return false;
            if (connectionId) return c.id === connectionId;
            if (connectionName) return c.name === connectionName;
            return false;
        });
        const connection = index !== -1 ? this.connections[index] : undefined;
        return { connection, index };
    };

    /**
     * Rebuilds a connection's pairing URL from persisted state (the stored
     * client private key, the wallet service pubkey, and the connection's
     * relay) so it can be viewed again after the QR screen shown at
     * create/regenerate time has been dismissed. Nothing about the URL is
     * ephemeral except the route param that originally carried it. The
     * lud16 param reflects the current lud16Enabled setting and lightning
     * address, not whatever was in effect when the connection was created.
     * Returns null if the connection, its client key, or the wallet
     * service keys can no longer be found (e.g. it was created before
     * client keys were persisted) rather than regenerating anything, since
     * this is a read-only path.
     */
    public getConnectionUrl = async (
        connectionId: string
    ): Promise<string | null> => {
        const { connection } = this.getConnection({ connectionId });
        if (!connection) return null;

        if (!this.walletServiceKeys?.publicKey) return null;

        const clientPrivateKey = await this.getClientPrivateKey(
            connection.pubkey
        );
        if (!clientPrivateKey) return null;

        const lud16 = this.lud16Enabled ? this.getLightningAddress() : null;

        return NostrConnectUtils.buildWalletConnectConnectionUrl(
            this.walletServiceKeys.publicKey,
            connection.relayUrl,
            clientPrivateKey,
            lud16
        );
    };

    public getActivities = async (
        connectionId: string
    ): Promise<{ name: string; activity: ConnectionActivity[] }> => {
        const { connection } = this.getConnection({ connectionId });
        if (!connection) {
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.connectionNotFound'
                )
            );
        }
        if (connection.activity.length === 0)
            return { name: connection.name, activity: [] };

        const locale = this.settingsStore.settings.locale;
        const cashuInvoices = this.cashuStore.invoices || [];
        const firstCashuPaidByPaymentRequest = new Map<string, boolean>();
        const paymentRequestFirstMatchNotCashu = new Set<string>();
        for (const inv of cashuInvoices) {
            const pr = inv.getPaymentRequest;
            if (
                firstCashuPaidByPaymentRequest.has(pr) ||
                paymentRequestFirstMatchNotCashu.has(pr)
            ) {
                continue;
            }
            if (inv instanceof CashuInvoice) {
                firstCashuPaidByPaymentRequest.set(pr, inv.isPaid);
            } else {
                paymentRequestFirstMatchNotCashu.add(pr);
            }
        }
        const pendingLightningInvoiceActivities: ConnectionActivity[] = [];
        const pendingCashuInvoiceActivities: ConnectionActivity[] = [];

        for (const activity of connection.activity) {
            if (activity?.invoice) {
                runInAction(() => {
                    activity.invoice =
                        activity.payment_source == 'cashu'
                            ? new CashuInvoice(activity.invoice)
                            : new Invoice(activity.invoice);
                });
                activity.invoice.determineFormattedRemainingTimeUntilExpiry(
                    locale
                );
                activity.invoice.determineFormattedOriginalTimeUntilExpiry(
                    locale
                );
                if (
                    activity.type === 'make_invoice' &&
                    activity.status === 'pending'
                ) {
                    const pr = activity.invoice.getPaymentRequest;
                    if (activity.payment_source === 'cashu') {
                        const invoiceAlreadyPaid =
                            !paymentRequestFirstMatchNotCashu.has(pr) &&
                            firstCashuPaidByPaymentRequest.get(pr) === true;
                        if (invoiceAlreadyPaid) {
                            const paidInvoice = cashuInvoices.find(
                                (inv) =>
                                    inv.getPaymentRequest === pr && inv.isPaid
                            );
                            this.settleMakeInvoice(connection, activity, () => {
                                activity.status = 'success';
                                if (paidInvoice) {
                                    activity.invoice = paidInvoice;
                                }
                            });
                        } else if (activity.invoice.isExpired) {
                            runInAction(() => {
                                activity.status = 'expired';
                            });
                        } else {
                            pendingCashuInvoiceActivities.push(activity);
                        }
                    } else {
                        pendingLightningInvoiceActivities.push(activity);
                    }
                }
            }
            if (activity?.payment) {
                runInAction(() => {
                    activity.payment =
                        activity.payment_source === 'cashu'
                            ? new CashuPayment(activity.payment)
                            : new Payment(activity.payment);
                });
            }
        }

        if (pendingLightningInvoiceActivities.length > 0) {
            await Promise.all(
                pendingLightningInvoiceActivities.map((activity) =>
                    this.reconcilePendingLightningMakeInvoice(
                        connection,
                        activity
                    )
                )
            );
        }

        const stalePaidLightningInvoiceActivities = connection.activity.filter(
            (activity) => {
                if (
                    activity.type !== 'make_invoice' ||
                    activity.status !== 'success' ||
                    activity.payment_source === 'cashu'
                ) {
                    return false;
                }
                const invoice = NostrConnectUtils.coerceLightningInvoice(
                    activity.invoice
                );
                return !!invoice && !invoice.isPaid;
            }
        );
        if (stalePaidLightningInvoiceActivities.length > 0) {
            await Promise.all(
                stalePaidLightningInvoiceActivities.map((activity) =>
                    this.backfillStalePaidLightningMakeInvoice(activity)
                )
            );
        }

        if (
            pendingCashuInvoiceActivities.length > 0 &&
            this.isCashuConfigured &&
            this.shouldRefreshPendingCashuInvoices(
                connectionId,
                pendingCashuInvoiceActivities
            )
        ) {
            await Promise.all(
                pendingCashuInvoiceActivities.map((activity) =>
                    this.reconcilePendingCashuMakeInvoice(connection, activity)
                )
            );
            this.lastPendingInvoiceStatusFetchByConnection.set(
                connectionId,
                Date.now()
            );
        }

        await this.reconcilePendingPayInvoiceActivities(connection);

        runInAction(() => {
            connection.activity = connection.activity.filter((activity) => {
                const isInvalidFailure =
                    activity.status === 'failed' &&
                    NostrConnectUtils.isIgnorableError(activity.error || '');
                return !isInvalidFailure;
            });
        });
        this.scheduleSave();
        return { name: connection.name, activity: connection.activity };
    };

    /**
     * Re-checks pending make_invoice activities across connections so list
     * totals (received amounts) reflect invoices paid since the last visit
     * without opening each connection's activity screen.
     *
     * Locally-expired invoices are still looked up before being closed: one
     * paid while the app was away may have passed its expiry since. Each
     * refresh checks a bounded batch, least recently checked first, so older
     * invoices are not starved by newer ones. Cashu lookups follow the same
     * min-age and per-connection debounce as the activity screen.
     *
     * Single-flight: a call made while one is running queues one trailing
     * run, so a call that arrives mid-run is not dropped.
     * Calls within PENDING_PAYMENT_STATUS_REFRESH_MS of the last run are
     * skipped unless `force` is set (pull-to-refresh).
     */
    public refreshPendingMakeInvoices = async (
        options: { force?: boolean } = {}
    ): Promise<void> => {
        if (this.pendingMakeInvoiceRefresh) {
            this.pendingMakeInvoiceRefreshQueued = true;
            return this.pendingMakeInvoiceRefresh;
        }

        if (
            !options.force &&
            Date.now() - this.lastPendingMakeInvoiceRefreshAt <
                PENDING_PAYMENT_STATUS_REFRESH_MS
        ) {
            return;
        }

        this.pendingMakeInvoiceRefresh = (async () => {
            try {
                this.pendingMakeInvoiceCheckedThisCycle = new WeakSet();
                do {
                    this.pendingMakeInvoiceRefreshQueued = false;
                    this.lastPendingMakeInvoiceRefreshAt = Date.now();
                    await this.runPendingMakeInvoiceRefresh();
                } while (this.pendingMakeInvoiceRefreshQueued);
            } finally {
                this.pendingMakeInvoiceRefresh = null;
            }
        })();
        return this.pendingMakeInvoiceRefresh;
    };

    private async runPendingMakeInvoiceRefresh(): Promise<void> {
        if (!this.hasWalletContext()) return;
        // The lookups below take a while. A save after a wallet switch would
        // write the previous wallet's connections over the new wallet's.
        const isCurrent = this.getWalletGuard();

        const MAX_PENDING_CHECKS = 20;
        const candidates: {
            key: string;
            connectionId: string;
            connection: NWCConnection;
            activity: ConnectionActivity;
            createdAtMs: number;
        }[] = [];
        let changed = false;

        for (const connection of this.connections) {
            // After a wallet switch this.connections still holds the
            // previous wallet's objects until they are reloaded: their
            // invoices must not be looked up on the new wallet's node
            if (!this.connectionBelongsToCurrentWallet(connection)) continue;
            const pendingCashu = connection.activity.filter(
                (activity) =>
                    activity.type === 'make_invoice' &&
                    activity.status === 'pending' &&
                    !!activity.invoice &&
                    activity.payment_source === 'cashu'
            );
            const cashuDue =
                this.isCashuConfigured &&
                pendingCashu.length > 0 &&
                this.shouldRefreshPendingCashuInvoices(
                    connection.id,
                    pendingCashu
                );

            for (const activity of connection.activity) {
                if (
                    activity.type !== 'make_invoice' ||
                    activity.status !== 'pending' ||
                    !activity.invoice
                ) {
                    continue;
                }
                if (activity.payment_source === 'cashu' && !cashuDue) {
                    continue;
                }
                if (this.pendingMakeInvoiceCheckedThisCycle.has(activity)) {
                    continue;
                }
                const createdAtMs = activity.createdAt
                    ? new Date(activity.createdAt).getTime()
                    : 0;
                candidates.push({
                    key: `${connection.id}:${activity.id}`,
                    connectionId: connection.id,
                    connection,
                    activity,
                    createdAtMs: Number.isFinite(createdAtMs) ? createdAtMs : 0
                });
            }
        }

        const candidateKeys = new Set(candidates.map((c) => c.key));
        for (const key of this.lastPendingMakeInvoiceCheckByKey.keys()) {
            if (!candidateKeys.has(key)) {
                this.lastPendingMakeInvoiceCheckByKey.delete(key);
            }
        }

        candidates.sort((x, y) => {
            const lastX = this.lastPendingMakeInvoiceCheckByKey.get(x.key) ?? 0;
            const lastY = this.lastPendingMakeInvoiceCheckByKey.get(y.key) ?? 0;
            if (lastX !== lastY) return lastX - lastY;
            return y.createdAtMs - x.createdAtMs;
        });

        const checkedAt = Date.now();
        const batch = candidates.slice(0, MAX_PENDING_CHECKS);
        for (const { connectionId, activity } of batch) {
            if (activity.payment_source === 'cashu') {
                this.lastPendingInvoiceStatusFetchByConnection.set(
                    connectionId,
                    checkedAt
                );
            }
        }

        await Promise.all(
            batch.map(async ({ key, activity, connection }) => {
                this.lastPendingMakeInvoiceCheckByKey.set(key, checkedAt);
                this.pendingMakeInvoiceCheckedThisCycle.add(activity);
                const statusBefore = activity.status;
                try {
                    if (
                        activity.payment_source === 'cashu' &&
                        !(activity.invoice instanceof CashuInvoice)
                    ) {
                        runInAction(() => {
                            activity.invoice = new CashuInvoice(
                                activity.invoice
                            );
                        });
                    }
                    await this.reconcilePendingMakeInvoiceActivity(
                        activity,
                        connection
                    );
                } catch (error) {
                    console.error(
                        'NWC: failed to refresh pending make_invoice:',
                        error
                    );
                }
                if (activity.status !== statusBefore) changed = true;
            })
        );

        if (changed && isCurrent()) this.scheduleSave();
    }

    /**
     * Releases the budget hold of a pay_invoice that has been pending for
     * a while (NostrConnectUtils.canReleasePayInvoiceHold), e.g. one the
     * node never lists because it failed after the client stopped waiting
     * (LndHub). The payment is still reconciled: if the node later lists
     * it as settled, it is debited then, even past the budget. Returns
     * whether the hold was released.
     */
    @action
    public releasePayInvoiceHold = (
        connectionId: string,
        activityId: string,
        paymentHash?: string
    ): boolean => {
        const { connection } = this.getConnection({ connectionId });
        if (!connection) return false;
        const activity = connection.findPayInvoiceActivity(
            activityId,
            paymentHash
        );
        if (
            !activity ||
            !NostrConnectUtils.canReleasePayInvoiceHold(activity)
        ) {
            return false;
        }
        activity.isHoldReleased = true;
        this.scheduleMaxBudgetRefresh();
        this.findAndUpdateConnection(connection);
        return true;
    };

    public refreshActivityInvoiceForNavigation = async (
        activity: ConnectionActivity
    ): Promise<Invoice | CashuInvoice | undefined> => {
        if (activity.type !== 'make_invoice' || !activity.invoice) {
            return activity.invoice ?? undefined;
        }

        if (
            activity.payment_source === 'cashu' &&
            activity.invoice instanceof CashuInvoice
        ) {
            const invoice = activity.invoice;
            if (invoice.isPaid) return invoice;

            const paid = this.cashuStore.invoices?.find(
                (inv) =>
                    inv.getPaymentRequest === invoice.getPaymentRequest &&
                    inv.isPaid
            );
            if (!paid) return invoice;

            this.settleMakeInvoice(
                this.connectionOfActivity(activity),
                activity,
                () => {
                    activity.invoice = paid;
                    activity.status = 'success';
                }
            );
            this.scheduleSave();
            return paid;
        }

        if (activity.invoice instanceof Invoice) {
            const invoice = activity.invoice;
            if (invoice.isPaid) return invoice;

            const refreshed = await this.refreshLightningInvoiceFromNode(
                invoice
            );
            if (!refreshed) return invoice;

            if (refreshed.isPaid) {
                this.settleMakeInvoice(
                    this.connectionOfActivity(activity),
                    activity,
                    () => {
                        activity.invoice = refreshed;
                        activity.status = 'success';
                    }
                );
            } else {
                runInAction(() => {
                    activity.invoice = refreshed;
                });
            }
            this.scheduleSave();
            return refreshed;
        }

        return activity.invoice;
    };

    @action
    private markConnectionUsed = async (
        connectionId: string
    ): Promise<boolean> => {
        const { connection } = this.getConnection({ connectionId });
        if (!connection) {
            return false;
        }
        const wasNeverUsed = !connection.lastUsed;

        if (wasNeverUsed) {
            this.startWaitingForConnection(connectionId);
        }
        runInAction(() => {
            connection.lastUsed = new Date();
        });
        try {
            if (wasNeverUsed) {
                await this.saveConnections();
            } else {
                this.scheduleSave();
            }
        } catch (err) {
            console.error('NWC: markConnectionUsed save failed:', err);
        }

        if (
            this.waitingForConnection &&
            this.currentConnectionId === connectionId
        ) {
            this.stopWaitingForConnection();
        }
        return true;
    };
    @action
    private findAndUpdateConnection(
        connection: NWCConnection,
        save: boolean = true
    ): void {
        // Never put the object back into this.connections: after a reload
        // it may be a stale copy, and replacing the stored one would drop
        // the changes made to it. Callers pass the stored connection.
        runInAction(() => {
            connection.syncWarnings(this.maxBudgetLimit);
        });
        if (save) {
            this.scheduleSave();
        }
    }
    private getLightningAddress(): string | null {
        if (!this.settingsStore.settings.lightningAddress?.enabled) {
            return null;
        }
        const lud16 = this.lightningAddressStore.lightningAddress?.trim();
        if (!lud16) {
            return null;
        }
        return lud16;
    }

    private generateConnectionSecret(relayUrl: string) {
        if (!this.walletServiceKeys?.publicKey) {
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.walletServicePublicKeyNotAvailable'
                )
            );
        }
        const lud16 = this.lud16Enabled ? this.getLightningAddress() : null;
        return NostrConnectUtils.generateConnectionSecret(
            this.walletServiceKeys.publicKey,
            relayUrl,
            lud16
        );
    }
    @action
    public startWaitingForConnection = (connectionId: string) => {
        this.waitingForConnection = true;
        this.currentConnectionId = connectionId;
    };

    @action
    public stopWaitingForConnection = () => {
        this.connectionJustSucceeded = true;
        this.waitingForConnection = false;
        this.currentConnectionId = undefined;

        setTimeout(() => {
            runInAction(() => {
                this.connectionJustSucceeded = false;
            });
        }, 100);
    };
    @action
    public cancelWaitingForConnection = () => {
        this.waitingForConnection = false;
        this.currentConnectionId = undefined;
    };

    // SUBSCRIPTION MANAGEMENT

    /**
     * Makes sure a connection on relayUrl can be subscribed: the relay has a
     * wallet service, and the wallet service info is published there. A
     * relay no active connection used when the service started has neither.
     */
    private async ensureRelayService(
        relayUrl: string,
        purpose: string
    ): Promise<void> {
        if (!this.nwcWalletServices.has(relayUrl)) {
            this.nwcWalletServices.set(
                relayUrl,
                this.createWalletService(relayUrl)
            );
        }
        if (this.publishedRelays.has(relayUrl)) return;
        const nwcWalletService = this.nwcWalletServices.get(relayUrl);
        if (!nwcWalletService || !this.walletServiceKeys?.privateKey) return;
        try {
            await this.publishWalletServiceInfoWithRetry(
                nwcWalletService,
                relayUrl
            );
            await new Promise((resolve) => setTimeout(resolve, 500));
        } catch (error) {
            console.warn(
                `NWC: Failed to publish wallet service info to relay ${relayUrl} before ${purpose}:`,
                error
            );
        }
    }

    /**
     * Finishes bringing back a connection an update extended past its
     * expiry. The service does not start when no connection is active, so
     * start it now, as the app does at launch: relays, budgets and the
     * reconnection and app state listeners. Callers subscribe the
     * connection themselves, since a start already running may have passed
     * its subscribe step. Otherwise the iOS background monitoring may still
     * have to start.
     */
    private async startRevivedConnection(): Promise<void> {
        if (!this.isInitialized) {
            await this.initializeService();
            return;
        }
        this.ensureIOSNWCBackgroundMonitoring();
    }

    private async subscribeToConnection(
        connection: NWCConnection,
        retryIfJoinedFails = true
    ): Promise<void> {
        if (!this.isServiceReady()) {
            runInAction(() => {
                this.error = true;
                this.errorMessage = localeString(
                    'stores.NostrWalletConnectStore.error.serviceNotReady'
                );
            });
            return;
        }
        let attempt: SubscribeAttempt | undefined;
        let finish = () => {};
        try {
            const serviceSecretKey = this.walletServiceKeys?.privateKey;
            const nwcWalletService = this.nwcWalletServices.get(
                connection.relayUrl
            );
            const handlerConfig = [
                this.isCashuConfigured,
                BackendUtils.supportsMessageSigning(),
                ...[...(connection.permissions ?? [])].sort()
            ].join(',');
            const pending = this.subscribeAttempts.get(connection.id);
            if (
                pending &&
                pending.pubkey === connection.pubkey &&
                pending.secretKey === serviceSecretKey &&
                pending.service === nwcWalletService &&
                pending.handlerConfig === handlerConfig
            ) {
                // The in-flight attempt opens the same subscription, so wait
                // for it instead of replacing it: a replacement that failed
                // would leave the connection with no subscription at all.
                await pending.done;
                if (
                    !pending.failed ||
                    !retryIfJoinedFails ||
                    this.activeSubscriptions.has(connection.id)
                ) {
                    return;
                }
                // It failed, so try once more for this caller. Callers that
                // waited on the same attempt join this retry, and the stored
                // connection is used so they all match it.
                const { connection: stored } = this.getConnection({
                    connectionId: connection.id
                });
                if (!stored || !this.isServiceReady()) return;
                return await this.subscribeToConnection(stored, false);
            }
            attempt = {
                pubkey: connection.pubkey,
                secretKey: serviceSecretKey,
                service: nwcWalletService,
                handlerConfig,
                done: new Promise<void>((resolve) => {
                    finish = resolve;
                })
            };
            this.cancelScheduledRelayRelease(connection.relayUrl);
            this.unsubscribeFromConnection(connection.id);
            this.subscribeAttempts.set(connection.id, attempt);

            if (!serviceSecretKey) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.walletServiceKeyNotFound'
                    )
                );
            }
            const keypair = new NWCWalletServiceKeyPair(
                serviceSecretKey,
                connection.pubkey
            );
            // A reset (Stop Service on Android, End Session on iOS, a node
            // switch) unsubscribes, but the SDK can still hand over a request
            // it received before that, so a handler from before the reset
            // refuses it instead of answering. Capture the wallet guard here
            // too so a wallet switch or deletion that updates SettingsStore
            // before reset(true) fires is also rejected.
            const generation = this.resetGeneration;
            const isWalletCurrent = this.getWalletGuard();
            const isSessionCurrent = () =>
                !this.wasResetSince(generation) && isWalletCurrent();
            const guarded = <T>(fn: () => Promise<T>): Promise<T> =>
                this.withGlobalHandler(
                    connection.id,
                    fn,
                    generation,
                    isWalletCurrent
                );
            const handler: NWCWalletServiceRequestHandler = {
                // Called by the SDK with the request event id before any
                // method handler runs; see recordNwcRequestEvent
                recordEvent: (eventId: string) =>
                    this.recordNwcRequestEvent(connection, eventId)
            };

            if (connection.hasPermission('get_info')) {
                handler.getInfo = () =>
                    guarded(() =>
                        this.handleGetInfo(
                            this.storedConnection(connection),
                            isSessionCurrent
                        )
                    );
            }

            if (connection.hasPermission('get_balance')) {
                handler.getBalance = () =>
                    guarded(() =>
                        this.handleGetBalance(this.storedConnection(connection))
                    );
            }

            if (connection.hasPermission('pay_invoice')) {
                // Captured above so a pay request can be held to the wallet
                // this connection was subscribed for; see payRequestRejection
                const payWithCashu = this.isCashuConfigured;
                // Pay with the connection stored when the request starts.
                // If there is none, the subscribed object is passed and
                // payRequestRejection rejects it.
                const pay = (request: Nip47PayInvoiceRequest) => {
                    const current = this.storedConnection(connection);
                    return payWithCashu
                        ? this.handleCashuPayInvoice(
                              current,
                              request,
                              isWalletCurrent
                          )
                        : this.handleLightningPayInvoice(
                              current,
                              request,
                              isWalletCurrent
                          );
                };
                handler.payInvoice = (request: Nip47PayInvoiceRequest) =>
                    guarded(async () => {
                        const cached = await this.getSettledPayInvoiceResponse(
                            this.storedConnection(connection),
                            request.invoice
                        );
                        if (cached) {
                            return cached;
                        }

                        return this.enqueuePayment(
                            async () =>
                                this.wasResetSince(generation)
                                    ? this.serviceStoppedResponse<Nip47ErrorResponse>()
                                    : pay(request),
                            () =>
                                NostrConnectUtils.createNip47Error(
                                    localeString(
                                        'stores.NostrWalletConnectStore.error.paymentQueueWaitExceeded'
                                    ),
                                    Nip47ErrorCode.RATE_LIMITED
                                )
                        );
                    });
            }

            if (connection.hasPermission('make_invoice')) {
                handler.makeInvoice = (request: Nip47MakeInvoiceRequest) =>
                    guarded(() =>
                        this.handleMakeInvoice(
                            this.storedConnection(connection),
                            request,
                            isSessionCurrent
                        )
                    );
            }

            if (connection.hasPermission('lookup_invoice')) {
                handler.lookupInvoice = (request: Nip47LookupInvoiceRequest) =>
                    guarded(() =>
                        this.handleLookupInvoice(
                            this.storedConnection(connection),
                            request,
                            isSessionCurrent
                        )
                    );
            }

            if (connection.hasPermission('list_transactions')) {
                handler.listTransactions = (
                    request: Nip47ListTransactionsRequest
                ) =>
                    guarded(() =>
                        this.handleListTransactions(
                            this.storedConnection(connection),
                            request,
                            isSessionCurrent
                        )
                    );
            }

            if (
                connection.hasPermission('sign_message') &&
                BackendUtils.supportsMessageSigning()
            ) {
                handler.signMessage = (request: Nip47SignMessageRequest) =>
                    guarded(() =>
                        this.handleSignMessage(request, isSessionCurrent)
                    );
            }

            if (!nwcWalletService) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.nwcWalletServiceNotFound',
                        {
                            relayUrl: connection.relayUrl
                        }
                    )
                );
            }
            // Ask the relay only for requests newer than the replay window
            // behind the newest one this connection accepted; acceptRequestEvent
            // holds the ones a relay sends anyway to the same bound
            await this.tryLoadRequestMarks();
            const floor = NostrConnectUtils.requestMarkFloor(
                this.requestMarks.get(connection.id)
            );
            const filter =
                floor !== undefined && floor > 0 ? { since: floor } : undefined;
            const unsubscribe = await retry({
                fn: async () => {
                    return await nwcWalletService.subscribe(
                        keypair,
                        handler,
                        filter
                    );
                },
                maxRetries: MAX_RELAY_ATTEMPTS,
                exponentialBackoff: true
            });

            if (
                this.subscribeAttempts.get(connection.id) !== attempt ||
                // While wallet identity is unknown getConnection finds
                // nothing, so keep the subscription, as withGlobalHandler does
                (this.hasWalletContext() &&
                    !this.getConnection({ connectionId: connection.id })
                        .connection) ||
                this.pendingConnectionMutations
                    .get(connection.id)
                    ?.includes('delete')
            ) {
                unsubscribe();
                return;
            }
            runInAction(() => {
                this.activeSubscriptions.set(connection.id, unsubscribe);
            });
        } catch (error: any) {
            if (attempt) attempt.failed = true;
            console.error(
                `Failed to subscribe to connection ${connection.name}:`,
                error?.message || String(error)
            );
        } finally {
            if (
                attempt &&
                this.subscribeAttempts.get(connection.id) === attempt
            ) {
                this.subscribeAttempts.delete(connection.id);
            }
            finish();
        }
    }

    /**
     * Claims a request event id for the SDK's recordEvent hook. Returns
     * ALREADY_PROCESSED for an id this connection has seen, so a relay (or
     * anyone holding the captured ciphertext) cannot re-run a request after a
     * restart or re-subscription. The SDK calls this one event at a time per
     * subscription, before the method handler. The id is saved before the
     * handler runs: if the save fails the request is skipped rather than risk
     * running twice, and only that id is released so a later delivery of the
     * event can still run. Only the first 16 hex characters (64 bits) of each
     * id are kept; ids come from signed events, so nobody can choose one to
     * collide with.
     */
    private async recordNwcRequestEvent(
        connection: NWCConnection,
        eventId: string
    ): Promise<NWCWalletServiceRecordEventResult> {
        const key = eventId?.slice(0, PROCESSED_NWC_EVENT_ID_LENGTH);
        if (!key) return 'ALREADY_PROCESSED';

        try {
            await this.loadProcessedEventIds();
        } catch (error) {
            console.error('NWC: failed to load processed event ids:', error);
            return 'ALREADY_PROCESSED';
        }

        const seen = this.processedEventIds.get(connection.id) ?? [];
        if (seen.includes(key)) return 'ALREADY_PROCESSED';

        const next = [...seen, key];
        this.processedEventIds.set(
            connection.id,
            next.length > MAX_PROCESSED_NWC_EVENT_IDS
                ? next.slice(next.length - MAX_PROCESSED_NWC_EVENT_IDS)
                : next
        );
        try {
            await this.saveProcessedEventIds();
        } catch (error) {
            console.error('NWC: failed to persist request event id:', error);
            // Not the whole list as it was: a claim made meanwhile stays
            this.processedEventIds.set(
                connection.id,
                (this.processedEventIds.get(connection.id) ?? []).filter(
                    (id) => id !== key
                )
            );
            return 'ALREADY_PROCESSED';
        }
        return undefined;
    }

    private loadProcessedEventIds(): Promise<void> {
        if (!this.processedEventIdsLoad) {
            this.processedEventIdsLoad = (async () => {
                const data = await Storage.getItem(NWC_PROCESSED_EVENTS_KEY);
                const stored = data ? JSON.parse(data) : {};
                const marks = stored[REQUEST_MARKS_ENTRY] ?? {};
                for (const [connectionId, mark] of Object.entries(marks)) {
                    if (typeof mark !== 'number' || !Number.isFinite(mark)) {
                        continue;
                    }
                    // A request accepted while the read failed may have
                    // moved the mark past the stored one
                    this.requestMarks.set(
                        connectionId,
                        Math.max(mark, this.requestMarks.get(connectionId) ?? 0)
                    );
                }
                for (const [connectionId, ids] of Object.entries(stored)) {
                    if (!Array.isArray(ids)) continue;
                    this.processedEventIds.set(
                        connectionId,
                        (ids as unknown[]).filter(
                            (id): id is string => typeof id === 'string'
                        )
                    );
                }
            })().catch((error) => {
                // Try again on the next request
                this.processedEventIdsLoad = undefined;
                throw error;
            });
        }
        return this.processedEventIdsLoad;
    }

    /**
     * Saves every claimed id and the request marks. A claim made before the queued write starts
     * is in that write, so a burst of requests queues one write behind the
     * running one instead of one full-size write each.
     */
    private saveProcessedEventIds(): Promise<void> {
        if (this.queuedProcessedEventsWrite) {
            return this.queuedProcessedEventsWrite;
        }
        const run = this._processedEventsWrite.then(async () => {
            // Later claims need a write of their own
            this.queuedProcessedEventsWrite = undefined;
            await Storage.setItem(
                NWC_PROCESSED_EVENTS_KEY,
                JSON.stringify({
                    ...Object.fromEntries(this.processedEventIds),
                    [REQUEST_MARKS_ENTRY]: Object.fromEntries(this.requestMarks)
                })
            );
        });
        this.queuedProcessedEventsWrite = run;
        this._processedEventsWrite = run.then(
            () => undefined,
            () => undefined
        );
        return run;
    }

    /**
     * Forgets the ids and marks of connections that no longer exist. Called
     * with the connections of every wallet when they are loaded.
     */
    private async pruneProcessedEventIds(
        connectionIds: Set<string>
    ): Promise<void> {
        await this.loadProcessedEventIds();
        let pruned = false;
        for (const id of [...this.processedEventIds.keys()]) {
            if (!connectionIds.has(id)) {
                this.processedEventIds.delete(id);
                pruned = true;
            }
        }
        for (const id of [...this.requestMarks.keys()]) {
            if (!connectionIds.has(id)) {
                this.requestMarks.delete(id);
                pruned = true;
            }
        }
        if (pruned) await this.saveProcessedEventIds();
    }

    private async subscribeToAllConnections(): Promise<void> {
        const connections = [...this.activeConnections];
        if (connections.length === 0) {
            console.log(
                'NWC: No active connections to subscribe to, skipping subscribeToAllConnections'
            );
            return;
        }
        for (let i = 0; i < connections.length; i++) {
            await this.subscribeToConnection(connections[i]);
            if (i < connections.length - 1) {
                await new Promise((resolve) =>
                    setTimeout(resolve, SUBSCRIPTION_DELAY_MS)
                );
            }
        }

        console.log(
            `NWC: Subscription results - ${connections.length} connection(s) processed (sequential pacing between relays)`
        );

        // A payment can settle while the service is down, so catch up once the
        // relays are back rather than waiting for a client to ask
        void this.reconcileAllPendingPayInvoiceActivities();
    }

    /**
     * Runs pending-payment reconciliation across every active connection.
     * Cheap when nothing is pending: connections without pending pay_invoice
     * activities return immediately, and node fetches stay rate limited.
     */
    private async reconcileAllPendingPayInvoiceActivities(): Promise<void> {
        try {
            const changed = await Promise.all(
                this.activeConnections.map((connection) =>
                    this.reconcilePendingPayInvoiceActivities(connection)
                )
            );
            if (changed.some(Boolean)) {
                this.scheduleSave();
            }
        } catch (error) {
            console.error('NWC: pending payment reconciliation failed:', error);
        }
    }
    private unsubscribeFromConnection(connectionId: string): void {
        this.subscribeAttempts.delete(connectionId);
        const unsub = this.activeSubscriptions.get(connectionId);
        if (!unsub) return;
        try {
            unsub();
            runInAction(() => {
                this.activeSubscriptions.delete(connectionId);
            });
        } catch (error) {
            console.error(
                `Error unsubscribing from connection ${connectionId}:`,
                error
            );
        }
    }

    /**
     * Close and drop a relay's NWCWalletService when no remaining connection
     * references it, so unused websockets and publishedRelays entries do not
     * linger after delete or relay change.
     */
    private releaseUnusedRelayService(relayUrl: string): void {
        if (!relayUrl) return;
        if (this.connections.some((c) => c.relayUrl === relayUrl)) {
            return;
        }

        const service = this.nwcWalletServices.get(relayUrl);
        if (service) {
            try {
                service.close();
            } catch (error) {
                console.warn(
                    `NWC: Failed to close unused relay service ${relayUrl}:`,
                    error
                );
            }
        }

        runInAction(() => {
            this.nwcWalletServices.delete(relayUrl);
            this.publishedRelays.delete(relayUrl);
        });
    }

    /**
     * Close the relay services a reset dropped. Without this their websockets
     * stay open and the next start opens new ones. The SDK publishes nothing
     * on a closed pool, and a request still in flight replies through the
     * pool that received it, so wait for the requests in flight now to finish
     * (at most MAX_IN_FLIGHT_HANDLER_MS) and then RELAY_RELEASE_GRACE_MS for
     * the SDK to publish their replies. The services are already out of
     * nwcWalletServices, so the next start does not reuse them.
     */
    private closeRetiredRelayServices(
        services: Array<[string, NWCWalletService]>
    ): void {
        if (services.length === 0) return;
        const inFlight = Array.from(
            this.inFlightHandlersByConnection.values()
        ).flatMap((handlers) => Array.from(handlers));
        let capTimeoutId: ReturnType<typeof setTimeout> | undefined;
        const cap = new Promise<void>((resolve) => {
            capTimeoutId = setTimeout(resolve, MAX_IN_FLIGHT_HANDLER_MS);
        });
        void Promise.race([Promise.allSettled(inFlight), cap]).then(() => {
            clearTimeout(capTimeoutId);
            setTimeout(() => {
                for (const [relayUrl, service] of services) {
                    try {
                        service.close();
                    } catch (error) {
                        console.warn(
                            `NWC: Failed to close relay service ${relayUrl}:`,
                            error
                        );
                    }
                }
            }, RELAY_RELEASE_GRACE_MS);
        });
    }

    private scheduleReleaseUnusedRelayService(relayUrl: string): void {
        if (!relayUrl) return;
        const existing = this.scheduledRelayReleases.get(relayUrl);
        if (existing) {
            clearTimeout(existing);
        }
        const timeoutId = setTimeout(() => {
            this.scheduledRelayReleases.delete(relayUrl);
            this.releaseUnusedRelayService(relayUrl);
        }, RELAY_RELEASE_GRACE_MS);
        this.scheduledRelayReleases.set(relayUrl, timeoutId);
    }

    private cancelScheduledRelayRelease(relayUrl: string): void {
        const existing = this.scheduledRelayReleases.get(relayUrl);
        if (!existing) return;
        clearTimeout(existing);
        this.scheduledRelayReleases.delete(relayUrl);
    }

    private cancelAllScheduledRelayReleases(): void {
        for (const timeoutId of this.scheduledRelayReleases.values()) {
            clearTimeout(timeoutId);
        }
        this.scheduledRelayReleases.clear();
    }

    private async unsubscribeFromAllConnections(): Promise<void> {
        const connectionIds = Array.from(this.activeSubscriptions.keys());
        for (const connectionId of connectionIds) {
            this.unsubscribeFromConnection(connectionId);
        }
        this.subscribeAttempts.clear();
        runInAction(() => {
            this.activeSubscriptions.clear();
        });
    }

    private async publishWalletServiceInfoWithRetry(
        nwcWalletService: NWCWalletService,
        relayUrl: string
    ): Promise<void> {
        const privateKey = this.walletServiceKeys?.privateKey;
        if (!privateKey) {
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.walletServiceKeysNotInitialized'
                )
            );
        }
        await retry({
            fn: async () => {
                await nwcWalletService.publishWalletServiceInfoEvent(
                    privateKey,
                    NostrConnectUtils.getWalletServiceMethods(),
                    NostrConnectUtils.getNotifications()
                );
                runInAction(() => {
                    this.publishedRelays.add(relayUrl);
                });
            },
            exponentialBackoff: true
        });
    }

    private async publishToAllRelays(): Promise<number> {
        let successfulPublishes = 0;
        const publishPromises = Array.from(
            this.nwcWalletServices.entries()
        ).map(async ([relayUrl, nwcWalletService]) => {
            if (
                this.publishedRelays.has(relayUrl) &&
                nwcWalletService.connected
            ) {
                successfulPublishes++;
                return;
            }
            try {
                await this.publishWalletServiceInfoWithRetry(
                    nwcWalletService,
                    relayUrl
                );
                successfulPublishes++;
            } catch (error) {
                console.error(`Failed to publish to relay ${relayUrl}`, {
                    error
                });
            }
        });
        await Promise.allSettled(publishPromises);
        return successfulPublishes;
    }

    private trackInFlightHandler(
        connectionId: string,
        work: Promise<unknown>
    ): void {
        let set = this.inFlightHandlersByConnection.get(connectionId);
        if (!set) {
            set = new Set();
            this.inFlightHandlersByConnection.set(connectionId, set);
        }
        set.add(work);
    }

    private untrackInFlightHandler(
        connectionId: string,
        work: Promise<unknown>
    ): void {
        const set = this.inFlightHandlersByConnection.get(connectionId);
        if (!set) return;
        set.delete(work);
        if (set.size === 0) {
            this.inFlightHandlersByConnection.delete(connectionId);
        }
    }

    private async awaitInFlightHandlers(
        connectionId: string
    ): Promise<boolean> {
        const set = this.inFlightHandlersByConnection.get(connectionId);
        if (!set?.size) return false;
        await Promise.allSettled([...set]);
        return true;
    }

    // For a request that reaches a handler after the service was reset
    private serviceStoppedResponse<T>(): T {
        return NostrConnectUtils.createNip47Error(
            localeString(
                'stores.NostrWalletConnectStore.error.serviceNotReady'
            ),
            Nip47ErrorCode.INTERNAL_ERROR
        ) as T;
    }

    private unauthorizedConnectionResponse<T>(): T {
        return NostrConnectUtils.createNip47Error(
            localeString(
                'stores.NostrWalletConnectStore.error.connectionNotFound'
            ),
            Nip47ErrorCode.UNAUTHORIZED
        ) as T;
    }

    private walletIdentityUnavailableResponse<T>(): T {
        return NostrConnectUtils.createNip47Error(
            localeString(
                'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
            ),
            Nip47ErrorCode.INTERNAL_ERROR
        ) as T;
    }

    private sessionRejection<T>(
        generation?: number,
        isCurrent?: () => boolean
    ): T | undefined {
        if (generation !== undefined && this.wasResetSince(generation)) {
            return this.serviceStoppedResponse<T>();
        }
        if (isCurrent !== undefined && !isCurrent()) {
            return this.walletIdentityUnavailableResponse<T>();
        }
        return undefined;
    }

    // Adds one occurrence of `kind` to the connection's pending-mutation
    // list. See the field declaration for why this is a list, not a slot.
    private pushPendingMutation(
        connectionId: string,
        kind: PendingConnectionMutation
    ): void {
        const existing = this.pendingConnectionMutations.get(connectionId);
        if (existing) {
            existing.push(kind);
        } else {
            this.pendingConnectionMutations.set(connectionId, [kind]);
        }
    }

    // Removes exactly one occurrence of `kind` (the caller's own mutation),
    // leaving any other pending mutations of the same or different kind
    // untouched.
    private popPendingMutation(
        connectionId: string,
        kind: PendingConnectionMutation
    ): void {
        const existing = this.pendingConnectionMutations.get(connectionId);
        if (!existing) return;
        const index = existing.indexOf(kind);
        if (index !== -1) {
            existing.splice(index, 1);
        }
        if (existing.length === 0) {
            this.pendingConnectionMutations.delete(connectionId);
        }
    }

    // 'delete' and 'rotate' are true revocations (the pairing is ending, or
    // has just been rebound to a new pubkey) so they get UNAUTHORIZED.
    // 'update' is a short, retryable critical section so it gets RATE_LIMITED
    // rather than a signal some clients read as permanent revocation.
    // When multiple mutations overlap, the most severe kind present wins.
    private mutationRejection<T>(connectionId: string): T | undefined {
        const mutations = this.pendingConnectionMutations.get(connectionId);
        if (!mutations?.length) return undefined;
        if (mutations.includes('delete') || mutations.includes('rotate')) {
            return this.unauthorizedConnectionResponse<T>();
        }
        return NostrConnectUtils.createNip47Error(
            localeString(
                'stores.NostrWalletConnectStore.error.connectionUpdating'
            ),
            Nip47ErrorCode.RATE_LIMITED
        ) as T;
    }

    private async publishNip47Notification(
        connection: NWCConnection,
        notificationType: Nip47NotifyType,
        tx: Nip47Transaction
    ): Promise<void> {
        const service = this.nwcWalletServices.get(connection.relayUrl);
        const walletSecret = this.walletServiceKeys?.privateKey;

        if (!service || !walletSecret) {
            console.warn(
                `NWC: skipping ${notificationType} notification - service not ready for connection ${connection.name}`
            );
            return;
        }
        await service.publishNotification(
            new NWCWalletServiceKeyPair(walletSecret, connection.pubkey),
            { notification_type: notificationType, notification: tx }
        );
    }

    /**
     * Marks a make_invoice activity settled and sends payment_received once.
     * The update is always applied, so a settled activity that still holds
     * an unpaid invoice gets the paid one. Only the call that finds the
     * activity not yet settled notifies: the check and the update run in the
     * same synchronous step, so overlapping refreshes cannot both see it
     * unsettled.
     */
    private settleMakeInvoice(
        connection: NWCConnection | undefined,
        activity: ConnectionActivity,
        apply: () => void
    ): void {
        const wasSettled = activity.status === 'success';
        runInAction(apply);
        if (wasSettled) return;
        if (connection) {
            void this.notifyConnection(
                connection,
                'payment_received',
                activity
            );
        }
    }

    private connectionOfActivity(
        activity: ConnectionActivity
    ): NWCConnection | undefined {
        return this.connections.find((c) => c.activity.includes(activity));
    }

    /**
     * Best-effort push of a NIP-47 notification event to a connection's relay.
     * MUST NEVER throw - callers fire this from inside payment/invoice success
     * paths and a notification failure must never affect that state.
     */
    private async notifyConnection(
        connection: NWCConnection,
        notificationType: Nip47NotifyType,
        activity: ConnectionActivity
    ): Promise<void> {
        try {
            const tx =
                NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                    activity
                );
            // Guard against notifying on degenerate/zero-amount activities
            // (mirrors the amount > 0 filter used for list_transactions).
            if (!tx || tx.amount <= 0) return;

            await this.publishNip47Notification(
                connection,
                notificationType,
                tx
            );
        } catch (error) {
            console.error(
                `NWC: failed to send ${notificationType} notification for connection ${connection.name}:`,
                error
            );
        }
    }

    // loadConnections keeps the object of a connection that is already in
    // memory, so this normally returns the object it is given. A load that
    // fails, or that runs while the wallet identity is unknown, empties
    // the list, and the next load then builds new objects without
    // resubscribing. A handler that kept the object it was subscribed
    // with would read a stale budget and debit an object that is never
    // saved. Handlers and the activity writers that run after an await
    // use this to get the stored connection with the same id. If there is
    // none, `connection` is returned, and the request gate or
    // payRequestRejection rejects it.
    private storedConnection(connection: NWCConnection): NWCConnection {
        const { connection: stored } = this.getConnection({
            connectionId: connection.id
        });
        return stored ?? connection;
    }

    private selectedWalletConfigId(): string | undefined {
        const { nodes, selectedNode } = this.settingsStore.settings;
        return NostrConnectUtils.getWalletConfigId(nodes?.[selectedNode || 0]);
    }

    // The connection guard for a pay handler, which keeps it until the
    // connections are resubscribed. It compares the selected wallet's
    // config rather than its index: deleting a wallet listed above the
    // selected one moves the index without a switch, reconnect or
    // resubscribe, so an index check would fail every later request.
    private getWalletGuard(): () => boolean {
        const isConnectionCurrent = this.settingsStore.getConnectionGuard({
            ignoreSelectedNode: true
        });
        const walletConfigId = this.selectedWalletConfigId();
        return () =>
            isConnectionCurrent() &&
            this.selectedWalletConfigId() === walletConfigId;
    }

    // Checked when a queued pay request starts and again before each later
    // call to the node or mint, since the request may wait up to
    // MAX_PAYMENT_QUEUE_WAIT_MS in the queue and then on the node.
    //
    // Backend calls use whichever wallet is active when they are made, and a
    // wallet switch does not stop pay handlers that are queued or awaiting
    // the node. A handler that outlives the switch would read the balance of
    // and pay from the newly selected wallet, which never granted the
    // connection. `isCurrent` is the guard from getWalletGuard, captured
    // when the connection was subscribed; it fails after any wallet switch
    // or reconnect, both of which also resubscribe the connections.
    //
    // withGlobalHandler only checks for a pending delete, rotate or update
    // when the request is admitted. Deleting or updating a connection waits
    // for its admitted requests to finish, so a payment that was queued
    // when the user deleted the connection or removed its pay permission
    // would still be sent. The stored connection with the same id must
    // also still have the current wallet and the pay_invoice permission.
    //
    // The client pubkey comparison is a safeguard. loadConnections keeps
    // the objects in memory, so `stored` is normally `connection` itself,
    // and a relay change, the only thing that gives a connection a new
    // pubkey, is refused by its pending 'rotate'. The pubkeys can only
    // differ when the list was emptied and built again from storage while
    // the request waited (see storedConnection), and the stored record
    // has another pubkey. Callers then use the stored connection, whose
    // budget is debited and saved.
    private payRequestRejection(
        isCurrent: () => boolean,
        connection: NWCConnection
    ) {
        if (
            !isCurrent() ||
            !this.connectionBelongsToCurrentWallet(connection)
        ) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
                ),
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
        const { connection: stored } = this.getConnection({
            connectionId: connection.id
        });
        if (!stored || stored.pubkey !== connection.pubkey) {
            return this.unauthorizedConnectionResponse<Nip47ErrorResponse>();
        }
        if (!this.connectionBelongsToCurrentWallet(stored)) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
                ),
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
        const mutationRejection = this.mutationRejection<Nip47ErrorResponse>(
            connection.id
        );
        if (mutationRejection) return mutationRejection;
        if (!stored.hasPermission('pay_invoice')) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.payInvoiceNotPermitted'
                ),
                Nip47ErrorCode.RESTRICTED
            );
        }
        return undefined;
    }

    /**
     * Runs every subscribed NWC request through one gate: reject (and drop
     * the subscription) when the connection is missing or has expired, and
     * reject when the service was reset after the subscription opened
     * (`generation`).
     * When wallet identity is transiently unknown (e.g. during reconnect),
     * returns INTERNAL_ERROR without dropping the subscription.
     */
    private async withGlobalHandler<T>(
        connectionId: string,
        handler: () => Promise<T>,
        generation?: number,
        isCurrent?: () => boolean
    ): Promise<T> {
        let releaseGate = () => {};
        const gate = new Promise<void>((resolve) => {
            releaseGate = resolve;
        });
        this.trackInFlightHandler(connectionId, gate);
        try {
            const { connection } = this.getConnection({ connectionId });
            if (!connection) {
                if (!this.hasWalletContext()) {
                    return this.walletIdentityUnavailableResponse<T>();
                }
                this.unsubscribeFromConnection(connectionId);
                return this.unauthorizedConnectionResponse<T>();
            }
            const sessionRejection = this.sessionRejection<T>(
                generation,
                isCurrent
            );
            if (sessionRejection !== undefined) {
                return sessionRejection;
            }
            const mutationRejection = this.mutationRejection<T>(connectionId);
            if (mutationRejection !== undefined) {
                return mutationRejection;
            }
            if (connection.isExpiredNow()) {
                this.unsubscribeFromConnection(connectionId);
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'views.Settings.NostrWalletConnect.error.connectionExpired'
                    ),
                    Nip47ErrorCode.RESTRICTED
                ) as T;
            }
            const marked = await this.markConnectionUsed(connectionId);
            if (!marked) {
                return this.unauthorizedConnectionResponse<T>();
            }
            // Revalidate after persistence: a wallet reset or node switch may
            // have landed while markConnectionUsed awaited its first-use save,
            // or a wallet switch/deletion may have updated SettingsStore
            // before reset(true) fired.
            const sessionRejectionAfterMark = this.sessionRejection<T>(
                generation,
                isCurrent
            );
            if (sessionRejectionAfterMark !== undefined) {
                return sessionRejectionAfterMark;
            }
            const { connection: currentConnection } = this.getConnection({
                connectionId
            });
            if (!currentConnection) {
                if (!this.hasWalletContext()) {
                    return this.walletIdentityUnavailableResponse<T>();
                }
                return this.unauthorizedConnectionResponse<T>();
            }
            if (
                currentConnection.pubkey !== connection.pubkey ||
                !this.connectionBelongsToCurrentWallet(currentConnection)
            ) {
                return this.unauthorizedConnectionResponse<T>();
            }
            const mutationRejectionAfterMark =
                this.mutationRejection<T>(connectionId);
            if (mutationRejectionAfterMark !== undefined) {
                return mutationRejectionAfterMark;
            }
            return await handler();
        } finally {
            releaseGate();
            this.untrackInFlightHandler(connectionId, gate);
        }
    }

    // Serializes payment handling across all connections. Payment flows
    // read and mutate shared state (connection budgets, CashuStore
    // payReq/meltQuote) across awaits, so two concurrent
    // pay_invoice requests would clobber each other's state: one flow
    // can melt the other's quote, validate budget against the wrong
    // amount, or report the other payment's result/preimage.
    // A request that waited past MAX_PAYMENT_QUEUE_WAIT_MS is not executed:
    // its client has likely timed out already, and paying late would spend
    // sats against a request the client reported as failed. `onStale`
    // supplies the response for that case (RATE_LIMITED).
    private enqueuePayment<T>(
        task: () => Promise<T>,
        onStale: () => T
    ): Promise<T> {
        const enqueuedAt = Date.now();
        const result = this.paymentQueue.then(() =>
            Date.now() - enqueuedAt > MAX_PAYMENT_QUEUE_WAIT_MS
                ? onStale()
                : task()
        );
        this.paymentQueue = result.then(
            () => undefined,
            () => undefined
        );
        return result;
    }
    // NWC REQUEST HANDLERS

    private async handleGetInfo(
        connection: NWCConnection,
        isCurrent: () => boolean = () => true
    ): NWCWalletServiceResponsePromise<Nip47GetInfoResponse> {
        try {
            if (
                BackendUtils.supportsNodeInfo() &&
                !this.nodeInfoStore.nodeInfo?.identity_pubkey
            ) {
                await this.nodeInfoStore.getNodeInfo();
                if (!isCurrent()) {
                    return this.serviceStoppedResponse();
                }
            }
            const nodeInfo = this.nodeInfoStore.nodeInfo;
            let network = 'mainnet';
            if (nodeInfo?.isTestNet) {
                network = 'testnet';
            } else if (nodeInfo?.isRegTest) {
                network = 'regtest';
            } else if (nodeInfo?.isSigNet) {
                network = 'signet';
            }
            return {
                result: {
                    alias:
                        nodeInfo?.alias ||
                        connection.displayName ||
                        localeString(
                            'stores.NostrWalletConnectStore.zeusWallet'
                        ),
                    color: nodeInfo?.color || '#3399FF',
                    pubkey: nodeInfo?.identity_pubkey || '',
                    network,
                    block_height: nodeInfo?.block_height || 0,
                    block_hash: nodeInfo?.block_hash || '',
                    methods: NostrConnectUtils.advertisedConnectionMethods(
                        connection.permissions
                    ),
                    notifications: NostrConnectUtils.getNotifications()
                },
                error: undefined
            };
        } catch (error) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToGetInfo'
                ),
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
    }

    private async handleGetBalance(
        connection: NWCConnection
    ): NWCWalletServiceResponsePromise<Nip47GetBalanceResponse> {
        try {
            if (connection.hasBudgetLimit) {
                return {
                    result: {
                        balance: satsToMillisats(connection.remainingBudget)
                    },
                    error: undefined
                };
            }
            const balance = this.isCashuConfigured
                ? this.cashuStore.spendableBalanceSats
                : (await this.balanceStore.getLightningBalance(true))
                      ?.lightningBalance;
            return {
                result: {
                    balance: satsToMillisats(Number(balance) || 0)
                },
                error: undefined
            };
        } catch (error) {
            return NostrConnectUtils.createNip47Error(
                (error as Error).message,
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
    }

    private async recordMakeInvoiceActivity({
        connection,
        request,
        status,
        type,
        payment_source,
        paymentRequest,
        rHash
    }: {
        connection: NWCConnection;
        request: Nip47MakeInvoiceRequest;
        status: ConnectionActivityStatus;
        type: ConnectionActivityType;
        payment_source: ConnectionPaymentSourceType;
        paymentRequest: string;
        rHash?: string;
    }): Promise<{ result: Nip47Transaction; error: undefined }> {
        let invoice: CashuInvoice | Invoice | undefined;

        if (payment_source === 'cashu') {
            invoice = this.cashuStore.invoices?.find(
                (inv: CashuInvoice) => inv.getPaymentRequest === paymentRequest
            );
        } else {
            invoice = this.invoicesStore.invoices?.find(
                (inv: Invoice) =>
                    inv.getRHash === rHash ||
                    inv.getPaymentRequest === paymentRequest
            );
        }

        const satAmount = millisatsToSats(
            request.amount || invoice?.getAmount || 0
        );
        const { paymentHash, descriptionHash, expiryTime } =
            await NostrConnectUtils.decodeInvoiceTagsForMakeInvoice(
                paymentRequest,
                rHash
            );
        // The connections may have been reloaded while the invoice was made
        const stored = this.storedConnection(connection);
        runInAction(() => {
            stored.activity.push({
                id: invoice?.getPaymentRequest || paymentRequest,
                status,
                invoice,
                type,
                payment_source,
                paymentHash,
                satAmount,
                createdAt: new Date(),
                expiresAt: new Date(expiryTime * 1000)
            });
            this.pruneConnectionActivity(stored);
            this.findAndUpdateConnection(stored);
        });
        this.recordMakeInvoiceRateLimitTimestamp(connection.id);
        return NostrConnectUtils.buildMakeInvoiceSuccessPayload(
            connection.name,
            request,
            {
                paymentRequest: invoice?.getPaymentRequest || paymentRequest,
                paymentHash,
                descriptionHash,
                expiryTime
            }
        );
    }

    private pruneConnectionActivity(connection: NWCConnection): void {
        while (connection.activity.length > MAX_CONNECTION_ACTIVITY_ENTRIES) {
            let oldestIdx = -1;
            let oldestTime = Infinity;
            for (let i = 0; i < connection.activity.length; i++) {
                const activity = connection.activity[i];
                // Unresolved pay_invoice (pending or timeout-failed) must survive
                // until reconcilePendingPayInvoiceActivities can debit. Active
                // pending make_invoice must stay for the outstanding cap.
                if (
                    activity.type === 'pay_invoice' &&
                    connection.isUnresolvedPayInvoiceActivity(activity)
                ) {
                    continue;
                }
                if (
                    activity.status === 'pending' &&
                    activity.type === 'make_invoice' &&
                    this.isActivePendingMakeInvoice(activity)
                ) {
                    continue;
                }
                const createdAt = activity?.createdAt?.getTime() ?? 0;
                if (createdAt < oldestTime) {
                    oldestTime = createdAt;
                    oldestIdx = i;
                }
            }
            if (oldestIdx === -1) {
                break;
            }
            connection.activity.splice(oldestIdx, 1);
        }
    }

    /**
     * Pending make_invoice activities are only reconciled in getActivities (user-driven
     * screens). For background NWC receive, exclude expired and already-paid invoices
     * so the outstanding cap does not brick long-running connections.
     */
    private isActivePendingMakeInvoice(activity: ConnectionActivity): boolean {
        if (activity.type !== 'make_invoice' || activity.status !== 'pending') {
            return false;
        }

        const now = Date.now();
        if (activity.expiresAt && activity.expiresAt.getTime() <= now) {
            return false;
        }

        if (activity.payment_source === 'cashu') {
            const paymentRequest =
                activity.invoice?.getPaymentRequest ?? activity.id;
            const paidInStore = this.cashuStore.invoices?.some(
                (inv) => inv.getPaymentRequest === paymentRequest && inv.isPaid
            );
            return !paidInStore;
        }

        if (activity.invoice) {
            const invoice =
                activity.invoice instanceof Invoice
                    ? activity.invoice
                    : new Invoice(activity.invoice);
            const fromStore = this.findLightningInvoiceInStore(invoice);
            if (fromStore?.isPaid || invoice.isPaid) {
                return false;
            }
            return true;
        }

        const paidById = this.invoicesStore.invoices?.some(
            (inv) => inv.getPaymentRequest === activity.id && inv.isPaid
        );
        return !paidById;
    }

    private checkMakeInvoiceLimits(
        connection: NWCConnection
    ): ReturnType<typeof NostrConnectUtils.createNip47Error> | null {
        const inFlight =
            this.inFlightMakeInvoicesByConnection.get(connection.id) ?? 0;
        const pending = connection.activity.filter((a) =>
            this.isActivePendingMakeInvoice(a)
        ).length;
        if (pending + inFlight >= MAX_PENDING_MAKE_INVOICES_PER_CONNECTION) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.makeInvoiceRateLimited'
                ),
                Nip47ErrorCode.RATE_LIMITED
            );
        }

        const now = Date.now();
        const timestamps =
            this.makeInvoiceTimestampsByConnection.get(connection.id) ?? [];
        const recent = timestamps.filter(
            (t) => now - t < MAKE_INVOICE_RATE_WINDOW_MS
        );
        if (recent.length + inFlight >= MAX_MAKE_INVOICE_PER_WINDOW) {
            this.makeInvoiceTimestampsByConnection.set(connection.id, recent);
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.makeInvoiceRateLimited'
                ),
                Nip47ErrorCode.RATE_LIMITED
            );
        }

        return null;
    }

    private recordMakeInvoiceRateLimitTimestamp(connectionId: string): void {
        const now = Date.now();
        const timestamps =
            this.makeInvoiceTimestampsByConnection.get(connectionId) ?? [];
        const recent = timestamps.filter(
            (t) => now - t < MAKE_INVOICE_RATE_WINDOW_MS
        );
        recent.push(now);
        this.makeInvoiceTimestampsByConnection.set(connectionId, recent);
    }

    private async handleMakeInvoice(
        connection: NWCConnection,
        request: Nip47MakeInvoiceRequest,
        isCurrent: () => boolean = () => true
    ): NWCWalletServiceResponsePromise<Nip47Transaction> {
        // The request is not checked by the SDK, so it can be missing.
        const descriptionHash = request?.description_hash;
        if (descriptionHash) {
            // A plain description would not bind the invoice to the caller's
            // request, so refuse where the hash cannot be set: a Cashu mint
            // quote takes none, and neither do the backends without
            // supportsDescriptionHashInvoices
            if (
                this.isCashuConfigured ||
                !BackendUtils.supportsDescriptionHashInvoices()
            ) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.descriptionHashNotSupported'
                    ),
                    Nip47ErrorCode.NOT_IMPLEMENTED
                );
            }
            // NIP-47: the hex SHA-256 of the description. The request is not
            // type checked, and test() would read an array as its string
            if (
                typeof descriptionHash !== 'string' ||
                !/^[0-9a-f]{64}$/i.test(descriptionHash)
            ) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.invalidDescriptionHash'
                    ),
                    Nip47ErrorCode.OTHER
                );
            }
            // A backend that hashes the description itself (CLN) can only
            // make the invoice from the text the hash was made from. Refuse
            // the rest here, as unsupported, rather than as a failed invoice.
            // A missing description is sent as '', so it is hashed as ''
            if (
                !BackendUtils.supportsDescriptionHashOnlyInvoices() &&
                sha256StringToHex(request.description || '') !==
                    descriptionHash.toLowerCase()
            ) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.descriptionHashNeedsDescription'
                    ),
                    Nip47ErrorCode.NOT_IMPLEMENTED
                );
            }
        }

        const limitError = this.checkMakeInvoiceLimits(connection);
        if (limitError) {
            return limitError;
        }

        // taken before any await, so the next request sees this one
        this.inFlightMakeInvoicesByConnection.set(
            connection.id,
            (this.inFlightMakeInvoicesByConnection.get(connection.id) ?? 0) + 1
        );

        try {
            if (this.isCashuConfigured) {
                try {
                    const cashuInvoice = await this.cashuStore.createInvoice({
                        value: millisatsToSats(request.amount).toString(),
                        memo: request.description || ''
                    });

                    if (!cashuInvoice || !cashuInvoice.paymentRequest) {
                        throw new Error(
                            localeString(
                                'stores.NostrWalletConnectStore.error.failedToCreateCashuInvoice'
                            )
                        );
                    }

                    if (!isCurrent()) {
                        return this.serviceStoppedResponse();
                    }
                    const result = await this.recordMakeInvoiceActivity({
                        connection,
                        request,
                        status: 'pending',
                        type: 'make_invoice',
                        paymentRequest: cashuInvoice.paymentRequest,
                        payment_source: 'cashu'
                    });
                    return result;
                } catch (cashuError) {
                    return NostrConnectUtils.createNip47Error(
                        (cashuError as Error).message,
                        Nip47ErrorCode.FAILED_TO_CREATE_INVOICE
                    );
                }
            }
            // silent: the invoice comes back in the result, so concurrent
            // requests don't read each other's, and the Receive screen
            // keeps the invoice it is showing
            const invoiceResult = await this.invoicesStore.createUnifiedInvoice(
                {
                    value: millisatsToSats(request.amount).toString(),
                    memo: request.description || '',
                    descriptionHash: descriptionHash || undefined,
                    expirySeconds: String(
                        request.expiry || DEFAULT_INVOICE_EXPIRY_SECONDS
                    ),
                    noLsp: true,
                    skipOnchain: true,
                    silent: true
                }
            );
            if (!isCurrent()) {
                return this.serviceStoppedResponse();
            }

            const paymentRequest = invoiceResult?.paymentRequest;

            if (!paymentRequest || typeof paymentRequest !== 'string') {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.failedToCreateInvoice'
                    )
                );
            }

            const rHash = invoiceResult?.rHash || '';

            await this.invoicesStore.getInvoices();
            if (!isCurrent()) {
                return this.serviceStoppedResponse();
            }

            const result = await this.recordMakeInvoiceActivity({
                connection,
                request,
                status: 'pending',
                type: 'make_invoice',
                rHash,
                paymentRequest,
                payment_source: 'lightning'
            });
            return result;
        } catch (error) {
            const errorMessage =
                (error as Error).message ||
                String(error) ||
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToCreateInvoice'
                );
            return NostrConnectUtils.createNip47Error(
                errorMessage,
                Nip47ErrorCode.INTERNAL_ERROR
            );
        } finally {
            const remaining =
                (this.inFlightMakeInvoicesByConnection.get(connection.id) ??
                    1) - 1;
            if (remaining > 0) {
                this.inFlightMakeInvoicesByConnection.set(
                    connection.id,
                    remaining
                );
            } else {
                this.inFlightMakeInvoicesByConnection.delete(connection.id);
            }
        }
    }

    private async handleLookupInvoice(
        connection: NWCConnection,
        request: Nip47LookupInvoiceRequest,
        isCurrent: () => boolean = () => true
    ): NWCWalletServiceResponsePromise<Nip47Transaction> {
        try {
            const activity =
                await NostrConnectUtils.findConnectionActivityByLookupRequest(
                    connection.activity,
                    request
                );
            if (!isCurrent()) {
                return this.serviceStoppedResponse();
            }
            if (!activity) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.invoiceNotFound'
                    ),
                    Nip47ErrorCode.NOT_FOUND
                );
            }

            const { changed, current } = await this.refreshActivityForLookup(
                connection,
                activity
            );
            if (!isCurrent()) {
                return this.serviceStoppedResponse();
            }
            if (changed) {
                this.scheduleSave();
            }

            const result =
                NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                    current
                );

            return { result, error: undefined };
        } catch (error) {
            return NostrConnectUtils.createNip47Error(
                (error as Error).message,
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
    }

    // Returns the row to answer with: a reload during the refresh replaces
    // the connection's rows, and only the stored row is current
    private async refreshActivityForLookup(
        connection: NWCConnection,
        activity: ConnectionActivity
    ): Promise<{ changed: boolean; current: ConnectionActivity }> {
        if (
            activity.type === 'pay_invoice' &&
            connection.isUnresolvedPayInvoiceActivity(activity)
        ) {
            const changed = await this.reconcilePendingPayInvoiceActivities(
                connection
            );
            const current =
                this.storedConnection(connection).findPayInvoiceActivity(
                    activity.id,
                    activity.paymentHash
                ) ?? activity;
            return { changed, current };
        }

        if (activity.type === 'make_invoice' && activity.status === 'pending') {
            const current = await this.reconcilePendingMakeInvoiceActivity(
                activity,
                connection
            );
            return { changed: current.status !== 'pending', current };
        }

        return { changed: false, current: activity };
    }

    /**
     * Promotes the connection's pending make_invoice activities that were
     * paid, or have expired, on the node or mint, so list_transactions lists
     * an invoice that settled. Best effort: an unreachable node or mint must
     * not fail the listing. Returns whether any activity changed.
     */
    private async reconcilePendingMakeInvoiceActivities(
        connection: NWCConnection
    ): Promise<boolean> {
        const pending = connection.activity.filter(
            (activity) =>
                activity.type === 'make_invoice' &&
                activity.status === 'pending' &&
                !!activity.invoice
        );
        if (pending.length === 0) return false;

        const lightning = pending.filter((a) => a.payment_source !== 'cashu');
        const cashu = pending.filter((a) => a.payment_source === 'cashu');

        const results = await Promise.allSettled(
            lightning.map((activity) =>
                this.reconcilePendingLightningMakeInvoice(connection, activity)
            )
        );

        if (
            cashu.length > 0 &&
            this.isCashuConfigured &&
            this.shouldRefreshPendingCashuInvoices(connection.id, cashu)
        ) {
            results.push(
                ...(await Promise.allSettled(
                    cashu.map((activity) =>
                        this.reconcilePendingCashuMakeInvoice(
                            connection,
                            activity
                        )
                    )
                ))
            );
            this.lastPendingInvoiceStatusFetchByConnection.set(
                connection.id,
                Date.now()
            );
        }

        let changed = false;
        results.forEach((result) => {
            if (result.status === 'rejected') {
                console.error(
                    'NWC: failed to refresh make_invoice status:',
                    result.reason
                );
            } else if (result.value.status !== 'pending') {
                changed = true;
            }
        });

        return changed;
    }

    private async reconcilePendingMakeInvoiceActivity(
        activity: ConnectionActivity,
        connection: NWCConnection
    ): Promise<ConnectionActivity> {
        if (activity.payment_source === 'cashu') {
            return this.reconcilePendingCashuMakeInvoice(connection, activity);
        }

        return this.reconcilePendingLightningMakeInvoice(connection, activity);
    }

    /**
     * The stored connection and its row for a make_invoice activity. The
     * connections may have been reloaded while the node or mint was asked
     * (loadConnections runs on every focus of the connections list), and
     * only the stored connection is saved: a row settled on the detached
     * object would stay pending, and the next listing would settle it and
     * notify again.
     */
    private storedMakeInvoiceActivity(
        connection: NWCConnection,
        activity: ConnectionActivity
    ): { connection: NWCConnection; activity: ConnectionActivity } {
        const stored = this.storedConnection(connection);
        const current =
            stored.activity.find((a) => a === activity) ??
            stored.activity.find(
                (a) => a.type === 'make_invoice' && a.id === activity.id
            ) ??
            activity;
        return { connection: stored, activity: current };
    }

    private async reconcilePendingCashuMakeInvoice(
        requestConnection: NWCConnection,
        requestActivity: ConnectionActivity
    ): Promise<ConnectionActivity> {
        // Stored activities are plain objects until they are loaded for the app
        const cashuInv = NostrConnectUtils.coerceCashuInvoice(
            requestActivity.invoice
        );
        const quote = cashuInv?.quote;
        if (!quote || !cashuInv || !this.isCashuConfigured) {
            return requestActivity;
        }

        try {
            const result = await this.cashuStore.checkInvoicePaid(
                quote,
                cashuInv.mintUrl,
                undefined,
                true
            );
            const { connection, activity } = this.storedMakeInvoiceActivity(
                requestConnection,
                requestActivity
            );
            if (result.isPaid) {
                this.settleMakeInvoice(connection, activity, () => {
                    activity.status = 'success';
                    const updated =
                        result.updatedInvoice ||
                        this.cashuStore.invoices?.find(
                            (inv) => inv.quote === quote
                        );
                    if (updated) {
                        activity.invoice = updated;
                    }
                    const paidSats = Math.floor(Number(result.amtSat) || 0);
                    if (
                        paidSats > 0 &&
                        (!activity.satAmount || activity.satAmount <= 0)
                    ) {
                        activity.satAmount = paidSats;
                    }
                });
            } else if (cashuInv.isExpired) {
                runInAction(() => {
                    if (activity.status === 'pending') {
                        activity.status = 'expired';
                    }
                });
            }
            return activity;
        } catch (err) {
            console.error(
                'NWC: failed to refresh cashu make_invoice status:',
                err
            );
            return this.storedMakeInvoiceActivity(
                requestConnection,
                requestActivity
            ).activity;
        }
    }

    private async handleListTransactions(
        connection: NWCConnection,
        request: Nip47ListTransactionsRequest,
        isCurrent: () => boolean = () => true
    ): NWCWalletServiceResponsePromise<Nip47ListTransactionsResponse> {
        try {
            // In parallel: the SDK stops waiting for a reply after 10 s
            const [paymentsReconciled, invoicesReconciled] = await Promise.all([
                this.reconcilePendingPayInvoiceActivities(connection),
                this.reconcilePendingMakeInvoiceActivities(connection)
            ]);
            if (!isCurrent()) {
                return this.serviceStoppedResponse();
            }
            if (paymentsReconciled || invoicesReconciled) {
                this.scheduleSave();
            }

            // A reload during the reconciles replaces the connection, and
            // the rows they settled are on the stored one
            const nip47Transactions = this.storedConnection(connection)
                .activity.map((activity) =>
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    )
                )
                .filter((tx) => tx.amount > 0)
                .sort((a, b) => b.created_at - a.created_at);

            // Filter and paginate transactions
            const { transactions, totalCount } =
                NostrConnectUtils.filterAndPaginateTransactions(
                    nip47Transactions,
                    request
                );

            return {
                result: {
                    transactions,
                    total_count: totalCount
                },
                error: undefined
            };
        } catch (error) {
            return NostrConnectUtils.createNip47Error(
                (error as Error).message,
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
    }

    private async handleSignMessage(
        request: Nip47SignMessageRequest,
        isCurrent: () => boolean = () => true
    ): NWCWalletServiceResponsePromise<Nip47SignMessageResponse> {
        try {
            if (!NostrConnectUtils.isValidSignMessage(request.message)) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.invalidSignMessage'
                    ),
                    Nip47ErrorCode.OTHER
                );
            }
            if (isReservedSigningMessage(request.message)) {
                return NostrConnectUtils.createNip47Error(
                    localeString('views.Settings.SignMessage.reservedMessage'),
                    Nip47ErrorCode.RESTRICTED
                );
            }
            // Checked here as well as in MessageSignStore so the app gets
            // RESTRICTED and the Sign Message screen's error state is not
            // touched.
            if (isServiceAuthChallengeMessage(request.message)) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'views.Settings.SignMessage.serviceAuthChallenge'
                    ),
                    Nip47ErrorCode.RESTRICTED
                );
            }
            if (this.isCashuConfigured) {
                const selectedMintUrl = this.cashuStore.selectedMintUrl;
                const wallet = this.cashuStore.cashuWallets[selectedMintUrl];

                if (!wallet) {
                    return NostrConnectUtils.createNip47Error(
                        localeString(
                            'stores.NostrWalletConnectStore.error.cashuWalletNotInitialized'
                        ),
                        Nip47ErrorCode.INTERNAL_ERROR
                    );
                }
            }
            // Must await: signMessage resolves to this request's
            // signature. Reading messageSignStore.signature synchronously
            // returns the PREVIOUS request's signature (or none), pairing
            // the wrong signature with this message.
            // Force lightning mode: the shared signingMode observable may
            // be left on 'onchain' by the Sign/Verify screen, which would
            // sign with a wallet address instead of the node identity.
            if (!isCurrent()) {
                return this.serviceStoppedResponse();
            }
            const signature = await this.messageSignStore.signMessage(
                request.message,
                'lightning'
            );
            if (!signature) {
                return NostrConnectUtils.createNip47Error(
                    this.messageSignStore.errorMessage ||
                        localeString(
                            'views.Settings.SignMessage.signOperationFailed'
                        ),
                    Nip47ErrorCode.INTERNAL_ERROR
                );
            }
            return {
                result: {
                    message: request.message,
                    signature
                },
                error: undefined
            };
        } catch (error) {
            return NostrConnectUtils.createNip47Error(
                (error as Error).message,
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
    }

    // PAYMENT PROCESSING METHODS

    /**
     * A new request event (a client retry after a lost response) for an
     * invoice this connection already paid gets the stored result back
     * instead of another sendPayment. Pending and unresolved pays are
     * handled in the pay handlers, and a failed pay may be retried. A paid
     * row whose preimage cannot be recovered is left to the pay handler too,
     * since an empty preimage means "in flight" to the client.
     */
    private async getSettledPayInvoiceResponse(
        connection: NWCConnection,
        rawInvoice: string
    ): Promise<{ result: Nip47PayResponse; error: undefined } | undefined> {
        let decoded;
        try {
            decoded = await NostrConnectUtils.decodeInvoiceTags(rawInvoice);
        } catch {
            // Not decodable: the pay handler returns the invoice error
            return undefined;
        }
        const { paymentRequest, paymentHash } = decoded;
        const existing = connection.findPayInvoiceActivity(
            paymentRequest || rawInvoice,
            paymentHash
        );
        if (existing?.status !== 'success') {
            return undefined;
        }

        // A saved activity holds the payment as a plain object, without
        // the getters of the model
        const stored = existing.payment;
        const payment =
            stored == null
                ? undefined
                : stored instanceof Payment
                ? stored
                : existing.payment_source === 'cashu'
                ? new CashuPayment(stored)
                : new Payment(stored);
        const preimage = existing.preimage || payment?.getPreimage;
        // LND reports a failed payment with a preimage of 64 zeros, which
        // does not hash to the payment hash: leave it to the pay handler,
        // as Payment.isIncomplete does
        if (!preimage || /^0+$/.test(preimage)) {
            return undefined;
        }

        return {
            result: {
                preimage,
                fees_paid: satsToMillisats(
                    Number(existing.fees_paid || payment?.getFee) || 0
                )
            },
            error: undefined
        };
    }

    private async handleLightningPayInvoice(
        connection: NWCConnection,
        request: Nip47PayInvoiceRequest,
        isCurrent: () => boolean
    ): NWCWalletServiceResponsePromise<Nip47PayResponse> {
        // Checked on entry (the request may have been queued across a
        // switch, delete or update) and again before each later call to
        // the node
        const rejectedBeforeStart = this.payRequestRejection(
            isCurrent,
            connection
        );
        if (rejectedBeforeStart) return rejectedBeforeStart;

        const invoiceInfo = await BackendUtils.decodePaymentRequest([
            request.invoice
        ]);
        const { amountSats, zeroAmountInvoice } =
            await NostrConnectUtils.resolvePayInvoiceAmount({
                paymentRequest: request.invoice,
                lightningDecodedPayReq: invoiceInfo,
                requestedAmountMsat: request.amount
            });

        const rejectedAfterDecode = this.payRequestRejection(
            isCurrent,
            connection
        );
        if (rejectedAfterDecode) return rejectedAfterDecode;

        if (invoiceInfo.expiry && invoiceInfo.timestamp) {
            const expiryTime =
                (Number(invoiceInfo.timestamp) + Number(invoiceInfo.expiry)) *
                1000;
            if (Date.now() > expiryTime) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.invoiceExpired'
                    ),
                    Nip47ErrorCode.INVOICE_EXPIRED
                );
            }
        }

        // Late-settling pays can be recorded failed when the 125s wait
        // expires; debit them before enforcing budget so a replay cannot
        // spend the same sats twice.
        try {
            await this.reconcilePendingPayInvoiceActivities(connection);
        } catch (error) {
            console.error('NWC: pay_invoice reconcile failed:', error);
        }

        const { paymentRequest, paymentHash: decodedPaymentHash } =
            await NostrConnectUtils.decodeInvoiceTags(request.invoice);
        // The connections may have been reloaded during the awaits above
        connection = this.storedConnection(connection);
        const existing = connection.findPayInvoiceActivity(
            paymentRequest || request.invoice,
            decodedPaymentHash
        );
        if (existing && connection.isUnresolvedPayInvoiceActivity(existing)) {
            const fees_paid =
                existing.fees_paid || existing.payment?.getFee || 0;

            return {
                result: {
                    preimage: '',
                    fees_paid: satsToMillisats(Number(fees_paid) || 0)
                },
                error: undefined
            };
        }

        // The node's payments cover the whole wallet. If it already has
        // this invoice settled or in flight and this connection has no
        // record of paying it, the payment was made by the user or by
        // another connection. Refuse, as the Cashu handler does, instead of
        // adopting that payment and returning its preimage. An own attempt
        // recorded failed is not refused: a dispatch rejected by a transport
        // error after reaching the node is recorded failed, is not
        // reconciled, and can settle, so refusing it would leave the spend
        // outside the budget.
        if (!existing) {
            let listed: Payment | undefined;
            try {
                listed = await this.findNodePaymentForInvoice(
                    request.invoice,
                    decodedPaymentHash,
                    Number(invoiceInfo.timestamp)
                );
            } catch (error) {
                // Without an answer the invoice may be paid already. An
                // error thrown from here would leave the client with no
                // reply at all.
                console.warn('NWC: pay_invoice payment lookup failed', error);
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.paymentStatusUnavailable'
                    ),
                    Nip47ErrorCode.INTERNAL_ERROR
                );
            }
            if (listed && NostrConnectUtils.isSettledPayment(listed)) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.invoiceAlreadyPaid'
                    ),
                    Nip47ErrorCode.INVALID_INVOICE
                );
            }
            // An in-flight payment can still fail, so don't tell the client
            // the invoice is paid
            if (listed && NostrConnectUtils.isListedPaymentInTransit(listed)) {
                return NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.paymentInProgress'
                    ),
                    Nip47ErrorCode.INVALID_INVOICE
                );
            }
            // The connections may have been reloaded during the lookup
            connection = this.storedConnection(connection);
        }

        if (amountSats <= 0) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.invalidAmount'
                ),
                Nip47ErrorCode.INVALID_INVOICE
            );
        }

        const budgetCheck = this.validateBudgetBeforePayment(
            connection,
            amountSats,
            Nip47ErrorCode.INSUFFICIENT_BALANCE
        );
        if (!budgetCheck.success) {
            return { result: undefined, error: budgetCheck.error };
        }

        // Backends that take no fee limit (LndHub) cannot cap the fee, so
        // the budget must also cover a fee reserve, held while pending.
        const enforcesFeeLimit = !!BackendUtils.supportsCustomFeeLimit();
        const feeReserveSats = enforcesFeeLimit
            ? undefined
            : NWCConnection.feeReserveSatsWithoutFeeLimit(amountSats);
        if (
            feeReserveSats !== undefined &&
            !connection.canSpend(amountSats + feeReserveSats)
        ) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.paymentAndFeeReserveExceedBudget',
                    {
                        amount: amountSats.toString(),
                        feeReserve: feeReserveSats.toString(),
                        remaining: connection.remainingBudget.toString()
                    }
                ),
                Nip47ErrorCode.INSUFFICIENT_BALANCE
            );
        }

        const rejectedAfterReconcile = this.payRequestRejection(
            isCurrent,
            connection
        );
        if (rejectedAfterReconcile) return rejectedAfterReconcile;

        const lightningBalance = await this.balanceStore.getLightningBalance(
            true
        );
        const currentLightningBalance = lightningBalance?.lightningBalance || 0;
        if (currentLightningBalance < amountSats) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.lightningInsufficientBalance',
                    {
                        amount: amountSats.toString(),
                        balance: currentLightningBalance.toString()
                    }
                ),
                Nip47ErrorCode.INSUFFICIENT_BALANCE
            );
        }

        const rejectedAfterBalance = this.payRequestRejection(
            isCurrent,
            connection
        );
        if (rejectedAfterBalance) return rejectedAfterBalance;
        connection = this.storedConnection(connection);

        // the fee cap is limited to the budget left after the amount.
        // Backends that ignore fee_limit_sat (LndHub) keep the full cap and
        // hold the fee reserve instead: a cap they never apply would only
        // tie up the budget.
        const feeLimitSats = enforcesFeeLimit
            ? connection.feeLimitSatsForPayment(
                  amountSats,
                  PAYMENT_FEE_LIMIT_SATS
              )
            : PAYMENT_FEE_LIMIT_SATS;

        const { hold, rejection } = await this.holdPaymentBeforeSend({
            id: paymentRequest || request.invoice,
            connection,
            isCurrent,
            amountSats,
            feeLimitSats: enforcesFeeLimit ? feeLimitSats : feeReserveSats,
            payment_source: 'lightning',
            paymentHash: decodedPaymentHash
        });
        if (rejection) return rejection;

        let paymentState: LightningPaymentState;
        try {
            paymentState = await this.sendLightningPayment(
                request.invoice,
                // nodes reject an amount for an invoice that already has one
                zeroAmountInvoice ? amountSats.toString() : undefined,
                feeLimitSats
            );
        } finally {
            this.sendingHolds.delete(hold);
        }

        // The node refused this send because it already has a payment for
        // the hash, so this send sent nothing. With no record for the
        // invoice, that payment was made after the lookup above by the
        // wallet or by another connection: refuse rather than adopt it
        // below. An own pending or timed-out attempt returned early above,
        // and an own attempt recorded failed may be the payment the node
        // has, as in the check above. LND's rejection is read from its
        // gRPC code where the backend records one; the node's error text
        // covers the backends that do not (LNC, LDK Node). A send that
        // returned a preimage settled and is never refused.
        const refusedForAnotherPayment =
            paymentState.refusedAsDuplicate ||
            [paymentState.payment_error, paymentState.error_msg].some(
                (message) =>
                    NostrConnectUtils.isAlreadyPaidError(message) ||
                    NostrConnectUtils.isDuplicatePaymentError(message) ||
                    NostrConnectUtils.isPaymentInTransitionError(message)
            );
        if (
            !paymentState.payment_preimage &&
            refusedForAnotherPayment &&
            !existing
        ) {
            await this.releaseUnsentHold(hold);
            const inTransition = [
                paymentState.payment_error,
                paymentState.error_msg
            ].some((message) =>
                NostrConnectUtils.isPaymentInTransitionError(message)
            );
            return NostrConnectUtils.createNip47Error(
                localeString(
                    inTransition
                        ? 'stores.NostrWalletConnectStore.error.paymentInProgress'
                        : 'stores.NostrWalletConnectStore.error.invoiceAlreadyPaid'
                ),
                Nip47ErrorCode.INVALID_INVOICE
            );
        }

        // The payment has been sent. A failed list refresh must not throw past
        // this point, or nothing would be recorded and the spend would escape
        // the budget; the outcome is then read from paymentState alone.
        let payments: Payment[] = [];
        try {
            payments = (await this.paymentsStore.getPayments()) || [];
        } catch (error) {
            console.warn(
                'NWC: payments refresh after pay_invoice failed',
                error
            );
        }
        // a rejected send request leaves no hash in the payment state
        const paymentHash = paymentState.payment_hash || decodedPaymentHash;
        const inTransitResult =
            NostrConnectUtils.resolveLightningPaymentInTransit({
                invoice: request.invoice,
                payments,
                paymentHash,
                paymentState
            });

        if (inTransitResult.inTransit) {
            await this.recordPendingPayment({
                rawInvoice: request.invoice,
                connection,
                amountSats,
                feeLimitSats: enforcesFeeLimit ? feeLimitSats : feeReserveSats,
                payment_source: 'lightning',
                payment: inTransitResult.payment,
                paymentHash: paymentHash || inTransitResult.payment?.paymentHash
            });

            const fees_paid =
                paymentState.payment_fee ||
                inTransitResult.payment?.getFee ||
                0;

            // NIP-47 requires preimage; empty string means HTLC is out but not settled (hodl/in-flight).
            return {
                result: {
                    preimage: '',
                    fees_paid: satsToMillisats(Number(fees_paid) || 0)
                },
                error: undefined
            };
        }

        const preimage = this.getSettledPreimage(paymentState);
        const fees_paid = paymentState.payment_fee;

        const payment =
            inTransitResult.payment ||
            NostrConnectUtils.findPaymentForInvoice(
                request.invoice,
                payments,
                paymentHash
            );

        // Deliberate: debit when the node shows this invoice settled even if
        // Zeus did not initiate the pay via this NWC connection. Without that,
        // a wallet-paid invoice retried over NWC would escape the budget cap.
        const settledEvidence =
            !!preimage ||
            (!!payment && NostrConnectUtils.isSettledPayment(payment));

        if (!settledEvidence) {
            const paymentError = this.checkPaymentErrors(
                paymentState,
                Nip47ErrorCode.FAILED_TO_PAY_INVOICE,
                localeString('views.SendingLightning.paymentTimedOut'),
                localeString(
                    'stores.NostrWalletConnectStore.error.noPreimageReceived'
                )
            );
            if (
                paymentError &&
                paymentError.error &&
                paymentError.error.code === Nip47ErrorCode.FAILED_TO_PAY_INVOICE
            ) {
                // a fee cap cut by the budget can be the reason no route was
                // found, so say so on route failures only. Other errors, such
                // as insufficient balance, keep their text.
                const message = String(paymentError.error.message);
                const errorMessage =
                    feeLimitSats < PAYMENT_FEE_LIMIT_SATS &&
                    NostrConnectUtils.isRouteFailureMessage(message)
                        ? `${message.replace(/\.$/, '')}. ${localeString(
                              'stores.NostrWalletConnectStore.error.feeLimitReducedByBudget',
                              { feeLimit: feeLimitSats.toString() }
                          )}`
                        : message;
                this.removeHold(hold);
                await this.recordFailedPayment({
                    rawInvoice: request.invoice,
                    connection,
                    amountSats,
                    payment_source: 'lightning',
                    errorMessage
                });
                await this.flushScheduledSave();
                return NostrConnectUtils.createNip47Error(
                    errorMessage,
                    Nip47ErrorCode.FAILED_TO_PAY_INVOICE
                );
            }
        }

        const feeSats = Number(payment?.getFee) || Number(fees_paid) || 0;

        // a zero-amount invoice the wallet already settled is debited at
        // what was paid, not at the amount this request asked for
        const settledAmountSats =
            zeroAmountInvoice &&
            payment &&
            NostrConnectUtils.isSettledPayment(payment)
                ? Math.ceil(Number(payment.getAmount)) || amountSats
                : amountSats;

        // Debit the budget on any evidence of settlement, not only when the
        // payments-list lookup succeeds: with a preimage in hand the payment
        // definitely settled, and skipping finalizePayment on a list miss
        // would let the spend escape the budget permanently (it records no
        // activity, so pendingSpendSats never sees it either).
        if (payment || preimage) {
            await this.finalizePayment({
                rawInvoice: request.invoice,
                type: 'pay_invoice',
                decoded:
                    payment ||
                    NostrConnectUtils.buildSettledPaymentFallback({
                        invoice: request.invoice,
                        payment_source: 'lightning',
                        amountSats,
                        preimage,
                        feeSats: fees_paid,
                        paymentHash
                    }),
                payment_source: 'lightning',
                connection,
                amountSats: settledAmountSats,
                feeSats,
                paymentHash: paymentHash || payment?.paymentHash
            });
        }

        return {
            result: {
                preimage:
                    preimage || NostrConnectUtils.getSettledPreimage(payment),
                fees_paid: satsToMillisats(feeSats)
            },
            error: undefined
        };
    }

    private async handleCashuPayInvoice(
        connection: NWCConnection,
        request: Nip47PayInvoiceRequest,
        isCurrent: () => boolean
    ): NWCWalletServiceResponsePromise<Nip47PayResponse> {
        // Checked on entry and before the melt, as in handleLightningPayInvoice
        const rejectedBeforeStart = this.payRequestRejection(
            isCurrent,
            connection
        );
        if (rejectedBeforeStart) return rejectedBeforeStart;

        if (!this.isCashuConfigured) {
            const selectedMintUrl = this.cashuStore.selectedMintUrl;
            const errorMessage = !selectedMintUrl
                ? localeString(
                      'stores.NostrWalletConnectStore.error.noCashuMintSelected'
                  )
                : localeString(
                      'stores.NostrWalletConnectStore.error.cashuMintNotConfigured',
                      { mintUrl: selectedMintUrl }
                  );
            return NostrConnectUtils.createNip47Error(
                errorMessage,
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }

        // Settle or release the holds CashuStore has resolved, as in
        // handleLightningPayInvoice. Without it a melt CashuStore dropped
        // would keep answering as in flight below.
        try {
            await this.reconcilePendingPayInvoiceActivities(connection);
        } catch (error) {
            console.error('NWC: pay_invoice reconcile failed:', error);
        }

        // A retry of an invoice that is still in flight gets the in-flight
        // reply. Asking the mint to melt it again would fail and report a
        // failure for a payment that may still settle.
        const { paymentRequest, paymentHash: decodedPaymentHash } =
            await NostrConnectUtils.decodeInvoiceTags(request.invoice);
        // The connections may have been reloaded during the awaits above
        connection = this.storedConnection(connection);
        const existing = connection.findPayInvoiceActivity(
            paymentRequest || request.invoice,
            decodedPaymentHash
        );
        if (existing && connection.isUnresolvedPayInvoiceActivity(existing)) {
            return {
                result: {
                    preimage: '',
                    fees_paid: 0
                },
                error: undefined
            };
        }

        // The plan is this request's own: the send screens call getPayReq
        // on the same store, outside the payment queue, and get theirs
        const plan = await this.cashuStore.getPayReq(request.invoice);
        const invoice = plan.payReq;
        const decodeError = plan.error;

        if (decodeError) {
            return NostrConnectUtils.createNip47Error(
                decodeError,
                Nip47ErrorCode.INVALID_INVOICE
            );
        }
        if (!invoice) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToDecodeInvoice'
                ),
                Nip47ErrorCode.INVALID_INVOICE
            );
        }
        if (invoice.isPaid) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.invoiceAlreadyPaid'
                ),
                Nip47ErrorCode.INVALID_INVOICE
            );
        }
        if (invoice.isExpired) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.invoiceExpired'
                ),
                Nip47ErrorCode.INVALID_INVOICE
            );
        }
        if (!invoice.getPaymentRequest?.trim()) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.invalidPaymentRequest'
                ),
                Nip47ErrorCode.INVALID_INVOICE
            );
        }

        const amountSats = await NostrConnectUtils.getPayInvoiceAmountSats({
            paymentRequest: request.invoice,
            decodedInvoice: invoice
        });

        if (amountSats <= 0) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.invalidAmount'
                ),
                Nip47ErrorCode.INVALID_INVOICE
            );
        }

        // The connections may have been reloaded during the awaits above
        connection = this.storedConnection(connection);
        const budgetCheck = this.validateBudgetBeforePayment(
            connection,
            amountSats,
            Nip47ErrorCode.INSUFFICIENT_BALANCE
        );
        if (!budgetCheck.success) {
            return { result: undefined, error: budgetCheck.error };
        }

        // The mint can spend up to the melt quote's fee reserve on top of
        // the amount, and nothing caps the fee below that, so the budget
        // has to cover both. getPayReq above fetched the quote.
        const feeReserveSats = Math.ceil(Number(plan.feeEstimate)) || 0;
        if (
            feeReserveSats > 0 &&
            !connection.canSpend(amountSats + feeReserveSats)
        ) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.paymentAndFeeReserveExceedBudget',
                    {
                        amount: amountSats.toString(),
                        feeReserve: feeReserveSats.toString(),
                        remaining: connection.remainingBudget.toString()
                    }
                ),
                Nip47ErrorCode.INSUFFICIENT_BALANCE
            );
        }

        const currentBalance = this.cashuStore.spendableBalanceSats || 0;
        if (currentBalance < amountSats) {
            return NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.cashuInsufficientBalance',
                    {
                        amount: amountSats.toString(),
                        balance: currentBalance.toString()
                    }
                ),
                Nip47ErrorCode.INSUFFICIENT_BALANCE
            );
        }

        const rejectedAfterDecode = this.payRequestRejection(
            isCurrent,
            connection
        );
        if (rejectedAfterDecode) return rejectedAfterDecode;

        // The quote payLnInvoiceFromEcash melts, from this request's plan
        const meltQuoteId = plan.meltQuote?.quote;
        const { hold, rejection } = await this.holdPaymentBeforeSend({
            id: paymentRequest || request.invoice,
            connection,
            isCurrent,
            amountSats,
            feeLimitSats:
                Math.ceil(
                    Number(plan.feeEstimate ?? plan.meltQuote?.fee_reserve)
                ) || 0,
            payment_source: 'cashu',
            paymentHash: decodedPaymentHash
        });
        if (rejection) return rejection;

        let cashuInvoice: CashuPayment | undefined;
        try {
            cashuInvoice = await this.cashuStore.payLnInvoiceFromEcash({
                amount: amountSats.toString(),
                plan
            });
        } finally {
            this.sendingHolds.delete(hold);
        }

        // The mint took the melt but has not settled it. Hold the amount
        // plus the fee reserve, as the lightning leg holds an in-transit
        // payment, until reconcile sees CashuStore settle or drop it.
        //
        // inFlightPayment is shared with the send screens, which can clear
        // it while payLnInvoiceFromEcash syncs balances before returning.
        // The payment recorded for this melt quote is not cleared.
        const storeInFlightPayment = this.cashuStore.inFlightPayment;
        const inFlightPayment =
            storeInFlightPayment?.bolt11 === request.invoice
                ? storeInFlightPayment
                : !cashuInvoice && meltQuoteId
                ? this.cashuStore.payments?.find(
                      (p) =>
                          p.isInTransit &&
                          p.meltResponse?.quote?.quote === meltQuoteId
                  )
                : undefined;
        if (inFlightPayment) {
            await this.recordPendingPayment({
                rawInvoice: request.invoice,
                connection,
                amountSats,
                feeLimitSats:
                    Math.ceil(
                        Number(inFlightPayment.meltResponse?.quote?.fee_reserve)
                    ) || 0,
                payment_source: 'cashu',
                payment: inFlightPayment
            });

            // NIP-47 requires preimage; empty string means the payment is
            // in flight, as on the lightning leg
            return {
                result: {
                    preimage: '',
                    fees_paid: 0
                },
                error: undefined
            };
        }

        if (!cashuInvoice || cashuInvoice.isFailed) {
            const paymentErrorMsg =
                this.cashuStore.paymentErrorMsg ||
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToPayInvoice'
                );
            this.removeHold(hold);
            await this.recordFailedPayment({
                rawInvoice: request.invoice,
                connection,
                amountSats,
                payment_source: 'cashu',
                errorMessage: paymentErrorMsg
            });
            await this.flushScheduledSave();
            return NostrConnectUtils.createNip47Error(
                paymentErrorMsg,
                Nip47ErrorCode.FAILED_TO_PAY_INVOICE
            );
        }

        const payment = this.cashuStore.payments?.find(
            (p) => p.getPaymentRequest === request.invoice
        );

        // The melt succeeded (failure returned above), so debit the budget
        // unconditionally: gating on the payments-list lookup would let the
        // spend escape the budget when the list misses the fresh melt.
        //
        // A melt that CashuStore could only confirm from its quote has no
        // known fee. The mint may have spent up to the fee reserve, so debit
        // and report that rather than a free payment.
        const feeSats = cashuInvoice.fee_unknown
            ? Number(cashuInvoice.meltResponse?.quote?.fee_reserve) || 0
            : Number(cashuInvoice.getFee) || Number(payment?.getFee) || 0;
        await this.finalizePayment({
            rawInvoice: request.invoice,
            decoded:
                payment ||
                NostrConnectUtils.buildSettledPaymentFallback({
                    invoice: request.invoice,
                    payment_source: 'cashu',
                    amountSats,
                    preimage: cashuInvoice.getPreimage,
                    feeSats
                }),
            type: 'pay_invoice',
            payment_source: 'cashu',
            amountSats,
            feeSats,
            connection,
            paymentHash: payment?.paymentHash
        });

        return {
            result: {
                // Never fall back to the invoice itself: NIP-47 clients
                // treat this field as proof of payment, and a bolt11
                // string is not one. Mirrors the lightning leg.
                preimage:
                    cashuInvoice.getPreimage || payment?.getPreimage || '',
                fees_paid: satsToMillisats(feeSats)
            },
            error: undefined
        };
    }
    @action
    private checkAndResetAllBudgets = async (): Promise<void> => {
        let needsSave = false;
        runInAction(() => {
            for (const connection of this.connections) {
                const changed = connection.checkAndResetBudgetIfNeeded(
                    this.maxBudgetLimit
                );
                if (changed) {
                    needsSave = true;
                }
            }
        });

        if (needsSave) {
            this.scheduleSave();
        }
    };
    @action
    public async clearWarnings(
        connectionId: string,
        warningType: ConnectionWarningType
    ): Promise<void> {
        const { connection } = this.getConnection({ connectionId });
        if (!connection) return;
        switch (warningType) {
            case ConnectionWarningType.WalletBalanceLowerThanBudget:
                runInAction(() => {
                    connection.checkAndResetBudgetIfNeeded(this.maxBudgetLimit);
                    connection.removeWarning(warningType);
                    this.findAndUpdateConnection(connection, false);
                });
                break;
            default:
                runInAction(() => {
                    connection.removeWarning(warningType);
                });
        }
        this.scheduleSave();
    }

    // HELPER METHODS

    private validateBudgetBeforePayment(
        connection: NWCConnection,
        amountSats: number,
        errorCode: Nip47ErrorCode = Nip47ErrorCode.INSUFFICIENT_BALANCE,
        fallbackErrorMessage?: string
    ):
        | { success: true }
        | { success: false; error: { code: string; message: string } } {
        const budgetValidation =
            connection.validateBudgetBeforePayment(amountSats);
        if (!budgetValidation.success) {
            return {
                success: false,
                error: NostrConnectUtils.createNip47Error(
                    budgetValidation.errorMessage ||
                        fallbackErrorMessage ||
                        localeString(
                            'stores.NostrWalletConnectStore.error.connectionInsufficientBalance',
                            {
                                amount: amountSats.toString(),
                                balance: connection.remainingBudget.toString()
                            }
                        ),
                    errorCode
                ).error
            };
        }
        return { success: true };
    }

    /**
     * Gates Cashu make_invoice status polling in getActivities (mint round-trip)
     * using the same min-age and per-connection debounce as pay_invoice refresh.
     */
    private shouldRefreshPendingCashuInvoices(
        connectionId: string,
        pendingCashuInvoices: ConnectionActivity[]
    ): boolean {
        const now = Date.now();
        const oldestPendingMs = Math.max(
            0,
            ...pendingCashuInvoices.map(
                (activity) => now - (activity.createdAt?.getTime() ?? now)
            )
        );

        if (oldestPendingMs < PENDING_PAYMENT_STATUS_MIN_AGE_MS) {
            return false;
        }

        const lastFetch =
            this.lastPendingInvoiceStatusFetchByConnection.get(connectionId) ??
            0;
        if (now - lastFetch < PENDING_PAYMENT_STATUS_REFRESH_MS) {
            return false;
        }

        return true;
    }

    /**
     * Promotes pending (and timeout-failed) pay_invoice activities that have
     * since settled or failed. Used by the activity screen, list_transactions,
     * and pay_invoice budget checks. A payment recorded failed after the store
     * wait can still settle; without this, that spend never hits the budget.
     * Node fetches are rate limited by the helper below.
     */
    private async reconcilePendingPayInvoiceActivities(
        connection: NWCConnection
    ): Promise<boolean> {
        let changed = false;

        const pending = connection.activity.filter(
            (a) =>
                connection.isUnresolvedPayInvoiceActivity(a) &&
                !this.isSendingPayment(connection, a)
        );
        if (pending.length === 0) return false;

        const lightningPending = pending.filter(
            (a) => a.payment_source !== 'cashu'
        );
        const payments =
            lightningPending.length > 0
                ? await this.getPaymentsForPendingPayInvoiceRefresh(
                      connection.id,
                      lightningPending
                  )
                : [];
        // The connections may have been reloaded during the fetch, and only
        // the stored connection is saved
        const stored = this.storedConnection(connection);

        for (const activity of pending) {
            if (activity.payment_source !== 'cashu') continue;
            if (this.isSendingPayment(stored, activity)) continue;
            const current =
                stored.findPayInvoiceActivity(
                    activity.id,
                    activity.paymentHash
                ) ?? activity;
            if (this.applyCashuPayInvoiceReconcile(current, stored)) {
                changed = true;
            }
        }

        for (const activity of lightningPending) {
            // a new attempt may have started during the fetch
            if (this.isSendingPayment(stored, activity)) continue;
            const payment = NostrConnectUtils.findPaymentForInvoice(
                activity.id,
                payments,
                activity.paymentHash
            );
            // finalizePayment or a reload may have replaced the row during
            // the await
            const findCurrent = () =>
                stored.findPayInvoiceActivity(
                    activity.id,
                    activity.paymentHash
                ) ?? activity;
            if (!payment) {
                if (this.abandonStaleUnresolvedPayInvoiceHold(findCurrent())) {
                    changed = true;
                }
                continue;
            }

            let transitionedToSuccess = false;
            let current = activity;

            runInAction(() => {
                current = findCurrent();
                const statusBefore = current.status;
                if (this.applyPayInvoiceReconcile(current, stored, payment)) {
                    changed = true;
                }
                transitionedToSuccess =
                    statusBefore !== 'success' && current.status === 'success';
            });

            if (transitionedToSuccess) {
                void this.notifyConnection(stored, 'payment_sent', current);
            }
        }

        if (changed) {
            this.scheduleMaxBudgetRefresh();
            this.findAndUpdateConnection(stored);
            // write a debit now, like finalizePayment does. A reconcile that
            // finishes after the app went to background on Android would
            // otherwise wait for a timer that does not fire there.
            await this.flushScheduledSave();
        }
        return changed;
    }

    /**
     * Release a hold the node will never list. Non-timeout error exits reconcile
     * and prune protection so budget and replay recover without deleting the
     * connection.
     */
    private abandonStaleUnresolvedPayInvoiceHold(
        activity: ConnectionActivity
    ): boolean {
        if (!NostrConnectUtils.isPayInvoiceHoldAbandoned(activity)) {
            return false;
        }

        runInAction(() => {
            activity.status = 'failed';
            activity.error = 'error.paymentFailed';
        });
        return true;
    }

    /**
     * Settles a pending cashu pay_invoice from CashuStore, where
     * reconcilePendingMelts marks an in-flight melt SUCCEEDED or drops it.
     */
    private applyCashuPayInvoiceReconcile(
        activity: ConnectionActivity,
        connection: NWCConnection
    ): boolean {
        if (activity.isBudgetDebited || activity.status !== 'pending') {
            return false;
        }

        const cashuPayments = this.cashuStore.payments;
        const quote = (activity.payment as CashuPayment | null | undefined)
            ?.meltResponse?.quote?.quote;
        // The activity id is the decoded, lowercased invoice. CashuStore
        // keeps the invoice as the NWC client sent it, which may be
        // uppercase.
        const invoice = activity.id.toLowerCase();
        // A hold's melt quote names its melt. An entry for another quote
        // of the same invoice is another attempt, so a hold with a quote
        // is matched by quote alone, as the tracked melts are below.
        const payment = quote
            ? cashuPayments?.find((p) => p.meltResponse?.quote?.quote === quote)
            : cashuPayments?.find(
                  (p) => p.getPaymentRequest?.toLowerCase() === invoice
              ) ||
              (activity.paymentHash
                  ? cashuPayments?.find(
                        (p) => p.paymentHash === activity.paymentHash
                    )
                  : undefined);

        if (!payment) {
            // CashuStore drops an in-flight payment once the mint settles
            // the melt without paying it. Only trust its absence once the
            // wallet is loaded and the melt is no longer tracked. A hold
            // with no melt quote is matched to its melt by invoice.
            const dropped =
                this.cashuStore.cdkInitialized &&
                !!cashuPayments &&
                !this.cashuStore.pendingMelts.some((melt) =>
                    quote
                        ? melt.quote === quote
                        : melt.request?.toLowerCase() === invoice
                );
            if (dropped) {
                runInAction(() => {
                    activity.status = 'failed';
                    activity.error = 'error.paymentFailed';
                });
                return true;
            }
            // No age limit: a melt the wallet has not loaded yet may have
            // settled, and a released hold would never be debited
            return false;
        }

        if (payment.isInTransit) return false;

        runInAction(() => {
            if (payment.isFailed) {
                activity.status = 'failed';
                activity.error = 'error.paymentFailed';
            } else {
                // A melt settled from its quote has no known fee, and the
                // mint may have spent up to the fee reserve
                const feeSats = payment.fee_unknown
                    ? Number(payment.meltResponse?.quote?.fee_reserve) ||
                      Number(activity.feeLimitSats) ||
                      0
                    : Number(payment.getFee) || 0;
                const amountSats =
                    Math.ceil(Number(activity.satAmount)) ||
                    Math.ceil(Number(payment.getAmount) || 0);
                activity.status = 'success';
                activity.error = undefined;
                activity.fees_paid = feeSats;
                const spendSats =
                    amountSats + NostrConnectUtils.resolveFeeSats(feeSats);
                if (spendSats > 0) {
                    connection.trackSpending(spendSats, this.maxBudgetLimit);
                    activity.isBudgetDebited = true;
                }
            }
            activity.payment = payment;
        });
        return true;
    }

    private applyPayInvoiceReconcile(
        activity: ConnectionActivity,
        connection: NWCConnection,
        raw: Payment
    ): boolean {
        if (activity.isBudgetDebited) return false;
        if (activity.status !== 'pending' && activity.status !== 'failed') {
            return false;
        }

        const listed = new Payment(raw);
        const before = {
            status: activity.status,
            error: activity.error,
            fees_paid: activity.fees_paid,
            isBudgetDebited: !!activity.isBudgetDebited,
            paymentHash:
                activity.payment instanceof Payment
                    ? activity.payment.paymentHash
                    : undefined,
            paymentStatus: activity.payment?.status
        };

        // In-transit first: a payment the node still lists as in flight
        // keeps its budget hold
        if (NostrConnectUtils.isListedPaymentInTransit(raw)) {
            activity.status = 'pending';
            activity.error = undefined;
        } else if (NostrConnectUtils.isListedPaymentFailed(raw)) {
            activity.status = 'failed';
            activity.error = NostrConnectUtils.paymentFailureReasonLocaleKey(
                listed.failure_reason
            );
        } else if (!raw.isIncomplete) {
            activity.status = 'success';
            activity.error = undefined;
            const amountSats =
                Math.ceil(Number(activity.satAmount)) ||
                Math.ceil(Number(raw.getAmount) || 0);
            const feeSats = Number(raw.getFee) || 0;
            activity.fees_paid = feeSats;
            const spendSats =
                amountSats + NostrConnectUtils.resolveFeeSats(feeSats);
            if (spendSats > 0) {
                connection.trackSpending(spendSats, this.maxBudgetLimit);
                activity.isBudgetDebited = true;
            }
        } else {
            return false;
        }

        activity.payment = listed;

        return (
            before.status !== activity.status ||
            before.error !== activity.error ||
            before.fees_paid !== activity.fees_paid ||
            before.isBudgetDebited !== !!activity.isBudgetDebited ||
            before.paymentHash !== listed.paymentHash ||
            before.paymentStatus !== listed.status
        );
    }

    private async getPaymentsForPendingPayInvoiceRefresh(
        connectionId: string,
        lightningPending: ConnectionActivity[]
    ): Promise<Payment[]> {
        const cached = this.paymentsStore.payments || [];
        const now = Date.now();
        const oldestPendingMs = Math.max(
            0,
            ...lightningPending.map(
                (activity) => now - (activity.createdAt?.getTime() ?? now)
            )
        );

        if (oldestPendingMs < PENDING_PAYMENT_STATUS_MIN_AGE_MS) {
            return cached;
        }

        const lastFetch =
            this.lastPendingPaymentStatusFetchByConnection.get(connectionId) ??
            0;
        if (now - lastFetch < PENDING_PAYMENT_STATUS_REFRESH_MS) {
            return cached;
        }

        const lookedUp = await this.lookupPendingPaymentsByHash(
            lightningPending
        );
        if (lookedUp) {
            this.lastPendingPaymentStatusFetchByConnection.set(
                connectionId,
                now
            );
            return lookedUp;
        }

        await this.paymentsStore.getPayments();
        this.lastPendingPaymentStatusFetchByConnection.set(connectionId, now);
        return this.paymentsStore.payments || [];
    }

    /**
     * Targeted per-hash lookups for the pending pay_invoice refresh: the
     * by-hash question is answered by lookupPayment instead of fetching
     * and scanning the payment list, so cost scales with the request
     * rather than with payment history (issue #4286). Returns undefined
     * when the backend has no lookup, a pending activity lacks a payment
     * hash (matching it needs the list's payment_request strings), or a
     * lookup fails; callers fall back to the list scan. Null lookup
     * results are dropped: the node has no record of that payment, which
     * downstream absence handling (stale-hold abandonment) already covers.
     */
    private async lookupPendingPaymentsByHash(
        lightningPending: ConnectionActivity[]
    ): Promise<Payment[] | undefined> {
        if (!BackendUtils.supportsPaymentLookup()) return undefined;

        const hashes = lightningPending.map((activity) => activity.paymentHash);
        if (hashes.some((hash) => !hash)) return undefined;

        const uniqueHashes = [...new Set(hashes as string[])];
        try {
            const results = await Promise.all(
                uniqueHashes.map((payment_hash) =>
                    BackendUtils.lookupPayment({
                        payment_hash,
                        trackTimeoutMs: PENDING_PAYMENT_LOOKUP_TRACK_TIMEOUT_MS
                    })
                )
            );
            return results
                .filter((raw) => !!raw)
                .map((raw) => new Payment(raw));
        } catch {
            return undefined;
        }
    }

    /**
     * The node's payment for an invoice, if it has one, for the check
     * before a pay_invoice send. Asks by hash where the backend can: one
     * small request instead of the payment list, and no miss for a payment
     * older than the list reaches (LND's newest 500, CLN's newest 150).
     * Falls back to the list when the backend has no lookup, the invoice
     * has no decoded hash, or the lookup rejects. Embedded LND and LNC
     * confirm a not-found answer with a page scan, which cannot rule a
     * payment out when the page is full; the scan is bounded from the
     * invoice's creation time, since a payment of it cannot be older.
     */
    private async findNodePaymentForInvoice(
        invoice: string,
        paymentHash: string | undefined,
        invoiceTimestampSeconds: number
    ): Promise<Payment | undefined> {
        if (paymentHash && BackendUtils.supportsPaymentLookup()) {
            const creation_date_start =
                invoiceTimestampSeconds > 0
                    ? Math.max(
                          0,
                          Math.floor(
                              invoiceTimestampSeconds -
                                  INVOICE_PAYMENT_LOOKUP_SLACK_MS / 1000
                          )
                      )
                    : undefined;
            try {
                const raw = await BackendUtils.lookupPayment({
                    payment_hash: paymentHash,
                    ...(creation_date_start ? { creation_date_start } : {}),
                    trackTimeoutMs: PENDING_PAYMENT_LOOKUP_TRACK_TIMEOUT_MS
                });
                return raw ? new Payment(raw) : undefined;
            } catch {
                // answered from the list below
            }
        }
        return NostrConnectUtils.findPaymentForInvoice(
            invoice,
            await this.paymentsStore.getPayments(),
            paymentHash
        );
    }

    private findLightningInvoiceInStore(invoice: Invoice): Invoice | undefined {
        const rHash = invoice.getRHash;
        const paymentRequest = invoice.getPaymentRequest;
        return this.invoicesStore.invoices?.find(
            (inv) =>
                (rHash && inv.getRHash === rHash) ||
                (paymentRequest && inv.getPaymentRequest === paymentRequest)
        );
    }

    /** Store list first, then lookupInvoice — shared by activity refresh paths. */
    private async refreshLightningInvoiceFromNode(
        invoice: Invoice
    ): Promise<Invoice | undefined> {
        const fromStore = this.findLightningInvoiceInStore(invoice);
        if (fromStore?.isPaid) {
            return fromStore;
        }

        const rHash = invoice.getRHash;
        if (!rHash) {
            return fromStore;
        }

        try {
            const raw = await BackendUtils.lookupInvoice({ r_hash: rHash });
            if (raw && typeof raw === 'object') {
                return new Invoice(raw);
            }
        } catch {
            // lookupInvoice throws when the hash is unknown on this backend
        }
        return fromStore;
    }

    private async reconcilePendingLightningMakeInvoice(
        requestConnection: NWCConnection,
        requestActivity: ConnectionActivity
    ): Promise<ConnectionActivity> {
        const invoice = NostrConnectUtils.coerceLightningInvoice(
            requestActivity.invoice
        );
        if (!invoice) return requestActivity;

        const lookedUp = await NostrConnectUtils.lookupInvoicePaidFromNode({
            paymentRequest: invoice.getPaymentRequest,
            rHash: invoice.getRHash
        });
        const settled = lookedUp || invoice.isPaid;

        if (settled) {
            const refreshed = await this.refreshLightningInvoiceFromNode(
                invoice
            );
            const { connection, activity } = this.storedMakeInvoiceActivity(
                requestConnection,
                requestActivity
            );
            this.settleMakeInvoice(connection, activity, () => {
                activity.status = 'success';
                const paidInvoice = refreshed || invoice;
                if (refreshed) {
                    activity.invoice = refreshed;
                }
                const preimage = paidInvoice.getRPreimage;
                if (preimage) {
                    activity.preimage = preimage;
                }
            });
            return activity;
        }

        const { activity } = this.storedMakeInvoiceActivity(
            requestConnection,
            requestActivity
        );
        // Only close the invoice when the node answered "unpaid": a failed
        // lookup (Tor drop, node still starting) leaves it pending to retry
        if (invoice.isExpired && lookedUp === false) {
            runInAction(() => {
                if (activity.status === 'pending') {
                    activity.status = 'expired';
                }
            });
        }
        return activity;
    }

    private async backfillStalePaidLightningMakeInvoice(
        activity: ConnectionActivity
    ): Promise<void> {
        if (
            activity.type !== 'make_invoice' ||
            activity.status !== 'success' ||
            activity.payment_source === 'cashu'
        ) {
            return;
        }

        const invoice = NostrConnectUtils.coerceLightningInvoice(
            activity.invoice
        );
        if (!invoice || invoice.isPaid) {
            return;
        }

        const refreshed = await this.refreshLightningInvoiceFromNode(invoice);
        if (!refreshed?.isPaid) return;

        runInAction(() => {
            activity.invoice = refreshed;
            const preimage = refreshed.getRPreimage;
            if (preimage) {
                activity.preimage = preimage;
            }
        });
    }

    // LND reports an unsettled payment (FAILED, IN_FLIGHT) with an all-zero
    // preimage, which isIncomplete flags: that is not proof of settlement.
    private getSettledPreimage(
        paymentState: LightningPaymentState
    ): string | null {
        return paymentState.isIncomplete ? null : paymentState.payment_preimage;
    }

    private checkPaymentErrors(
        paymentState: LightningPaymentState,
        errorCode: Nip47ErrorCode,
        timeoutMessage?: string,
        noPreimageMessage?: string
    ): void | { result: undefined; error: { code: string; message: string } } {
        if (
            NostrConnectUtils.isTransactionsStorePaymentInTransit(paymentState)
        ) {
            return undefined;
        }

        if (paymentState.payment_error) {
            return NostrConnectUtils.createNip47Error(
                paymentState.payment_error,
                errorCode
            );
        }

        if (paymentState.error && paymentState.error_msg) {
            return NostrConnectUtils.createNip47Error(
                paymentState.error_msg,
                errorCode
            );
        }
        if (paymentState.loading && timeoutMessage) {
            return NostrConnectUtils.createNip47Error(
                timeoutMessage,
                errorCode
            );
        }
        const preimage = this.getSettledPreimage(paymentState);
        const paymentCompleted = !paymentState.loading;
        const hasPaymentHash = !!paymentState.payment_hash;
        const hasSuccessStatus =
            paymentState.status === 'complete' ||
            paymentState.status === 'SUCCEEDED';
        const hasInFlightStatus = NostrConnectUtils.isInFlightPaymentStatus(
            paymentState.status
        );

        const canAssumeSuccess =
            paymentCompleted &&
            !paymentState.error &&
            (hasPaymentHash || hasSuccessStatus || hasInFlightStatus);

        if (!preimage && noPreimageMessage && !canAssumeSuccess) {
            return NostrConnectUtils.createNip47Error(
                noPreimageMessage,
                errorCode
            );
        }
    }

    /**
     * Sends a pay_invoice payment and resolves with the outcome of that
     * payment alone, or with `loading` still true if it has none after the
     * payment timeout. The outcome is not read from TransactionsStore's
     * observables: the user's own payments write to them as well.
     */
    private async sendLightningPayment(
        payment_request: string,
        amount: string | undefined,
        feeLimitSats: number
    ): Promise<LightningPaymentState> {
        // the backend the payment is sent to; the wallet may be switched
        // while the send is out
        const { implementation } = this.settingsStore;
        const pending: LightningPaymentState = {
            loading: true,
            status: null,
            isIncomplete: null,
            error: false,
            error_msg: null,
            payment_error: null,
            payment_hash: null,
            payment_preimage: null,
            payment_fee: null,
            refusedAsDuplicate: false
        };
        const maxWaitTime = (PAYMENT_TIMEOUT_SECONDS + 5) * 1000;

        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const timedOut = new Promise<LightningPaymentState>((resolve) => {
            timeoutId = setTimeout(() => resolve(pending), maxWaitTime);
        });
        const completed = this.transactionsStore
            .sendPaymentSilently({
                payment_request,
                amount,
                max_parts: '1',
                fee_limit_sat: feeLimitSats,
                timeout_seconds: PAYMENT_TIMEOUT_SECONDS
            })
            .then(
                (result: any): LightningPaymentState => ({
                    ...pending,
                    ...this.transactionsStore.getPaymentOutcome(result),
                    loading: false
                })
            )
            .catch(
                (err: Error): LightningPaymentState => ({
                    ...pending,
                    loading: false,
                    error: true,
                    mayHaveBeenSent: mayHaveBeenSent(err, implementation),
                    error_msg:
                        errorToUserFriendly(err) ||
                        localeString('error.sendingPayment'),
                    refusedAsDuplicate: isPaymentRefusedAsDuplicate(err)
                })
            );

        return Promise.race([completed, timedOut]).finally(() =>
            clearTimeout(timeoutId)
        );
    }

    /**
     * Processes payment completion: tracks spending, saves, and shows notification
     */
    private async finalizePayment({
        rawInvoice,
        type,
        payment_source,
        decoded,
        connection: requestConnection,
        amountSats,
        feeSats = 0,
        paymentHash: paymentHashParam
    }: {
        rawInvoice: string;
        type: ConnectionActivityType;
        payment_source: ConnectionPaymentSourceType;
        decoded: Payment | CashuPayment | null;
        connection: NWCConnection;
        amountSats: number;
        feeSats?: number;
        paymentHash?: string;
    }): Promise<void> {
        const { paymentRequest, paymentHash: decodedPaymentHash } =
            await NostrConnectUtils.decodeInvoiceTags(rawInvoice);
        // The connections may have been reloaded during the payment
        const connection = this.storedConnection(requestConnection);
        const id = paymentRequest || rawInvoice;
        const paymentHash =
            paymentHashParam ||
            decodedPaymentHash ||
            decoded?.paymentHash ||
            undefined;

        // Budget is whole sats; round fractional fees up (0.026 → 1, 1.999 → 2).
        const budgetFeeSats = NostrConnectUtils.resolveFeeSats(feeSats);
        let notifyActivity: ConnectionActivity | undefined;

        runInAction(() => {
            const existing = connection.findPayInvoiceActivity(id, paymentHash);
            const alreadyDebited =
                !!existing?.isBudgetDebited || existing?.status === 'success';

            if (!alreadyDebited) {
                connection.trackSpending(
                    amountSats + budgetFeeSats,
                    this.maxBudgetLimit
                );
            }

            this.upsertPayInvoiceActivity(connection, {
                id,
                type,
                payment: this.toConnectionActivityPayment(
                    payment_source,
                    decoded
                ),
                status: 'success',
                payment_source,
                satAmount: amountSats,
                // Stored internally in sats (may be fractional). NIP-47 `fees_paid` is
                // msats; convert to msats only when mapping to the NIP-47 response.
                fees_paid: feeSats,
                isBudgetDebited: true,
                ...(paymentHash ? { paymentHash } : {})
            });
            // A settled payment that a reconcile already recorded has been
            // notified then
            if (!alreadyDebited) {
                notifyActivity = connection.findPayInvoiceActivity(
                    id,
                    paymentHash
                );
            }
        });
        // write the debit now instead of on the timer, so it is not lost if
        // the process ends before the timer fires
        await this.flushScheduledSave();
        this.scheduleMaxBudgetRefresh();
        NostrConnectUtils.notifyOutgoingNwcPayment(amountSats, connection.name);
        if (notifyActivity) {
            void this.notifyConnection(
                connection,
                'payment_sent',
                notifyActivity
            );
        }
    }

    /**
     * Holds the budget for a payment and writes the hold to storage before
     * the payment is sent. The app can be stopped while the send is out (up
     * to PAYMENT_TIMEOUT_SECONDS, e.g. for a hodl invoice), and without a
     * stored hold nothing would show after a restart that the payment was
     * made: it would never be debited. Reconcile settles or releases a hold
     * left behind that way.
     *
     * Returns a rejection, with nothing held, when the hold could not be
     * written or the request may no longer be paid. On success the hold is in
     * sendingHolds; the caller removes it from there once the send returns.
     */
    private async holdPaymentBeforeSend({
        id,
        connection,
        isCurrent,
        amountSats,
        feeLimitSats,
        payment_source,
        paymentHash
    }: {
        id: string;
        connection: NWCConnection;
        isCurrent: () => boolean;
        amountSats: number;
        feeLimitSats?: number;
        payment_source: ConnectionPaymentSourceType;
        paymentHash?: string;
    }): Promise<
        | { hold: PaymentHold; rejection?: undefined }
        | { hold?: undefined; rejection: Nip47ErrorResponse }
    > {
        const previous = connection.findPayInvoiceActivity(id, paymentHash);
        const hold: PaymentHold = {
            connection,
            id,
            paymentHash,
            previous: previous ? { ...previous } : undefined
        };
        this.sendingHolds.add(hold);
        this.upsertPayInvoiceActivity(connection, {
            id,
            type: 'pay_invoice',
            satAmount: amountSats,
            feeLimitSats,
            status: 'pending',
            payment_source,
            createdAt: new Date(),
            ...(paymentHash ? { paymentHash } : {})
        });

        let rejection: Nip47ErrorResponse | undefined;
        try {
            // not flushScheduledSave, which does not report a failed write
            await this.saveConnections();
            // the wallet may have been switched, or the connection deleted
            // or updated, during the write
            rejection = this.payRequestRejection(isCurrent, connection);
            // If the list was emptied and built again from storage during
            // the write, the stored connection may lack the hold, and its
            // next save would remove it. Let the client try again.
            if (
                !rejection &&
                !this.storedConnection(connection).findPayInvoiceActivity(
                    id,
                    paymentHash
                )
            ) {
                rejection = NostrConnectUtils.createNip47Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.connectionUpdating'
                    ),
                    Nip47ErrorCode.RATE_LIMITED
                );
            }
        } catch (error) {
            console.error('NWC: pay_invoice hold was not saved:', error);
            rejection = NostrConnectUtils.createNip47Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToSaveConnections'
                ),
                Nip47ErrorCode.INTERNAL_ERROR
            );
        }
        if (!rejection) return { hold };

        this.sendingHolds.delete(hold);
        await this.releaseUnsentHold(hold);
        return { rejection };
    }

    private isSendingPayment(
        connection: NWCConnection,
        activity: ConnectionActivity
    ): boolean {
        return [...this.sendingHolds].some(
            (hold) =>
                hold.connection.id === connection.id &&
                (hold.id === activity.id ||
                    (!!hold.paymentHash &&
                        hold.paymentHash === activity.paymentHash))
        );
    }

    /** Takes back a hold whose payment was not sent, or failed. */
    @action
    private removeHold(hold: PaymentHold): void {
        // The connections may have been reloaded since the hold was made
        const connection = this.storedConnection(hold.connection);
        const index = connection.findPayInvoiceActivityIndex(
            hold.id,
            hold.paymentHash
        );
        // a reconcile may have settled or failed the row since the send
        if (index === -1 || connection.activity[index].status !== 'pending') {
            return;
        }
        if (hold.previous) {
            connection.activity[index] = hold.previous;
        } else {
            connection.activity.splice(index, 1);
        }
        this.findAndUpdateConnection(connection);
    }

    private async releaseUnsentHold(hold: PaymentHold): Promise<void> {
        this.removeHold(hold);
        // the hold is in storage, so write its removal now as well
        await this.flushScheduledSave();
    }

    private async recordPendingPayment({
        rawInvoice,
        connection: requestConnection,
        amountSats,
        feeLimitSats,
        payment_source,
        payment,
        paymentHash: passedPaymentHash
    }: {
        rawInvoice: string;
        connection: NWCConnection;
        amountSats: number;
        feeLimitSats?: number;
        payment_source: ConnectionPaymentSourceType;
        payment?: Payment | CashuPayment | null;
        paymentHash?: string;
    }): Promise<void> {
        const { paymentRequest, paymentHash: decodedPaymentHash } =
            await NostrConnectUtils.decodeInvoiceTags(rawInvoice);
        const connection = this.storedConnection(requestConnection);
        const id = paymentRequest || rawInvoice;
        const paymentHash =
            passedPaymentHash ||
            decodedPaymentHash ||
            payment?.paymentHash ||
            undefined;

        runInAction(() => {
            this.upsertPayInvoiceActivity(connection, {
                id,
                type: 'pay_invoice',
                satAmount: amountSats,
                ...(feeLimitSats !== undefined ? { feeLimitSats } : {}),
                status: 'pending',
                payment_source,
                createdAt: new Date(),
                ...(paymentHash ? { paymentHash } : {}),
                ...(payment
                    ? {
                          payment: this.toConnectionActivityPayment(
                              payment_source,
                              payment
                          )
                      }
                    : {})
                // isBudgetDebited intentionally unset — held via pendingSpendSats
            });
        });
        // the hold counts against the budget, so write it now like a debit
        await this.flushScheduledSave();
    }

    private async recordFailedPayment({
        rawInvoice,
        connection: requestConnection,
        amountSats,
        payment_source,
        errorMessage = localeString('error.paymentFailed'),
        paymentHash: passedPaymentHash
    }: {
        rawInvoice: string;
        connection: NWCConnection;
        amountSats: number;
        payment_source: ConnectionPaymentSourceType;
        errorMessage?: string;
        paymentHash?: string;
    }): Promise<void> {
        if (NostrConnectUtils.isIgnorableError(errorMessage || '')) return;

        const { paymentRequest, paymentHash: decodedPaymentHash } =
            await NostrConnectUtils.decodeInvoiceTags(rawInvoice);
        const connection = this.storedConnection(requestConnection);
        const id = paymentRequest || rawInvoice;
        const paymentHash =
            passedPaymentHash || decodedPaymentHash || undefined;

        let applied = false;
        runInAction(() => {
            applied = this.upsertPayInvoiceActivity(connection, {
                id,
                type: 'pay_invoice',
                satAmount: amountSats,
                status: 'failed',
                payment_source,
                error: NostrConnectUtils.isPaymentTimedOutMessage(errorMessage)
                    ? 'views.SendingLightning.paymentTimedOut'
                    : errorMessage,
                createdAt: new Date(),
                ...(paymentHash ? { paymentHash } : {})
            });
        });

        if (applied) {
            NostrConnectUtils.notifyOutgoingNwcPaymentFailed(
                amountSats,
                connection.name,
                connection.id,
                id
            );
        }
    }
    /**
     * Insert or merge a pay_invoice activity by id (or paymentHash fallback).
     * Never demotes status === 'success'. Returns whether the write was applied.
     */
    @action
    private upsertPayInvoiceActivity(
        connection: NWCConnection,
        record: ConnectionActivity
    ): boolean {
        const index = connection.findPayInvoiceActivityIndex(
            record.id,
            record.paymentHash
        );
        const existing = index !== -1 ? connection.activity[index] : undefined;

        if (
            existing &&
            ((existing.status === 'success' && record.status !== 'success') ||
                (existing.status === 'pending' && record.status === 'failed'))
        ) {
            return false;
        }

        // A write over a row whose last attempt failed for good is a new
        // attempt. isPayInvoiceHoldAbandoned ages a hold from createdAt, so
        // the new hold must not keep the date of the first attempt.
        const isRetry =
            existing?.status === 'failed' &&
            !connection.isUnresolvedPayInvoiceActivity(existing);
        const keptCreatedAt = isRetry ? undefined : existing?.createdAt;

        if (index !== -1) {
            connection.activity[index] = {
                ...existing,
                ...record,
                // Keep original createdAt unless this is a brand-new attempt
                createdAt: keptCreatedAt ?? record.createdAt ?? new Date(),
                // Don't clear isBudgetDebited if already true
                isBudgetDebited:
                    existing?.isBudgetDebited || record.isBudgetDebited,
                // A new attempt is held again, even if the user released the
                // hold of the attempt before it
                isHoldReleased: isRetry ? undefined : existing?.isHoldReleased,
                error: record.status === 'failed' ? record.error : undefined
            };
        } else {
            connection.activity.push({
                ...record,
                createdAt: record.createdAt ?? new Date()
            });
        }

        this.pruneConnectionActivity(connection);
        this.findAndUpdateConnection(connection);
        return true;
    }
    private toConnectionActivityPayment(
        source: ConnectionPaymentSourceType,
        decoded: Payment | CashuPayment | null | undefined
    ): Payment | CashuPayment | undefined {
        if (decoded == null) return undefined;
        if (source === 'cashu') {
            return decoded instanceof CashuPayment
                ? decoded
                : new CashuPayment(decoded);
        }
        return decoded instanceof Payment ? decoded : new Payment(decoded);
    }

    // STORAGE OPERATIONS

    private generateWalletServiceKeys(): WalletServiceKeys {
        const walletServiceSecretKey = generateSecretKey();
        const walletServicePubkey = getPublicKey(walletServiceSecretKey);
        return {
            privateKey: bytesToHex(walletServiceSecretKey),
            publicKey: walletServicePubkey
        };
    }

    private async loadWalletServiceKeys(): Promise<void> {
        let keys: WalletServiceKeys;
        try {
            const storedKeys = await Storage.getItem(NWC_SERVICE_KEYS);
            if (!storedKeys) {
                keys = this.generateWalletServiceKeys();
                await this.saveWalletServiceKeys(keys);
            } else {
                const parsed = JSON.parse(storedKeys) as WalletServiceKeys;
                if (!parsed.privateKey || !parsed.publicKey) {
                    console.warn(
                        'NWC: Invalid wallet service keys found, regenerating'
                    );
                    keys = this.generateWalletServiceKeys();
                    await this.saveWalletServiceKeys(keys);
                } else {
                    keys = parsed;
                }
            }
        } catch (error) {
            console.error('Failed to load wallet service keys:', error);
            keys = this.generateWalletServiceKeys();
            await this.saveWalletServiceKeys(keys);
        }
        runInAction(() => {
            this.walletServiceKeys = keys;
        });
    }

    private async saveWalletServiceKeys(
        keys: WalletServiceKeys
    ): Promise<void> {
        try {
            await Storage.setItem(NWC_SERVICE_KEYS, JSON.stringify(keys));
        } catch (error) {
            console.error('Failed to save wallet service keys:', error);
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToStoreServiceKeys'
                )
            );
        }
    }

    private async storeClientKeys(
        pubkey: string,
        privateKey: string
    ): Promise<void> {
        try {
            const storedKeys = await Storage.getItem(NWC_CLIENT_KEYS);
            const keys: ClientKeys = storedKeys ? JSON.parse(storedKeys) : {};
            keys[pubkey] = privateKey;
            await Storage.setItem(NWC_CLIENT_KEYS, JSON.stringify(keys));
        } catch (error) {
            console.error('Failed to store private key:', error);
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToStorePrivateKey'
                )
            );
        }
    }
    private async getClientPrivateKey(pubkey: string): Promise<string | null> {
        try {
            const storedKeys = await Storage.getItem(NWC_CLIENT_KEYS);
            if (!storedKeys) return null;
            const keys: ClientKeys = JSON.parse(storedKeys);
            return keys[pubkey] || null;
        } catch (error) {
            console.error('Failed to read client keys:', error);
            return null;
        }
    }
    private async deleteClientKeys(pubkey: string): Promise<void> {
        try {
            const storedKeys = await Storage.getItem(NWC_CLIENT_KEYS);
            if (storedKeys) {
                const keys: ClientKeys = JSON.parse(storedKeys);
                delete keys[pubkey];
                await Storage.setItem(NWC_CLIENT_KEYS, JSON.stringify(keys));
            }
        } catch (error) {
            console.error('Failed to delete client keys:', error);
        }
    }

    private async loadCashuSetting(): Promise<void> {
        try {
            if (!this.isCashuAvailable) {
                runInAction(() => {
                    this.cashuEnabled = false;
                });
                return;
            }
            const stored = await Storage.getItem(NWC_CASHU_ENABLED);
            runInAction(() => {
                this.cashuEnabled = stored === 'true';
            });
        } catch (error) {
            console.error('Failed to load Cashu setting:', error);
            runInAction(() => {
                this.cashuEnabled = false;
            });
        }
    }
    @action
    public async setCashuEnabled(enabled: boolean): Promise<void> {
        try {
            await Storage.setItem(NWC_CASHU_ENABLED, enabled.toString());
            runInAction(() => {
                this.cashuEnabled = enabled;
            });
        } catch (error) {
            console.error('Failed to save Cashu setting:', error);
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToSaveNwcSetting'
                )
            );
        }
    }
    public async loadLud16Enabled(): Promise<void> {
        try {
            const stored = await Storage.getItem(NWC_LUD16_ENABLED);
            runInAction(() => {
                this.lud16Enabled = stored !== 'false';
            });
        } catch (error) {
            runInAction(() => {
                this.lud16Enabled = true;
            });
        }
    }
    @action
    public async setLud16Enabled(enabled: boolean): Promise<void> {
        try {
            await Storage.setItem(NWC_LUD16_ENABLED, enabled.toString());
            runInAction(() => {
                this.lud16Enabled = enabled;
            });
        } catch (error) {
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToSaveNwcSetting'
                )
            );
        }
    }
    private async loadPersistentServiceSetting(): Promise<void> {
        try {
            const stored = await AsyncStorage.getItem(
                NWC_PERSISTENT_SERVICE_ENABLED
            );
            runInAction(() => {
                this.persistentNWCServiceEnabled = stored === 'true';
            });
        } catch (error) {
            console.error(
                'Failed to load persistent NWC service setting:',
                error
            );
            runInAction(() => {
                this.persistentNWCServiceEnabled = false;
            });
        }
    }
    @action
    public async setPersistentNWCServiceEnabled(
        enabled: boolean
    ): Promise<void> {
        try {
            await AsyncStorage.setItem(
                NWC_PERSISTENT_SERVICE_ENABLED,
                enabled.toString()
            );

            runInAction(() => {
                this.persistentNWCServiceEnabled = enabled;
            });

            if (!enabled) {
                if (Platform.OS === 'android') {
                    try {
                        const { NostrConnectModule } = NativeModules;
                        await NostrConnectModule.stopNostrConnectService();
                    } catch (serviceError) {
                        console.warn(
                            'NWC: Failed to stop background service:',
                            serviceError
                        );
                    }
                } else if (Platform.OS === 'ios') {
                    this.teardownIOSAppStateMonitor();
                    await this.stopIOSAudioKeepAlive();
                }
            }
        } catch (error) {
            console.error(
                'Failed to save persistent NWC service setting:',
                error
            );
            throw new Error(
                localeString(
                    'stores.NostrWalletConnectStore.error.failedToSaveNwcSetting'
                )
            );
        }
    }

    @computed
    get isCashuConfigured(): boolean {
        return this.cashuEnabled && this.cashuStore.isProperlyConfigured();
    }

    // Whether the backend and wallet settings allow the Cashu funding
    // switch to be offered at all, regardless of whether it's on.
    @computed
    get isCashuAvailable(): boolean {
        return (
            BackendUtils.supportsCashuWallet() &&
            !!this.settingsStore.settings.ecash?.enableCashu
        );
    }

    // Whether it's worth prompting the user to turn the Cashu switch on
    // (available, but not already on) — e.g. to point an empty-budget
    // dead end at the setting that would resolve it.
    @computed
    get canOfferCashuSwitch(): boolean {
        return this.isCashuAvailable && !this.cashuEnabled;
    }

    public async loadMaxBudget(): Promise<void> {
        // A concurrent caller joins the in-flight promise and sets
        // maxBudgetRefreshNeeded so we re-fetch once it settles. That
        // second fetch is intentional: the first load may have started
        // before a payment settled, and joiners need a fresh post-spend
        // balance rather than the stale in-flight result.
        if (this.maxBudgetLoadInFlight) {
            this.maxBudgetRefreshNeeded = true;
            return this.maxBudgetLoadInFlight;
        }
        const load = (async () => {
            try {
                if (this.isCashuConfigured) {
                    runInAction(() => {
                        this.maxBudgetSource = 'cashu';
                        this.maxBudgetLimit =
                            this.cashuStore.spendableBalanceSats || 0;
                    });
                } else {
                    const balance = await this.balanceStore.getLightningBalance(
                        true
                    );
                    runInAction(() => {
                        this.maxBudgetSource = 'lightning';
                        this.maxBudgetLimit =
                            Number(balance?.lightningBalance) || 0;
                    });
                }
            } catch (error) {
                runInAction(() => {
                    this.maxBudgetSource = 'lightning';
                    this.maxBudgetLimit = 0;
                });
                console.error('Failed to get max budget:', error);
            }
        })();

        this.maxBudgetLoadInFlight = load;
        try {
            await load;
        } finally {
            if (this.maxBudgetLoadInFlight === load) {
                this.maxBudgetLoadInFlight = null;
            }
            if (this.maxBudgetRefreshNeeded) {
                this.maxBudgetRefreshNeeded = false;
                await this.loadMaxBudget();
            }
        }
    }
    private cancelScheduledMaxBudgetRefresh(): void {
        if (this.scheduledMaxBudgetRefresh !== null) {
            clearTimeout(this.scheduledMaxBudgetRefresh);
            this.scheduledMaxBudgetRefresh = null;
        }
    }
    private scheduleMaxBudgetRefresh(): void {
        if (this.scheduledMaxBudgetRefresh) return;
        this.scheduledMaxBudgetRefresh = setTimeout(() => {
            this.scheduledMaxBudgetRefresh = null;
            this.loadMaxBudget().catch((err) =>
                console.error('NWC: scheduled loadMaxBudget failed:', err)
            );
        }, 500);
    }
    @computed
    public get activeConnections(): NWCConnection[] {
        return this.connections.filter(
            (c) => c.isActive && this.connectionBelongsToCurrentWallet(c)
        );
    }

    @computed
    public get expiredConnections(): NWCConnection[] {
        return this.connections.filter(
            (c) => c.isExpired && this.connectionBelongsToCurrentWallet(c)
        );
    }

    // PLATFORM SPECIFIC SETUP

    // Android
    private async initializeAndroidPersistentService(): Promise<void> {
        if (Platform.OS === 'android') {
            try {
                const { NostrConnectModule } = NativeModules;

                if (!NostrConnectModule) {
                    throw new Error(
                        'NostrConnectModule not found in NativeModules'
                    );
                }

                // initialize() starts the service, and with it the Stop
                // Service action, so listen before it resolves
                this.setupAndroidServiceStoppedListener();
                await NostrConnectModule.initialize();
                this.updateAndroidTranslationCache();
            } catch (serviceError) {
                console.warn(
                    'NWC: Failed to initialize Android service:',
                    serviceError
                );
            }
        }
    }
    private updateAndroidTranslationCache(): void {
        if (Platform.OS === 'android') {
            try {
                const { NostrConnectModule } = NativeModules;
                const translations = {
                    'androidNotification.nwcRunningBackground': localeString(
                        'androidNotification.nwcRunningBackground'
                    ),
                    'androidNotification.nwcShutdown': localeString(
                        'androidNotification.nwcShutdown'
                    )
                };
                NostrConnectModule.updateTranslationCache('en', translations);
            } catch (error) {
                console.warn(
                    'Failed to update Android translation cache:',
                    error
                );
            }
        }
    }
    // Android: Set up listener for background reconnection events from native service
    private setupAndroidReconnectionListener() {
        if (this.androidReconnectionListener) {
            this.androidReconnectionListener.remove();
        }
        this.androidReconnectionListener = DeviceEventEmitter.addListener(
            'NostrConnectReconnectionCheck',
            async () => {
                await this.handleAndroidReconnectionCheck();
            }
        );
    }
    // Android: "Stop Service" on the NWC notification. The native service
    // only keeps the process alive; the relay subscriptions that answer
    // paired apps live here. Kept across reset(), like the binding itself.
    private setupAndroidServiceStoppedListener() {
        if (this.androidServiceStoppedListener) {
            this.androidServiceStoppedListener.remove();
        }
        this.androidServiceStoppedListener = DeviceEventEmitter.addListener(
            'NostrConnectServiceStopped',
            async (payload?: { fromNotification?: boolean }) => {
                await this.handleAndroidServiceStopped(
                    payload?.fromNotification === true
                );
            }
        );
    }
    private async handleAndroidServiceStopped(
        fromNotification: boolean
    ): Promise<void> {
        // Turning Persistent Mode off also stops the native service, but
        // NWC then keeps running while ZEUS is open
        try {
            if (fromNotification) {
                console.log('Android: Background service stopped by the user');
                await this.reset(true);
            }
        } catch (error) {
            console.warn(
                'Android: Failed to reset NWC after Stop Service:',
                error instanceof Error ? error.message : String(error)
            );
        } finally {
            // Android only destroys a stopped service once nothing is bound
            // to it, and initialize() only starts it again after an unbind
            try {
                const { NostrConnectModule } = NativeModules;
                await NostrConnectModule.unbindNostrConnectService();
            } catch (error) {
                console.warn(
                    'Android: Failed to unbind background service:',
                    error
                );
            }
        }
    }
    private async setupAndroidLogListener() {
        if (this.androidLogListener) {
            this.androidLogListener.remove();
        }
        this.androidLogListener = DeviceEventEmitter.addListener(
            'NostrConnectLog',
            (event: { level: string; message: string }) => {
                const { level, message } = event;
                switch (level) {
                    case 'error':
                        console.error(`[NWC Native] ${message}`);
                        break;
                    case 'warn':
                        console.warn(`[NWC Native] ${message}`);
                        break;
                    case 'info':
                    default:
                        console.log(`[NWC Native] ${message}`);
                        break;
                }
            }
        );
    }
    private setupAppStateMonitoring() {
        if (this.appStateListener) {
            this.appStateListener.remove();
        }

        this.appStateListener = AppState.addEventListener(
            'change',
            async (nextAppState: string) => {
                // Independent of the persistent service: payments settle while
                // the app is away on every platform, so catch up on return
                if (nextAppState === 'active') {
                    void this.reconcileAllPendingPayInvoiceActivities();
                }

                // without the persistent service the process may be killed
                // before a scheduled save fires, so write it now
                if (nextAppState === 'background') {
                    void this.flushScheduledSave();
                }

                if (!this.persistentNWCServiceEnabled) {
                    return;
                }

                try {
                    const { NostrConnectModule } = NativeModules;
                    if (nextAppState === 'background') {
                        await NostrConnectModule.startBackgroundMonitoring();
                    } else if (nextAppState === 'active') {
                        await NostrConnectModule.stopBackgroundMonitoring();
                    }
                } catch (error) {
                    console.warn('Android: App state monitoring error:', error);
                }
            }
        );
    }
    private async handleAndroidReconnectionCheck(): Promise<void> {
        if (!this.persistentNWCServiceEnabled) {
            console.log(
                'Android: Background service not enabled, skipping reconnection check'
            );
            return;
        }
        try {
            const { NostrConnectModule } = NativeModules;
            const isServiceRunning =
                await NostrConnectModule.isNostrConnectServiceRunning();

            if (!isServiceRunning) {
                console.warn(
                    'Android: Background service stopped, attempting restart'
                );
                await this.initializeAndroidPersistentService();
                return;
            }

            const now = Date.now();
            const timeSinceLastAttempt = now - this.lastConnectionAttempt;

            if (
                timeSinceLastAttempt > 30000 &&
                this.activeConnections.length > 0
            ) {
                const relayUrlsUsed = new Set(
                    this.activeConnections.map((c) => c.relayUrl)
                );
                const reconnectResults = await Promise.allSettled(
                    Array.from(this.nwcWalletServices.entries())
                        .filter(([relayUrl]) => relayUrlsUsed.has(relayUrl))
                        .map(async ([relayUrl, nwcWalletService]) => {
                            if (!nwcWalletService.connected) {
                                if (this.walletServiceKeys) {
                                    try {
                                        await this.publishWalletServiceInfoWithRetry(
                                            nwcWalletService,
                                            relayUrl
                                        );
                                        // Verify connection after reconnection attempt
                                        if (nwcWalletService.connected) {
                                            return {
                                                relayUrl,
                                                reconnected: true
                                            };
                                        }
                                    } catch (error) {
                                        console.warn(
                                            `Android: Failed to reconnect relay ${relayUrl}:`,
                                            error
                                        );
                                    }
                                }
                                return { relayUrl, reconnected: false };
                            }
                            return { relayUrl, reconnected: false };
                        })
                );

                const reconnectedRelays = reconnectResults
                    .filter(
                        (r) =>
                            r.status === 'fulfilled' &&
                            r.value.reconnected === true
                    )
                    .map((r) =>
                        r.status === 'fulfilled' ? r.value.relayUrl : ''
                    )
                    .filter((url) => url !== '');

                if (reconnectedRelays.length > 0) {
                    console.log(
                        `Android: Successfully reconnected ${reconnectedRelays.length} relays:`,
                        reconnectedRelays
                    );

                    const connectionsToResubscribe =
                        this.activeConnections.filter((c) =>
                            reconnectedRelays.includes(c.relayUrl)
                        );

                    if (connectionsToResubscribe.length > 0) {
                        console.log(
                            `Android: Re-subscribing ${connectionsToResubscribe.length} connections for reconnected relays`
                        );
                        const resubscribePromises =
                            connectionsToResubscribe.map(async (connection) => {
                                try {
                                    await this.subscribeToConnection(
                                        connection
                                    );
                                } catch (error) {
                                    console.warn(
                                        `Android: Failed to re-subscribe connection ${connection.name}:`,
                                        error
                                    );
                                }
                            });
                        await Promise.allSettled(resubscribePromises);
                    }
                }
                const subscriptionCount = this.activeSubscriptions.size;
                const expectedSubscriptions = this.activeConnections.length;

                if (subscriptionCount < expectedSubscriptions) {
                    console.log(
                        `Android: Reconnecting ${
                            expectedSubscriptions - subscriptionCount
                        } lost connections`
                    );
                    await this.subscribeToAllConnections();
                }
                this.lastConnectionAttempt = now;
            }
        } catch (error) {
            console.warn('Android: Reconnection check error:', error);
        }
    }
    private setupIOSAppStateMonitoring(): void {
        if (Platform.OS !== 'ios') return;
        // Remove any stale listener before registering a new one
        this.teardownIOSAppStateMonitor();

        // Arm so the next foreground→background transition starts keep-alive.
        // Don't auto-start when this method runs while already backgrounded —
        // that happens when iOS cold-launches the app to service a Live
        // Activity intent (e.g. user tapped "End Session" in the Dynamic
        // Island). Starting here would restart audio and pop a fresh island
        // the user just dismissed.
        IOSAudioKeepAliveUtils.arm();

        let previousState: string = AppState.currentState;

        this.iosAudioAppStateListener = AppState.addEventListener(
            'change',
            async (nextState: string) => {
                if (!this.isServiceReady()) return;

                // Mirrors the Android monitor: catch up on payments that
                // settled while the app was away, regardless of keep-alive
                if (nextState === 'active') {
                    void this.reconcileAllPendingPayInvoiceActivities();
                }

                if (
                    nextState === 'background' &&
                    previousState !== 'background'
                ) {
                    void this.flushScheduledSave();
                    console.log(
                        '[NWCAudio] App entering background – starting keep-alive'
                    );
                    await this.startIOSAudioKeepAlive();
                } else if (
                    nextState === 'active' &&
                    this.iosAudioKeepAliveActive
                ) {
                    console.log(
                        '[NWCAudio] App returning to foreground – stopping keep-alive'
                    );
                    await this.stopIOSAudioKeepAlive();
                    if (this.isServiceReady()) {
                        await this.subscribeToAllConnections();
                    }
                }

                previousState = nextState;
            }
        );

        console.log('[NWCAudio] iOS AppState monitor registered');
    }

    private teardownIOSAppStateMonitor(): void {
        if (this.iosAudioAppStateListener) {
            this.iosAudioAppStateListener.remove();
            this.iosAudioAppStateListener = null;
        }
        IOSAudioKeepAliveUtils.disarm();
    }

    private ensureIOSNWCBackgroundMonitoring(): void {
        if (Platform.OS !== 'ios') return;
        if (this.activeConnections.length === 0) return;
        if (!this.isServiceReady()) return;
        this.setupIOSAppStateMonitoring();
    }
    @action
    public async startIOSAudioKeepAlive(): Promise<boolean> {
        if (Platform.OS !== 'ios') return false;
        if (!IOSAudioKeepAliveUtils.isAvailable()) {
            console.warn('[NWCAudio] Module not available');
            return false;
        }

        const status = await IOSAudioKeepAliveUtils.start();
        if (!status?.isActive) {
            console.warn('[NWCAudio] Failed to activate audio session');
            return false;
        }

        runInAction(() => {
            this.iosAudioKeepAliveActive = true;
            this.iosAudioKeepAliveUptime = 0;
            this.iosAudioKeepAliveDisconnects = 0;
        });

        // Local uptime counter (JS side, updated every second)
        if (this.iosAudioUptimeInterval) {
            clearInterval(this.iosAudioUptimeInterval);
        }
        this.iosAudioUptimeInterval = setInterval(() => {
            runInAction(() => {
                this.iosAudioKeepAliveUptime += 1;
            });
        }, 1000);

        // Audio session interrupted (e.g. incoming phone call)
        this.iosAudioInterruptedUnsub = IOSAudioKeepAliveUtils.onInterrupted(
            (payload) => {
                console.warn(
                    `[NWCAudio] Interrupted – reason: ${payload.reason}, ` +
                        `disconnects: ${payload.disconnectCount}`
                );
                runInAction(() => {
                    this.iosAudioKeepAliveDisconnects = payload.disconnectCount;
                });
            }
        );

        // Interruption ended – re-subscribe to relay
        this.iosAudioInterruptionEndedUnsub =
            IOSAudioKeepAliveUtils.onInterruptionEnded(async (payload) => {
                console.log(
                    `[NWCAudio] Interruption ended – shouldResume: ${payload.shouldResume}`
                );
                if (payload.shouldResume && this.isServiceReady()) {
                    console.log('[NWCAudio] Re-subscribing to all connections');
                    await this.subscribeToAllConnections();
                }
            });

        // Audio route changed (headphones pulled, CarPlay, etc.)
        this.iosAudioRouteChangedUnsub = IOSAudioKeepAliveUtils.onRouteChanged(
            (payload) => {
                console.log(
                    `[NWCAudio] Route changed: ${payload.reason} → ${payload.currentOutput}`
                );
            }
        );

        // Periodic heartbeat from native layer
        this.iosAudioStatusUpdateUnsub = IOSAudioKeepAliveUtils.onStatusUpdate(
            (payload) => {
                console.log(
                    `[NWCAudio] Status – uptime: ${payload.uptimeSeconds.toFixed(
                        0
                    )}s, ` +
                        `bg: ${payload.backgroundDuration.toFixed(0)}s, ` +
                        `disconnects: ${payload.disconnectCount}, ` +
                        `output: ${payload.currentOutput}, ` +
                        `iOS: ${payload.iosVersion}`
                );
                runInAction(() => {
                    this.iosAudioKeepAliveDisconnects = payload.disconnectCount;
                });
            }
        );

        // Native layer suspects the app is being suspended, or the user
        // tapped End Session in the Live Activity
        this.iosAudioSuspendedUnsub = IOSAudioKeepAliveUtils.onSuspended(
            async (payload) => {
                if (payload.reason === 'widget_stop') {
                    await this.handleIOSWidgetStop();
                    return;
                }
                console.warn(
                    `[NWCAudio] Suspected suspension – reason: ${payload.reason}, ` +
                        `uptime: ${payload.uptimeSeconds.toFixed(0)}s`
                );
            }
        );

        console.log(
            '[NWCAudio] Keep-alive active – NWC relay will persist in background'
        );
        return true;
    }

    // iOS: "End Session" in the NWC Live Activity. The native module has
    // already stopped the audio that keeps ZEUS running in the background,
    // but the relay subscriptions that answer paired apps live here. Stop
    // them as Stop Service does on Android: connections, permissions and
    // budgets are kept, and the service starts again the next time ZEUS
    // is opened (Wallet calls initializeService on 'active').
    private async handleIOSWidgetStop(): Promise<void> {
        console.log('[NWCAudio] End Session tapped, stopping NWC');
        try {
            await this.reset(true);
        } catch (error) {
            console.warn(
                '[NWCAudio] Failed to reset NWC after End Session:',
                error instanceof Error ? error.message : String(error)
            );
        }
    }

    /**
     * Tears down the audio keep-alive session and removes all associated
     * event listeners.
     */
    @action
    public async stopIOSAudioKeepAlive(): Promise<void> {
        if (Platform.OS !== 'ios') return;
        if (!this.iosAudioKeepAliveActive) return;

        if (this.iosAudioUptimeInterval) {
            clearInterval(this.iosAudioUptimeInterval);
            this.iosAudioUptimeInterval = null;
        }

        // Remove all event listeners
        this.iosAudioInterruptedUnsub?.();
        this.iosAudioInterruptedUnsub = null;

        this.iosAudioInterruptionEndedUnsub?.();
        this.iosAudioInterruptionEndedUnsub = null;

        this.iosAudioRouteChangedUnsub?.();
        this.iosAudioRouteChangedUnsub = null;

        this.iosAudioStatusUpdateUnsub?.();
        this.iosAudioStatusUpdateUnsub = null;

        this.iosAudioSuspendedUnsub?.();
        this.iosAudioSuspendedUnsub = null;

        if (IOSAudioKeepAliveUtils.isAvailable()) {
            const finalStatus = await IOSAudioKeepAliveUtils.stop();
            console.log(
                `[NWCAudio] Session ended – total uptime: ` +
                    `${finalStatus?.uptimeSeconds.toFixed(0) ?? '?'}s, ` +
                    `disconnects: ${finalStatus?.disconnectCount ?? '?'}`
            );
        }

        runInAction(() => {
            this.iosAudioKeepAliveActive = false;
        });
    }

    @action private setError(message: string) {
        this.error = true;
        this.errorMessage = message;
    }
}
