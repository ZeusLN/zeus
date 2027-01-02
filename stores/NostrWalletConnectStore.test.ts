jest.mock('../stores/Stores');

jest.mock('../utils/LocaleUtils');

jest.mock('react-native-blob-util', () => ({}));
jest.mock('react-native-randombytes', () => ({
    randomBytes: (n: number) => require('crypto').randomBytes(n)
}));
// CashuStore is loaded for the Cashu make_invoice tests; these keep its
// native and settings imports out of the test
jest.mock('./SettingsStore', () => ({
    DEFAULT_NOSTR_RELAYS: ['wss://relay.one']
}));
jest.mock('@nostr-dev-kit/ndk', () => ({
    __esModule: true,
    default: jest.fn()
}));
jest.mock('../cashu-cdk', () => ({
    __esModule: true,
    default: { isAvailable: jest.fn(() => true) }
}));
jest.mock('../utils/NostrUtils', () => ({}));
jest.mock('../utils/NostrMintBackup', () => ({}));
jest.mock('../utils/MigrationUtils', () => ({}));
jest.mock('../utils/ThemeUtils', () => ({}));
jest.mock('../NavigationService', () => ({}));
jest.mock('../ldknode/LdkNodeInjection', () => ({}));

jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        lookupInvoice: jest.fn(),
        supportsNodeInfo: jest.fn(),
        supportsCashuWallet: jest.fn(),
        supportsMessageSigning: jest.fn(),
        supportsCustomFeeLimit: jest.fn(),
        supportsPaymentLookup: jest.fn(),
        lookupPayment: jest.fn(),
        decodePaymentRequest: jest.fn(),
        createInvoice: jest.fn(),
        supportsFlowLSP: jest.fn(() => false),
        supportsOnchainReceiving: jest.fn(() => false),
        supportsDescriptionHashInvoices: jest.fn(() => false),
        supportsDescriptionHashOnlyInvoices: jest.fn(() => true)
    }
}));

jest.mock('../utils/IOSAudioKeepAliveUtils', () => ({
    __esModule: true,
    default: {
        isAvailable: () => false,
        arm: jest.fn(),
        start: jest.fn(),
        stop: jest.fn(),
        disarm: jest.fn(),
        onInterrupted: jest.fn(),
        onInterruptionEnded: jest.fn(),
        onRouteChanged: jest.fn(),
        onStatusUpdate: jest.fn(),
        onSuspended: jest.fn()
    }
}));

jest.mock('react-native-notifications', () => ({
    Notifications: {
        postLocalNotification: jest.fn()
    }
}));

jest.mock('@react-native-async-storage/async-storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(),
        setItem: jest.fn()
    }
}));

jest.mock('@getalby/sdk', () => ({
    NWCWalletService: jest.fn(),
    NWCWalletServiceKeyPair: jest.fn()
}));

jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(),
        setItem: jest.fn(),
        removeItem: jest.fn()
    }
}));

import { createHash } from 'crypto';
import { LNURLAUTH_CANONICAL_PHRASE } from '../utils/LnurlAuthUtils';
import {
    OLYMPUS_AUTH_TAG,
    ZEUS_PAY_AUTH_TAG
} from '../utils/AuthChallengeUtils';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { autorun, runInAction } from 'mobx';
import {
    AppState,
    DeviceEventEmitter,
    NativeModules,
    Platform
} from 'react-native';
import {
    finalizeEvent,
    generateSecretKey,
    getPublicKey,
    nip04,
    nip44
} from 'nostr-tools';
import { bytesToHex } from '@noble/hashes/utils.js';
import {
    NWCWalletService,
    NWCWalletServiceKeyPair,
    NWCWalletServiceRequestHandler
} from '@getalby/sdk';
import Storage from '../storage';
import IOSAudioKeepAliveUtils from '../utils/IOSAudioKeepAliveUtils';
import BackendUtils from '../utils/BackendUtils';
import NWCConnection, { BudgetRenewalType } from '../models/NWCConnection';
import Invoice from '../models/Invoice';
import CashuInvoice from '../models/CashuInvoice';
import Payment from '../models/Payment';
import CashuPayment from '../models/CashuPayment';
import Base64Utils from '../utils/Base64Utils';
import * as LocaleUtils from '../utils/LocaleUtils';
import NostrConnectUtils, { Nip47ErrorCode } from '../utils/NostrConnectUtils';
import {
    markHttpStatus,
    markJsonRpcCode,
    markNodeResponded,
    markRestErrorResponse,
    paymentLookupInconclusiveError
} from '../utils/PaymentLookupUtils';
import InvoicesStore from './InvoicesStore';
import CashuStore from './CashuStore';
import TransactionsStore from './TransactionsStore';
import MessageSignStore from './MessageSignStore';
import NostrWalletConnectStore, {
    NWC_CLIENT_KEYS,
    NWC_CONNECTIONS_KEY,
    NWC_PROCESSED_EVENTS_KEY,
    NWC_LUD16_ENABLED,
    NWC_PERSISTENT_SERVICE_ENABLED,
    NWC_SERVICE_KEYS,
    MAX_IN_FLIGHT_HANDLER_MS,
    RELAY_RELEASE_GRACE_MS
} from './NostrWalletConnectStore';

const hex64 = (c: string) => c.repeat(64);
const SERVICE_PRIV = hex64('1');
const SERVICE_PUB = hex64('2');
const NODE_PUBKEY = 'test-node-pubkey';
const OLD_RELAY = 'wss://relay.old.example';
const NEW_RELAY = 'wss://relay.new.example';
const THIRD_RELAY = 'wss://relay.third.example';
const WALLET_BALANCE_SATS = 1_000_000;
// Covers the service start delay and the pacing between subscriptions.
const SERVICE_START_MS = 10_000;
// MAX_RELAY_ATTEMPTS in the store: tries per relay subscribe
const MAX_RELAY_ATTEMPTS = 5;

const PAY_RESTRICTED = {
    result: undefined,
    error: {
        code: 'RESTRICTED',
        message: 'stores.NostrWalletConnectStore.error.payInvoiceNotPermitted'
    }
};

const UNAUTHORIZED = {
    result: undefined,
    error: {
        code: 'UNAUTHORIZED',
        message: 'stores.NostrWalletConnectStore.error.connectionNotFound'
    }
};
const RATE_LIMITED = {
    result: undefined,
    error: {
        code: 'RATE_LIMITED',
        message: 'stores.NostrWalletConnectStore.error.connectionUpdating'
    }
};

// Drains a generous number of microtask turns so an in-progress async call
// has a chance to run every step up to its next real (mocked) await point,
// without pinning the test to the exact number of internal awaits.
async function flushMicrotasks(turns = 20) {
    for (let i = 0; i < turns; i++) {
        await Promise.resolve();
    }
}

// Advances fake timers until `work` settles, for code paths that sleep
// (publish retries, the 500 ms wait after publishing to a new relay).
async function settle<T>(work: Promise<T>, maxMs = 30_000): Promise<T> {
    let done = false;
    work.then(
        () => (done = true),
        () => (done = true)
    );
    for (let elapsed = 0; !done && elapsed < maxMs; elapsed += 100) {
        await jest.advanceTimersByTimeAsync(100);
    }
    return work;
}

function silence(method: 'error' | 'warn') {
    jest.spyOn(console, method).mockImplementation(() => {});
}

// A point where a collaborator call waits until the test releases it.
// `entered` resolves once the store has reached it.
interface Hold<T = void> {
    entered: Promise<void>;
    release: (value: T) => void;
    fail: (error: Error) => void;
    wait: () => Promise<T>;
}

function createHold<T = void>(): Hold<T> {
    let markEntered: () => void = () => undefined;
    const entered = new Promise<void>((resolve) => (markEntered = resolve));
    let release: (value: T) => void = () => undefined;
    let fail: (error: Error) => void = () => undefined;
    const released = new Promise<T>((resolve, reject) => {
        release = resolve;
        fail = reject;
    });
    return {
        entered,
        release,
        fail,
        wait: () => {
            markEntered();
            return released;
        }
    };
}

// Holds the next call to `fn` until the test releases it with a value.
function holdNextCall<T>(fn: jest.Mock): Hold<T> {
    const hold = createHold<T>();
    fn.mockImplementationOnce(() => hold.wait());
    return hold;
}

// In-memory keychain behind the Storage mock. getItem returns false for a
// missing key, as storage/index.ts does.
const storedItems = new Map<string, string>();
const writeHolds = new Map<string, Hold[]>();
const writeFailures = new Map<string, { once: boolean }>();

function installStorage() {
    storedItems.clear();
    writeHolds.clear();
    writeFailures.clear();
    (Storage.getItem as jest.Mock).mockImplementation(async (key: string) =>
        storedItems.has(key) ? storedItems.get(key) : false
    );
    (Storage.setItem as jest.Mock).mockImplementation(
        async (key: string, value: string) => {
            const hold = writeHolds.get(key)?.shift();
            if (hold) await hold.wait();
            const failure = writeFailures.get(key);
            if (failure) {
                if (failure.once) writeFailures.delete(key);
                throw new Error('storage write failed');
            }
            storedItems.set(key, value);
        }
    );
    (Storage.removeItem as jest.Mock).mockImplementation(
        async (key: string) => {
            storedItems.delete(key);
        }
    );
}

function holdNextWrite(key: string): Hold {
    const hold = createHold();
    writeHolds.set(key, [...(writeHolds.get(key) ?? []), hold]);
    return hold;
}

function failWrites(key: string, { once = false } = {}) {
    writeFailures.set(key, { once });
}

function storedClientKeys(): Record<string, string> {
    return JSON.parse(storedItems.get(NWC_CLIENT_KEYS) ?? '{}');
}

// The request marks are saved in the same value as the processed event ids
function seedMarks(marks: Record<string, number>) {
    storedItems.set(NWC_PROCESSED_EVENTS_KEY, JSON.stringify({ marks }));
}

function storedMarks(): Record<string, number> {
    return JSON.parse(storedItems.get(NWC_PROCESSED_EVENTS_KEY) ?? '{}').marks;
}

function persistedConnections(): any[] {
    return JSON.parse(storedItems.get(NWC_CONNECTIONS_KEY) ?? '[]');
}

function connectionWrites(): number {
    return (Storage.setItem as jest.Mock).mock.calls.filter(
        ([key]) => key === NWC_CONNECTIONS_KEY
    ).length;
}

// Stand-in for the SDK's per-relay NWCWalletService. It records the
// handlers the store subscribes per client pubkey, so tests can send
// requests the way a paired NIP-47 client would. `live` keeps every
// subscription per client pubkey that has not been unsubscribed: the SDK
// keeps each one open, so more than one means every request on that
// pubkey is handled more than once.
interface FakeRelay {
    relayUrl: string;
    connected: boolean;
    handlers: Map<string, NWCWalletServiceRequestHandler>;
    live: Map<string, NWCWalletServiceRequestHandler[]>;
    // the filter each connection subscribed with
    filters: Map<string, unknown>;
    subscribeHolds: Hold[];
    failSubscribe: boolean;
    failPublish: boolean;
    close: jest.Mock;
    publishWalletServiceInfoEvent: jest.Mock;
    publishNotification: jest.Mock;
    subscribe: jest.Mock;
    holdNextSubscribe: () => Hold;
}

const relays = new Map<string, FakeRelay>();

function createFakeRelay(relayUrl: string): FakeRelay {
    const relay: FakeRelay = {
        relayUrl,
        connected: true,
        handlers: new Map(),
        live: new Map(),
        filters: new Map(),
        subscribeHolds: [],
        failSubscribe: false,
        failPublish: false,
        close: jest.fn(() => {
            relay.connected = false;
        }),
        publishWalletServiceInfoEvent: jest.fn(async () => {
            if (relay.failPublish) throw new Error('publish failed');
        }),
        publishNotification: jest.fn(async () => {}),
        subscribe: jest.fn(
            async (
                keypair: { clientPubkey: string },
                handler: NWCWalletServiceRequestHandler,
                filter?: unknown
            ) => {
                relay.filters.set(keypair.clientPubkey, filter);
                const hold = relay.subscribeHolds.shift();
                if (hold) await hold.wait();
                if (relay.failSubscribe) throw new Error('subscribe failed');
                const pubkey = keypair.clientPubkey;
                relay.handlers.set(pubkey, handler);
                relay.live.set(pubkey, [
                    ...(relay.live.get(pubkey) ?? []),
                    handler
                ]);
                return () => {
                    const live = (relay.live.get(pubkey) ?? []).filter(
                        (h) => h !== handler
                    );
                    relay.live.set(pubkey, live);
                    if (relay.handlers.get(pubkey) === handler) {
                        if (live.length) {
                            relay.handlers.set(pubkey, live[live.length - 1]);
                        } else {
                            relay.handlers.delete(pubkey);
                        }
                    }
                };
            }
        ),
        holdNextSubscribe: () => {
            const hold = createHold();
            relay.subscribeHolds.push(hold);
            return hold;
        }
    };
    return relay;
}

// Returns the fake for `relayUrl`, creating it if the store has not yet,
// so a test can configure a relay before the store connects to it.
function relayFor(relayUrl: string): FakeRelay {
    const existing = relays.get(relayUrl);
    if (existing?.connected) return existing;
    const relay = createFakeRelay(relayUrl);
    relays.set(relayUrl, relay);
    return relay;
}

function isSubscribed(connection: NWCConnection): boolean {
    return !!relays.get(connection.relayUrl)?.handlers.has(connection.pubkey);
}

function liveSubscriptions(connection: NWCConnection): number {
    return (
        relays.get(connection.relayUrl)?.live.get(connection.pubkey)?.length ??
        0
    );
}

// The handler the store registered for this connection, captured now. A
// request sent through it after the store unsubscribes models an event
// the SDK had already received.
function clientFor(
    connection: NWCConnection
): Required<NWCWalletServiceRequestHandler> {
    const handler = relays
        .get(connection.relayUrl)
        ?.handlers.get(connection.pubkey);
    if (!handler) {
        throw new Error(
            `${connection.name} has no live subscription on ${connection.relayUrl}`
        );
    }
    return handler as Required<NWCWalletServiceRequestHandler>;
}

function installCollaboratorDefaults() {
    relays.clear();
    installStorage();
    (AsyncStorage.getItem as jest.Mock).mockResolvedValue(null);
    (AsyncStorage.setItem as jest.Mock).mockResolvedValue(undefined);
    (BackendUtils.supportsNodeInfo as jest.Mock).mockReturnValue(false);
    (BackendUtils.supportsCashuWallet as jest.Mock).mockReturnValue(false);
    (BackendUtils.supportsMessageSigning as jest.Mock).mockReturnValue(true);
    (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(true);
    (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(false);
    (NWCWalletService as unknown as jest.Mock).mockImplementation(
        ({ relayUrls }: { relayUrls: string[] }) => relayFor(relayUrls[0])
    );
    (NWCWalletServiceKeyPair as unknown as jest.Mock).mockImplementation(
        (walletSecret: string, clientPubkey: string) => ({
            walletSecret,
            clientPubkey
        })
    );
}

// SettingsStore's connection guard fails once connectionSeq moves on, as
// it does on a wallet switch or reconnect, and once the selected index
// changes unless ignoreSelectedNode is passed.
function withConnectionGuard(settingsStore: any) {
    settingsStore.connectionSeq ??= 0;
    settingsStore.getConnectionGuard ??= ({
        ignoreSelectedNode = false
    } = {}) => {
        const seq = settingsStore.connectionSeq;
        const { selectedNode } = settingsStore.settings;
        return () =>
            settingsStore.connectionSeq === seq &&
            (ignoreSelectedNode ||
                settingsStore.settings.selectedNode === selectedNode);
    };
    return settingsStore;
}

function createCollaborators(overrides: Record<string, any> = {}) {
    return {
        settingsStore: {
            connecting: false,
            implementation: 'lnd',
            settings: {
                locale: 'en',
                ecash: { enableCashu: false },
                lightningAddress: { enabled: false }
            }
        } as any,
        balanceStore: {
            getLightningBalance: jest
                .fn()
                .mockResolvedValue({ lightningBalance: WALLET_BALANCE_SATS })
        } as any,
        nodeInfoStore: {
            nodeInfo: { nodeId: NODE_PUBKEY },
            getNodeInfo: jest.fn()
        } as any,
        transactionsStore: {} as any,
        cashuStore: {} as any,
        invoicesStore: { invoices: [] } as any,
        messageSignStore: {} as any,
        lightningAddressStore: {} as any,
        modalStore: {} as any,
        paymentsStore: {
            payments: [],
            getPayments: jest.fn().mockResolvedValue([])
        } as any,
        ...overrides
    };
}

function createStore(overrides: Record<string, any> = {}) {
    const collaborators = createCollaborators(overrides);
    withConnectionGuard(collaborators.settingsStore);
    const store = new NostrWalletConnectStore(
        collaborators.settingsStore,
        collaborators.balanceStore,
        collaborators.nodeInfoStore,
        collaborators.transactionsStore,
        collaborators.cashuStore,
        collaborators.invoicesStore,
        collaborators.messageSignStore,
        collaborators.lightningAddressStore,
        collaborators.modalStore,
        collaborators.paymentsStore
    );
    return { store, ...collaborators };
}

function connectionData(overrides: Record<string, unknown> = {}): any {
    return {
        id: 'conn-1',
        name: 'Test App',
        pubkey: hex64('a'),
        relayUrl: OLD_RELAY,
        permissions: [],
        createdAt: new Date('2024-01-01T00:00:00Z'),
        totalSpendSats: 0,
        nodePubkey: NODE_PUBKEY,
        implementation: 'lnd',
        activity: [],
        ...overrides
    };
}

function addConnection(
    store: NostrWalletConnectStore,
    overrides: Record<string, unknown> = {}
): NWCConnection {
    const connection = new NWCConnection(connectionData(overrides));
    store.connections = [connection, ...store.connections];
    return connection;
}

// Stores the wallet service keys, connections and client keys that
// initializeService reads
function seedStoredService(connections: Record<string, unknown>[] = [{}]) {
    const data = connections.map((connection, i) =>
        connectionData({
            id: `conn-${i + 1}`,
            name: `App ${i + 1}`,
            pubkey: hex64(String.fromCharCode(97 + i)),
            permissions: ['get_info', 'get_balance'],
            ...connection
        })
    );
    storedItems.set(
        NWC_SERVICE_KEYS,
        JSON.stringify({ privateKey: SERVICE_PRIV, publicKey: SERVICE_PUB })
    );
    storedItems.set(NWC_CONNECTIONS_KEY, JSON.stringify(data));
    storedItems.set(
        NWC_CLIENT_KEYS,
        JSON.stringify(
            Object.fromEntries(
                data.map((connection, i) => [
                    connection.pubkey,
                    hex64(String(i + 3))
                ])
            )
        )
    );
}

// Starts the service the way the app does: wallet service keys,
// connections and client keys are read from storage, initializeService
// publishes to each relay, and every active connection is subscribed.
// Mock call records are cleared afterwards so tests count only their own.
async function startService(
    connections: Record<string, unknown>[] = [{}],
    overrides: Record<string, any> = {}
) {
    seedStoredService(connections);
    const harness = createStore(overrides);
    await harness.store.initializeService();
    await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
    expect(harness.store.isInitialized).toBe(true);
    jest.clearAllMocks();

    return { ...harness, connections: [...harness.store.connections] };
}

beforeEach(() => {
    jest.resetAllMocks();
    jest.useFakeTimers();
    installCollaboratorDefaults();
});

afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
    jest.restoreAllMocks();
});

describe('NostrWalletConnectStore relay rotation', () => {
    it('rotates keys, preserves identity, and moves the subscription to the new relay', async () => {
        const createdAt = new Date('2024-01-01T00:00:00Z');
        const expiresAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
        const {
            store,
            connections: [connection]
        } = await startService([
            {
                createdAt,
                expiresAt,
                maxAmountSats: 5000,
                totalSpendSats: 42,
                budgetRenewal: BudgetRenewalType.Never,
                lastBudgetReset: new Date('2024-03-01T00:00:00Z'),
                activity: [
                    {
                        id: 'lnbc1activity',
                        type: 'pay_invoice',
                        payment_source: 'lightning',
                        status: 'success',
                        satAmount: 21
                    }
                ]
            }
        ]);
        const oldPubkey = connection.pubkey;

        const result = await settle(
            store.updateConnection(connection.id, {
                relayUrl: NEW_RELAY,
                expiresAt,
                maxAmountSats: 5000,
                budgetRenewal: BudgetRenewalType.Never
            })
        );

        expect(result.success).toBe(true);
        expect(result.nostrUrl).toEqual(expect.stringContaining(NEW_RELAY));
        expect(connection).toMatchObject({
            id: 'conn-1',
            relayUrl: NEW_RELAY,
            createdAt,
            expiresAt,
            totalSpendSats: 42,
            maxAmountSats: 5000
        });
        expect(connection.pubkey).not.toBe(oldPubkey);
        expect(connection.activity).toHaveLength(1);
        expect(storedClientKeys()).toEqual({
            [connection.pubkey]: expect.any(String)
        });
        expect(persistedConnections()).toEqual([
            expect.objectContaining({
                id: 'conn-1',
                relayUrl: NEW_RELAY,
                pubkey: connection.pubkey
            })
        ]);
        expect(
            relayFor(NEW_RELAY).publishWalletServiceInfoEvent
        ).toHaveBeenCalled();
        expect(isSubscribed(connection)).toBe(true);
        expect(relays.get(OLD_RELAY)!.handlers.has(oldPubkey)).toBe(false);
    });

    it('leaves the connection on its old relay when storing the new key fails, so a retry can rotate', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const oldPubkey = connection.pubkey;
        silence('error');
        failWrites(NWC_CLIENT_KEYS, { once: true });

        const failed = await settle(
            store.updateConnection(connection.id, { relayUrl: NEW_RELAY })
        );

        expect(failed).toEqual({ success: false });
        expect(connection.relayUrl).toBe(OLD_RELAY);
        expect(connection.pubkey).toBe(oldPubkey);
        expect(isSubscribed(connection)).toBe(true);
        expect(relays.has(NEW_RELAY)).toBe(false);

        const retried = await settle(
            store.updateConnection(connection.id, { relayUrl: NEW_RELAY })
        );

        expect(retried.success).toBe(true);
        expect(retried.nostrUrl).toEqual(expect.stringContaining(NEW_RELAY));
        expect(connection.relayUrl).toBe(NEW_RELAY);
        expect(connection.pubkey).not.toBe(oldPubkey);
    });

    it('still returns the pairing URL when saving the rotated connection fails', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const oldPubkey = connection.pubkey;
        silence('error');
        silence('warn');
        failWrites(NWC_CONNECTIONS_KEY);

        const result = await settle(
            store.updateConnection(connection.id, { relayUrl: NEW_RELAY })
        );

        expect(result.success).toBe(true);
        expect(result.nostrUrl).toEqual(expect.stringContaining(NEW_RELAY));
        expect(connection.pubkey).not.toBe(oldPubkey);
        expect(storedClientKeys()).toEqual({
            [connection.pubkey]: expect.any(String)
        });
        expect(isSubscribed(connection)).toBe(true);
    });

    it('still returns the pairing URL when subscribing on the new relay fails', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const oldPubkey = connection.pubkey;
        silence('error');
        relayFor(NEW_RELAY).failSubscribe = true;

        const result = await settle(
            store.updateConnection(connection.id, { relayUrl: NEW_RELAY })
        );

        expect(result.success).toBe(true);
        expect(result.nostrUrl).toEqual(expect.stringContaining(NEW_RELAY));
        expect(connection.pubkey).not.toBe(oldPubkey);
        expect(storedClientKeys()).toEqual({
            [connection.pubkey]: expect.any(String)
        });
        expect(isSubscribed(connection)).toBe(false);
    });

    it('does not rotate keys on non-relay edits', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const pubkeyBefore = connection.pubkey;
        const keysBefore = storedClientKeys();

        const result = await store.updateConnection(connection.id, {
            name: 'Renamed App',
            maxAmountSats: 2500
        });
        await jest.advanceTimersByTimeAsync(1000);

        expect(result).toEqual({ success: true });
        expect(connection.name).toBe('Renamed App');
        expect(connection.maxAmountSats).toBe(2500);
        expect(connection.pubkey).toBe(pubkeyBefore);
        expect(connection.relayUrl).toBe(OLD_RELAY);
        expect(storedClientKeys()).toEqual(keysBefore);
        expect(persistedConnections()[0]).toMatchObject({
            name: 'Renamed App',
            maxAmountSats: 2500
        });
        expect(isSubscribed(connection)).toBe(true);
    });

    it('succeeds when publishing wallet service info to the new relay fails', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const oldPubkey = connection.pubkey;
        silence('warn');
        relayFor(NEW_RELAY).failPublish = true;

        const result = await settle(
            store.updateConnection(connection.id, { relayUrl: NEW_RELAY })
        );

        expect(result.success).toBe(true);
        expect(result.nostrUrl).toEqual(expect.stringContaining(NEW_RELAY));
        expect(connection.relayUrl).toBe(NEW_RELAY);
        expect(connection.pubkey).not.toBe(oldPubkey);
        expect(
            relayFor(NEW_RELAY).publishWalletServiceInfoEvent
        ).toHaveBeenCalledTimes(3);
        expect(isSubscribed(connection)).toBe(true);
    });

    it('reuses the service another connection already has on the new relay', async () => {
        const {
            store,
            connections: [connection, other]
        } = await startService([{}, { relayUrl: NEW_RELAY }]);

        const result = await store.updateConnection(connection.id, {
            relayUrl: NEW_RELAY
        });

        expect(result.success).toBe(true);
        expect(NWCWalletService).not.toHaveBeenCalled();
        expect(
            relayFor(NEW_RELAY).publishWalletServiceInfoEvent
        ).not.toHaveBeenCalled();
        expect(isSubscribed(connection)).toBe(true);
        expect(isSubscribed(other)).toBe(true);
    });

    it.each([
        ['adds', 'true', true],
        ['leaves out', 'false', false]
    ])(
        '%s the lightning address in the rotated pairing URL when lud16 is %s',
        async (_verb, lud16Setting, included) => {
            storedItems.set(NWC_LUD16_ENABLED, lud16Setting);
            const {
                store,
                connections: [connection]
            } = await startService([{}], {
                settingsStore: {
                    connecting: false,
                    implementation: 'lnd',
                    settings: {
                        locale: 'en',
                        ecash: { enableCashu: false },
                        lightningAddress: { enabled: true }
                    }
                },
                lightningAddressStore: { lightningAddress: 'zeus@example.com' }
            });

            const result = await settle(
                store.updateConnection(connection.id, { relayUrl: NEW_RELAY })
            );

            expect(result.nostrUrl!.includes('&lud16=zeus@example.com')).toBe(
                included
            );
        }
    );
});

describe('NostrWalletConnectStore request gate', () => {
    it('answers INTERNAL_ERROR and keeps the subscription while wallet identity is unknown', async () => {
        const {
            nodeInfoStore,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        nodeInfoStore.nodeInfo = {};

        const response = await client.getInfo();

        expect(response).toEqual({
            result: undefined,
            error: {
                code: 'INTERNAL_ERROR',
                message:
                    'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
            }
        });
        expect(isSubscribed(connection)).toBe(true);
    });

    it('answers UNAUTHORIZED and unsubscribes when the connection belongs to another wallet', async () => {
        const {
            nodeInfoStore,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        nodeInfoStore.nodeInfo = { nodeId: 'another-node-pubkey' };

        const response = await client.getInfo();

        expect(response).toEqual(UNAUTHORIZED);
        expect(isSubscribed(connection)).toBe(false);
    });

    it('answers RESTRICTED and unsubscribes once the connection has expired', async () => {
        const {
            balanceStore,
            connections: [connection]
        } = await startService([{ expiresAt: new Date(Date.now() + 60_000) }]);
        const client = clientFor(connection);
        jest.setSystemTime(Date.now() + 120_000);
        expect(connection.isExpired).toBe(true);

        const response = await client.getBalance();

        expect(response).toEqual({
            result: undefined,
            error: {
                code: 'RESTRICTED',
                message:
                    'views.Settings.NostrWalletConnect.error.connectionExpired'
            }
        });
        expect(isSubscribed(connection)).toBe(false);
        expect(connection.lastUsed).toBeUndefined();
        expect(balanceStore.getLightningBalance).not.toHaveBeenCalled();
    });

    it('answers RESTRICTED once the connection has expired while a screen observes it', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService([{ expiresAt: new Date(Date.now() + 60_000) }]);
        const client = clientFor(connection);
        // NWCConnectionsList reads isExpired in render while mounted
        const dispose = autorun(() =>
            store.connections.map((c) => c.isExpired)
        );
        jest.setSystemTime(Date.now() + 120_000);

        const response = await client.getBalance();
        dispose();

        expect(response).toEqual({
            result: undefined,
            error: {
                code: 'RESTRICTED',
                message:
                    'views.Settings.NostrWalletConnect.error.connectionExpired'
            }
        });
        expect(isSubscribed(connection)).toBe(false);
        expect(balanceStore.getLightningBalance).not.toHaveBeenCalled();
    });

    it('runs the handler and saves the first use of an active connection', async () => {
        const {
            connections: [connection]
        } = await startService([{ expiresAt: new Date(Date.now() + 60_000) }]);

        const response = await clientFor(connection).getBalance();

        expect(response).toEqual({
            result: { balance: WALLET_BALANCE_SATS * 1000 },
            error: undefined
        });
        expect(connection.lastUsed).toBeInstanceOf(Date);
        expect(persistedConnections()[0].lastUsed).toEqual(
            connection.lastUsed!.toISOString()
        );
    });

    it.each([
        [
            'RATE_LIMITED',
            'an update',
            RATE_LIMITED,
            (store: NostrWalletConnectStore, id: string) =>
                store.updateConnection(id, { name: 'Renamed App' })
        ],
        [
            'UNAUTHORIZED',
            'a delete',
            UNAUTHORIZED,
            (store: NostrWalletConnectStore, id: string) =>
                store.deleteConnection(id)
        ],
        [
            'UNAUTHORIZED',
            'a relay change',
            UNAUTHORIZED,
            (store: NostrWalletConnectStore, id: string) =>
                store.updateConnection(id, { relayUrl: NEW_RELAY })
        ]
    ])(
        'answers %s without running the handler when %s starts while the first use is saved',
        async (_code, _mutation, expected, startMutation) => {
            const {
                store,
                balanceStore,
                connections: [connection]
            } = await startService();
            const client = clientFor(connection);
            const firstUseSave = holdNextWrite(NWC_CONNECTIONS_KEY);

            const response = client.getBalance();
            await firstUseSave.entered;
            const mutation = startMutation(store, connection.id);
            await flushMicrotasks();
            firstUseSave.release();

            expect(await response).toEqual(expected);
            expect(balanceStore.getLightningBalance).not.toHaveBeenCalled();
            await settle<unknown>(mutation);
        }
    );
});

describe('NostrWalletConnectStore concurrent connection changes', () => {
    it('keeps the connection objects the request handlers use when connections are reloaded', async () => {
        const {
            store,
            connections: [connection, other]
        } = await startService([{}, {}]);
        // debited in memory, the debounced save has not run yet
        connection.trackSpending(5000);
        store.connections = [connection];

        await store.loadConnections();

        expect(store.connections.map((c) => c.id)).toEqual([
            connection.id,
            other.id
        ]);
        // compare identity on a boolean: printing NWCConnection instances on
        // failure runs MobX initializers that affect later tests
        expect(store.connections[0] === connection).toBe(true);
        expect(store.connections[0].totalSpendSats).toBe(5000);
        expect(store.connections[1] === other).toBe(false);
        expect(store.connections[1]).toBeInstanceOf(NWCConnection);
    });

    it('keeps a debit made by an in-flight handler when the connection is reloaded and then updated', async () => {
        const {
            store,
            connections: [connection]
        } = await startService([{ maxAmountSats: 5000 }]);
        const handler = createHold();
        const inFlight = (store as any).withGlobalHandler(
            connection.id,
            async () => {
                await handler.wait();
                connection.trackSpending(5000);
                (store as any).findAndUpdateConnection(connection);
                return { result: {}, error: undefined };
            }
        );
        await settle(handler.entered);

        // the edit screen reloads the connections when it gets focus
        await store.loadConnections();
        const update = store.updateConnection(connection.id, {
            name: 'Renamed App',
            maxAmountSats: 5000
        });
        await flushMicrotasks();
        handler.release();
        await settle(inFlight);
        await settle(update);

        const { connection: updated } = store.getConnection({
            connectionId: connection.id
        });
        expect(updated?.name).toBe('Renamed App');
        expect(updated?.totalSpendSats).toBe(5000);
        expect(updated?.remainingBudget).toBe(0);
    });

    it('answers UNAUTHORIZED, not RATE_LIMITED, while a relay change is in progress', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const newRelaySubscribe = relayFor(NEW_RELAY).holdNextSubscribe();

        const rotation = store.updateConnection(connection.id, {
            relayUrl: NEW_RELAY
        });
        await settle(newRelaySubscribe.entered);

        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        newRelaySubscribe.release();
        await settle(rotation);

        expect((await clientFor(connection).getBalance()).error).toBe(
            undefined
        );
    });

    it('keeps a delete guarded after an overlapping update finishes', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const updateSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        const update = store.updateConnection(connection.id, {
            name: 'Renamed App'
        });
        await settle(updateSubscribe.entered);
        const keyWrite = holdNextWrite(NWC_CLIENT_KEYS);
        const deletion = store.deleteConnection(connection.id);
        await settle(keyWrite.entered);

        updateSubscribe.release();
        await settle(update);

        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        keyWrite.release();
        await settle(deletion);
        expect(store.connections).toHaveLength(0);
    });

    it('keeps a delete guarded while an update that started after it runs and finishes', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const keyWrite = holdNextWrite(NWC_CLIENT_KEYS);
        const deletion = store.deleteConnection(connection.id);
        await settle(keyWrite.entered);
        const updateSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        const update = store.updateConnection(connection.id, {
            name: 'Renamed App'
        });
        await settle(updateSubscribe.entered);

        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        updateSubscribe.release();
        await settle(update);

        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        keyWrite.release();
        await settle(deletion);
    });

    it('keeps a relay change guarded while an update that started after it runs and finishes', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const rotationSubscribe = relayFor(NEW_RELAY).holdNextSubscribe();
        const rotation = store.updateConnection(connection.id, {
            relayUrl: NEW_RELAY
        });
        await settle(rotationSubscribe.entered);
        const updateSubscribe = relayFor(NEW_RELAY).holdNextSubscribe();
        // A permission change, so the update opens its own subscription
        // instead of waiting for the rotation's
        const update = store.updateConnection(connection.id, {
            name: 'Renamed App',
            permissions: ['get_info', 'get_balance', 'make_invoice']
        });
        await settle(updateSubscribe.entered);

        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        updateSubscribe.release();
        await settle(update);

        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        rotationSubscribe.release();
        await settle(rotation);

        expect((await clientFor(connection).getBalance()).error).toBe(
            undefined
        );
    });

    it('keeps a second relay change guarded after the first one finishes', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const firstSubscribe = relayFor(NEW_RELAY).holdNextSubscribe();
        const firstRotation = store.updateConnection(connection.id, {
            relayUrl: NEW_RELAY
        });
        await settle(firstSubscribe.entered);
        const secondSubscribe = relayFor(THIRD_RELAY).holdNextSubscribe();
        const secondRotation = store.updateConnection(connection.id, {
            relayUrl: THIRD_RELAY
        });
        await settle(secondSubscribe.entered);

        firstSubscribe.release();
        await settle(firstRotation);

        // The second rotation has not rebound the pubkey or deleted the
        // old key yet, so its window must stay closed.
        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        secondSubscribe.release();
        await settle(secondRotation);

        expect(connection.relayUrl).toBe(THIRD_RELAY);
        expect((await clientFor(connection).getBalance()).error).toBe(
            undefined
        );
    });

    it('keeps a second update guarded after the first one finishes', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const firstSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        const firstUpdate = store.updateConnection(connection.id, {
            name: 'First'
        });
        await settle(firstSubscribe.entered);
        const secondSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        // A permission change, so the second update opens its own
        // subscription instead of waiting for the first one's
        const secondUpdate = store.updateConnection(connection.id, {
            name: 'Second',
            permissions: ['get_info', 'get_balance', 'make_invoice']
        });
        await settle(secondSubscribe.entered);

        firstSubscribe.release();
        await settle(firstUpdate);

        expect(await client.getBalance()).toEqual(RATE_LIMITED);

        secondSubscribe.release();
        await settle(secondUpdate);

        expect((await client.getBalance()).error).toBeUndefined();
    });

    it('answers UNAUTHORIZED when a delete starts while an update is still running', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const updateSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        const update = store.updateConnection(connection.id, {
            name: 'Renamed App'
        });
        await settle(updateSubscribe.entered);
        const keyWrite = holdNextWrite(NWC_CLIENT_KEYS);
        const deletion = store.deleteConnection(connection.id);
        await settle(keyWrite.entered);

        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        updateSubscribe.release();
        keyWrite.release();
        await settle(Promise.all([update, deletion]));
    });

    it('keeps an update guarded after an overlapping delete finishes and the connection is regenerated', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const keyWrite = holdNextWrite(NWC_CLIENT_KEYS);
        const deletion = store.deleteConnection(connection.id);
        await settle(keyWrite.entered);
        const updateSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        const update = store.updateConnection(connection.id, {
            name: 'Renamed App'
        });
        await settle(updateSubscribe.entered);

        keyWrite.release();
        await settle(deletion);
        // Regenerating a connection deletes it and creates it again with
        // the same id (NWCConnectionDetails), so the running update's
        // guard still applies to the new record.
        await settle(
            store.createConnection({
                id: connection.id,
                name: 'Regenerated App',
                relayUrl: OLD_RELAY,
                permissions: ['get_balance']
            })
        );
        const regenerated = store.connections[0];

        expect(await clientFor(regenerated).getBalance()).toEqual(RATE_LIMITED);

        updateSubscribe.release();
        await settle(update);
    });

    it('keeps an update guarded after an overlapping delete fails to save', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        silence('error');
        const updateSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        const update = store.updateConnection(connection.id, {
            name: 'Renamed App'
        });
        await settle(updateSubscribe.entered);
        failWrites(NWC_CONNECTIONS_KEY, { once: true });

        await expect(
            settle(store.deleteConnection(connection.id))
        ).rejects.toThrow('storage write failed');

        // The failed save left the connection in storage, so it is back
        // after a reload while the update is still running.
        await store.loadConnections();
        expect(store.connections).toHaveLength(1);
        expect(await client.getBalance()).toEqual(RATE_LIMITED);

        updateSubscribe.release();
        await settle(update);
    });

    it('lets an in-flight request finish before a delete removes the connection', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const balanceCall = holdNextCall<{ lightningBalance: number }>(
            balanceStore.getLightningBalance
        );
        const inFlight = client.getBalance();
        await settle(balanceCall.entered);

        let deleted = false;
        const deletion = store.deleteConnection(connection.id).then(() => {
            deleted = true;
        });
        await flushMicrotasks();

        expect(deleted).toBe(false);
        expect(store.connections).toHaveLength(1);
        expect(store.waitingForInFlightHandlers).toBe(true);
        expect(await client.getBalance()).toEqual(UNAUTHORIZED);

        balanceCall.release({ lightningBalance: 5000 });

        expect(await inFlight).toEqual({
            result: { balance: 5_000_000 },
            error: undefined
        });
        await settle(deletion);
        expect(deleted).toBe(true);
        expect(store.connections).toHaveLength(0);
        expect(store.waitingForInFlightHandlers).toBe(false);
    });

    it('lets an in-flight request finish before an update changes the budget', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const balanceCall = holdNextCall<{ lightningBalance: number }>(
            balanceStore.getLightningBalance
        );
        const inFlight = client.getBalance();
        await settle(balanceCall.entered);

        let updated = false;
        const update = store
            .updateConnection(connection.id, { maxAmountSats: 5000 })
            .then((result) => {
                updated = result.success;
            });
        await flushMicrotasks();

        expect(updated).toBe(false);
        expect(connection.maxAmountSats).toBeUndefined();
        expect(await client.getBalance()).toEqual(RATE_LIMITED);

        balanceCall.release({ lightningBalance: 7000 });

        expect(await inFlight).toEqual({
            result: { balance: 7_000_000 },
            error: undefined
        });
        await settle(update);
        expect(updated).toBe(true);
        expect(connection.maxAmountSats).toBe(5000);
    });
});

// The wallet screen calls initializeService after connecting and again on
// every AppState 'active', so a second call can land while the first runs.
describe('NostrWalletConnectStore overlapping initializeService calls', () => {
    it('runs once and subscribes once when a second call starts while the first is running', async () => {
        seedStoredService();
        const { store } = createStore();
        const relay = relayFor(OLD_RELAY);
        const publish = holdNextCall<void>(relay.publishWalletServiceInfoEvent);

        const first = store.initializeService();
        await publish.entered;
        let secondDone = false;
        const second = store.initializeService().then(() => {
            secondDone = true;
        });
        await flushMicrotasks();
        // The second call waits for the run in flight
        expect(secondDone).toBe(false);

        publish.release();
        await settle(Promise.all([first, second]));
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.isInitialized).toBe(true);
        expect(NWCWalletService).toHaveBeenCalledTimes(1);
        expect(relay.publishWalletServiceInfoEvent).toHaveBeenCalledTimes(1);
        expect(relay.subscribe).toHaveBeenCalledTimes(1);
    });

    it('does nothing when called after the service has started', async () => {
        const { store } = await startService();
        const relay = relayFor(OLD_RELAY);

        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.isInitialized).toBe(true);
        expect(NWCWalletService).not.toHaveBeenCalled();
        expect(relay.publishWalletServiceInfoEvent).not.toHaveBeenCalled();
        expect(relay.subscribe).not.toHaveBeenCalled();
    });

    it('starts again when called after a reset', async () => {
        const { store, connections } = await startService();

        await store.reset(true);
        expect(isSubscribed(connections[0])).toBe(false);
        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.isInitialized).toBe(true);
        expect(NWCWalletService).toHaveBeenCalledTimes(1);
        expect(isSubscribed(connections[0])).toBe(true);
    });

    it('starts a new run when called after a reset during the first run', async () => {
        seedStoredService();
        const { store } = createStore();
        const relay = relayFor(OLD_RELAY);
        const publish = holdNextCall<void>(relay.publishWalletServiceInfoEvent);

        const first = store.initializeService();
        await publish.entered;
        await store.reset(true);
        // Waiting on the run the reset interrupted would skip loading the
        // service keys and relays again
        await settle(store.initializeService());

        expect(NWCWalletService).toHaveBeenCalledTimes(2);
        // reset() leaves the relay connected, so both runs publish through
        // the same fake
        expect(relay.publishWalletServiceInfoEvent).toHaveBeenCalledTimes(2);
        expect(store.isInitialized).toBe(true);

        publish.release();
        await settle(first);
    });

    it('starts a new run after a run that found no connections', async () => {
        const { store } = createStore();
        await store.initializeService();
        seedStoredService();
        await settle(store.initializeService());
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
        expect(NWCWalletService).toHaveBeenCalledTimes(1);
        expect(store.isInitialized).toBe(true);
    });

    it('waits on the new run when the run a reset interrupted finishes first', async () => {
        seedStoredService();
        const { store } = createStore();
        // reset() leaves the relay connected, so both runs publish through
        // the same fake
        const relay = relayFor(OLD_RELAY);
        const firstPublish = holdNextCall<void>(
            relay.publishWalletServiceInfoEvent
        );
        const first = store.initializeService();
        await firstPublish.entered;
        await store.reset(true);

        const secondPublish = holdNextCall<void>(
            relay.publishWalletServiceInfoEvent
        );
        const second = store.initializeService();
        await secondPublish.entered;
        firstPublish.release();
        await settle(first);
        // The interrupted run ends without starting the service
        expect(store.isInitialized).toBe(false);

        const connectionReads = () =>
            (Storage.getItem as jest.Mock).mock.calls.filter(
                ([key]) => key === NWC_CONNECTIONS_KEY
            ).length;
        const readsBefore = connectionReads();
        const third = store.initializeService();
        await flushMicrotasks();
        // The third call waits on the second run instead of starting one
        expect(connectionReads()).toBe(readsBefore);

        secondPublish.release();
        await settle(Promise.all([second, third]));
        expect(store.isInitialized).toBe(true);
    });
});

describe('NostrWalletConnectStore overlapping subscribes', () => {
    const subscribe = (store: NostrWalletConnectStore, c: NWCConnection) =>
        (store as any).subscribeToConnection(c) as Promise<void>;

    it('leaves one live subscription when two subscribes overlap', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const firstSubscribe = relay.holdNextSubscribe();

        const first = subscribe(store, connection);
        await settle(firstSubscribe.entered);
        const second = subscribe(store, connection);
        await flushMicrotasks();
        firstSubscribe.release();
        await settle(Promise.all([first, second]));

        expect(liveSubscriptions(connection)).toBe(1);
        expect((await clientFor(connection).getBalance()).error).toBe(
            undefined
        );

        await settle(store.deleteConnection(connection.id));
        expect(liveSubscriptions(connection)).toBe(0);
    });

    it('keeps the in-flight subscription when an overlapping subscribe for the same configuration would fail', async () => {
        silence('error');
        const {
            store,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const firstSubscribe = relay.holdNextSubscribe();

        const first = subscribe(store, connection);
        await settle(firstSubscribe.entered);
        // Any relay subscribe made from here on fails, except the held
        // first one, which goes through
        relay.failSubscribe = true;
        const second = subscribe(store, connection);
        await flushMicrotasks();
        relay.failSubscribe = false;
        firstSubscribe.release();
        await flushMicrotasks();
        relay.failSubscribe = true;
        await settle(Promise.all([first, second]));

        expect(liveSubscriptions(connection)).toBe(1);
        expect((store as any).activeSubscriptions.has(connection.id)).toBe(
            true
        );
        // The second subscribe waited for the first instead of opening its own
        expect(relay.subscribe).toHaveBeenCalledTimes(1);
        relay.failSubscribe = false;
        expect((await clientFor(connection).getBalance()).error).toBe(
            undefined
        );
    });

    it('joins the in-flight subscription after the connections reload mid-subscribe', async () => {
        silence('error');
        const {
            store,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const firstSubscribe = relay.holdNextSubscribe();

        const first = subscribe(store, connection);
        await settle(firstSubscribe.entered);
        // The connections list reloads on focus; the reload keeps the
        // in-memory object, and the subscribe made from it still joins
        await settle(store.loadConnections());
        const reloaded = store.connections[0];
        expect(reloaded).toBe(connection);
        relay.failSubscribe = true;
        const second = subscribe(store, reloaded);
        await flushMicrotasks();
        relay.failSubscribe = false;
        firstSubscribe.release();
        await flushMicrotasks();
        relay.failSubscribe = true;
        await settle(Promise.all([first, second]));

        expect(liveSubscriptions(connection)).toBe(1);
        expect((store as any).activeSubscriptions.has(connection.id)).toBe(
            true
        );
        expect(relay.subscribe).toHaveBeenCalledTimes(1);
    });

    it('subscribes once more for the waiting callers when the in-flight subscribe fails', async () => {
        silence('error');
        const {
            store,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const firstSubscribe = relay.holdNextSubscribe();
        // The first subscribe uses up all its retries on these failures,
        // then the relay recovers
        let failuresLeft = MAX_RELAY_ATTEMPTS;
        Object.defineProperty(relay, 'failSubscribe', {
            get: () => failuresLeft-- > 0,
            set: () => {}
        });

        const first = subscribe(store, connection);
        await settle(firstSubscribe.entered);
        const second = subscribe(store, connection);
        const third = subscribe(store, connection);
        await flushMicrotasks();
        firstSubscribe.release();
        await settle(Promise.all([first, second, third]));

        expect(liveSubscriptions(connection)).toBe(1);
        expect((store as any).activeSubscriptions.has(connection.id)).toBe(
            true
        );
        // One retry for both waiters, not one each
        expect(relay.subscribe).toHaveBeenCalledTimes(MAX_RELAY_ATTEMPTS + 1);
        expect((await clientFor(connection).getBalance()).error).toBe(
            undefined
        );
    });

    it('stops after one shared retry when the relay does not recover', async () => {
        silence('error');
        const {
            store,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const firstSubscribe = relay.holdNextSubscribe();
        relay.failSubscribe = true;

        const first = subscribe(store, connection);
        await settle(firstSubscribe.entered);
        const second = subscribe(store, connection);
        const third = subscribe(store, connection);
        await flushMicrotasks();
        firstSubscribe.release();
        await settle(Promise.all([first, second, third]));

        // The first attempt and one retry shared by both waiters
        expect(relay.subscribe).toHaveBeenCalledTimes(2 * MAX_RELAY_ATTEMPTS);
        expect(liveSubscriptions(connection)).toBe(0);
        expect((store as any).activeSubscriptions.has(connection.id)).toBe(
            false
        );
    });

    it('drops an older in-flight subscribe once an update resubscribes with new permissions', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const staleSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();

        const stale = subscribe(store, connection);
        await settle(staleSubscribe.entered);
        await settle(
            store.updateConnection(connection.id, {
                permissions: ['get_info', 'get_balance', 'make_invoice']
            })
        );
        staleSubscribe.release();
        await settle(stale);

        expect(liveSubscriptions(connection)).toBe(1);
        expect(clientFor(connection).makeInvoice).toEqual(expect.any(Function));
    });

    it('leaves no live subscription when reset runs while a subscribe is in flight', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const pendingSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();

        const pending = subscribe(store, connection);
        await settle(pendingSubscribe.entered);
        await settle(store.reset(true));
        pendingSubscribe.release();
        await settle(pending);

        expect(liveSubscriptions(connection)).toBe(0);
    });

    it('leaves no live subscription when the connection is deleted while a subscribe is in flight', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const pendingSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();

        const pending = subscribe(store, connection);
        await settle(pendingSubscribe.entered);
        await settle(store.deleteConnection(connection.id));
        pendingSubscribe.release();
        await settle(pending);

        expect(store.connections).toHaveLength(0);
        expect(liveSubscriptions(connection)).toBe(0);
    });

    it('drops a subscribe that resolves while a delete is pending', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const pendingSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();
        (store as any).pushPendingMutation(connection.id, 'delete');

        const pending = subscribe(store, connection);
        await settle(pendingSubscribe.entered);
        pendingSubscribe.release();
        await settle(pending);

        expect((store as any).activeSubscriptions.has(connection.id)).toBe(
            false
        );
        expect(liveSubscriptions(connection)).toBe(0);
        (store as any).popPendingMutation(connection.id, 'delete');
    });

    it('keeps a subscribe that resolves while wallet identity is unknown', async () => {
        const {
            store,
            nodeInfoStore,
            connections: [connection]
        } = await startService();
        const pendingSubscribe = relayFor(OLD_RELAY).holdNextSubscribe();

        const pending = subscribe(store, connection);
        await settle(pendingSubscribe.entered);
        // A failed getNodeInfo leaves nodeInfo empty
        nodeInfoStore.nodeInfo = {};
        pendingSubscribe.release();
        await settle(pending);

        expect((store as any).activeSubscriptions.has(connection.id)).toBe(
            true
        );
        expect(liveSubscriptions(connection)).toBe(1);
    });

    it('replaces the live subscription on a later resubscribe', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const previous = clientFor(connection);

        await settle(subscribe(store, connection));

        expect(relay.subscribe).toHaveBeenCalledTimes(1);
        expect(liveSubscriptions(connection)).toBe(1);
        expect(clientFor(connection)).not.toBe(previous);
        expect((await clientFor(connection).getBalance()).error).toBe(
            undefined
        );
    });
});

// The edit screen always sends budgetRenewal, and maxAmountSats as the new
// budget or as undefined when the budget is removed.
describe('NostrWalletConnectStore updateConnection budget transitions', () => {
    const never = BudgetRenewalType.Never;

    it('resets the spend counter when an unlimited connection gains a budget', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            budgetRenewal: never,
            totalSpendSats: 400
        });
        expect(connection.hasBudgetLimit).toBe(false);

        const result = await store.updateConnection(connection.id, {
            maxAmountSats: 5000,
            budgetRenewal: never
        });

        expect(result.success).toBe(true);
        expect(connection.maxAmountSats).toBe(5000);
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.lastBudgetReset).toBeInstanceOf(Date);
    });

    it('clears the spend counter when the budget is removed', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 5000,
            budgetRenewal: never,
            totalSpendSats: 400,
            lastBudgetReset: new Date('2024-01-01T00:00:00Z')
        });

        const result = await store.updateConnection(connection.id, {
            maxAmountSats: undefined,
            budgetRenewal: never
        });

        expect(result.success).toBe(true);
        expect(connection.hasBudgetLimit).toBe(false);
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.lastBudgetReset).toBeUndefined();
    });

    it('keeps the spend counter when a connection saved without a renewal is renamed', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 5000,
            totalSpendSats: 400
        });
        expect(connection.budgetRenewal).toBeUndefined();

        // the edit screen reads a missing renewal as Never and sends it
        const result = await store.updateConnection(connection.id, {
            name: 'Renamed App',
            maxAmountSats: 5000,
            budgetRenewal: never
        });

        expect(result.success).toBe(true);
        expect(connection.name).toBe('Renamed App');
        expect(connection.totalSpendSats).toBe(400);
    });

    it('resets the spend counter when a connection saved without a renewal gets one', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 5000,
            totalSpendSats: 400
        });

        const result = await store.updateConnection(connection.id, {
            maxAmountSats: 5000,
            budgetRenewal: BudgetRenewalType.Weekly
        });

        expect(result.success).toBe(true);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('keeps the spend counter when an update omits maxAmountSats', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 5000,
            budgetRenewal: never,
            totalSpendSats: 400
        });

        const result = await store.updateConnection(connection.id, {
            name: 'Renamed App'
        });

        expect(result.success).toBe(true);
        expect(connection.name).toBe('Renamed App');
        expect(connection.maxAmountSats).toBe(5000);
        expect(connection.totalSpendSats).toBe(400);
    });

    it('keeps the spend counter when only the budget amount changes', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 5000,
            budgetRenewal: never,
            totalSpendSats: 400
        });

        await store.updateConnection(connection.id, {
            maxAmountSats: 8000,
            budgetRenewal: never
        });

        expect(connection.maxAmountSats).toBe(8000);
        expect(connection.totalSpendSats).toBe(400);
    });

    it('resets the spend counter when the renewal period changes', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 5000,
            budgetRenewal: never,
            totalSpendSats: 400
        });

        await store.updateConnection(connection.id, {
            maxAmountSats: 5000,
            budgetRenewal: BudgetRenewalType.Daily
        });

        expect(connection.budgetRenewal).toBe(BudgetRenewalType.Daily);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('keeps the spend counter when the renewal period changes without a budget', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            budgetRenewal: never,
            totalSpendSats: 400
        });

        await store.updateConnection(connection.id, {
            maxAmountSats: undefined,
            budgetRenewal: BudgetRenewalType.Daily
        });

        expect(connection.budgetRenewal).toBe(BudgetRenewalType.Daily);
        expect(connection.totalSpendSats).toBe(400);
        expect(connection.lastBudgetReset).toBeUndefined();
    });
});

describe('NostrWalletConnectStore relay release', () => {
    // A request that is still running when its connection expires: the
    // next request drops the subscription, but the first one stays in
    // flight, which is the only way to be in flight while unsubscribed.
    async function expireWhileInFlight(
        connection: NWCConnection,
        hold: Hold<any>
    ) {
        const client = clientFor(connection);
        const inFlight = client.getBalance();
        await settle(hold.entered);
        jest.setSystemTime(Date.now() + 120_000);
        expect((await client.getBalance()).error?.code).toBe('RESTRICTED');
        expect(isSubscribed(connection)).toBe(false);
        // Wrapped so the caller's await does not wait for the request.
        return { inFlight };
    }

    it('closes the old relay a grace period after a relay change leaves it unused, and reopens it on the way back', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const oldRelay = relayFor(OLD_RELAY);

        await settle(
            store.updateConnection(connection.id, { relayUrl: NEW_RELAY }),
            1000
        );

        expect(oldRelay.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);
        expect(oldRelay.close).toHaveBeenCalled();
        expect(relayFor(NEW_RELAY).close).not.toHaveBeenCalled();

        // Releasing the relay must also forget its service and published
        // state, or rotating back would reuse the closed service and skip
        // publishing wallet service info.
        jest.clearAllMocks();
        const result = await settle(
            store.updateConnection(connection.id, { relayUrl: OLD_RELAY })
        );

        expect(result.success).toBe(true);
        expect(NWCWalletService).toHaveBeenCalledWith({
            relayUrls: [OLD_RELAY]
        });
        const reopened = relays.get(OLD_RELAY)!;
        expect(reopened).not.toBe(oldRelay);
        expect(reopened.publishWalletServiceInfoEvent).toHaveBeenCalled();
        expect(oldRelay.publishWalletServiceInfoEvent).not.toHaveBeenCalled();
        expect(reopened.handlers.has(connection.pubkey)).toBe(true);
    });

    it('keeps the old relay open when another connection still uses it', async () => {
        const {
            store,
            connections: [connection, other]
        } = await startService([{}, {}]);
        const oldRelay = relayFor(OLD_RELAY);

        await settle(
            store.updateConnection(connection.id, { relayUrl: NEW_RELAY })
        );
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);

        expect(oldRelay.close).not.toHaveBeenCalled();
        expect((await clientFor(other).getBalance()).error).toBeUndefined();
    });

    it('closes the relay a grace period after deleting the last subscribed connection on it', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);

        await store.deleteConnection(connection.id);

        expect(store.connections).toHaveLength(0);
        expect(persistedConnections()).toEqual([]);
        expect(storedClientKeys()).toEqual({});
        expect(isSubscribed(connection)).toBe(false);
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS - 1);
        expect(relay.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(relay.close).toHaveBeenCalled();
    });

    it('closes the relay at once when deleting a connection that is no longer subscribed', async () => {
        const {
            store,
            connections: [connection]
        } = await startService([{ expiresAt: new Date(Date.now() + 60_000) }]);
        const relay = relayFor(OLD_RELAY);
        jest.setSystemTime(Date.now() + 120_000);
        await clientFor(connection).getBalance();
        expect(isSubscribed(connection)).toBe(false);

        await store.deleteConnection(connection.id);

        expect(relay.close).toHaveBeenCalled();
    });

    it('defers closing the relay when a delete waited for an in-flight request', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService([{ expiresAt: new Date(Date.now() + 60_000) }]);
        const relay = relayFor(OLD_RELAY);
        const balanceCall = holdNextCall<{ lightningBalance: number }>(
            balanceStore.getLightningBalance
        );
        const { inFlight } = await expireWhileInFlight(connection, balanceCall);

        const deletion = store.deleteConnection(connection.id);
        await flushMicrotasks();
        balanceCall.release({ lightningBalance: 5000 });
        await inFlight;
        await deletion;

        expect(relay.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);
        expect(relay.close).toHaveBeenCalled();
    });

    it('defers closing the old relay when a relay change waited for an in-flight request', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService([{ expiresAt: new Date(Date.now() + 60_000) }]);
        const oldRelay = relayFor(OLD_RELAY);
        const balanceCall = holdNextCall<{ lightningBalance: number }>(
            balanceStore.getLightningBalance
        );
        const { inFlight } = await expireWhileInFlight(connection, balanceCall);

        const rotation = store.updateConnection(connection.id, {
            relayUrl: NEW_RELAY,
            expiresAt: new Date(Date.now() + 60_000)
        });
        await flushMicrotasks();
        balanceCall.release({ lightningBalance: 5000 });
        await inFlight;
        const result = await settle(rotation, 1000);

        expect(result.success).toBe(true);
        expect(oldRelay.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);
        expect(oldRelay.close).toHaveBeenCalled();
    });

    it('closes the old relay at once after a relay change on a connection that is no longer subscribed', async () => {
        const {
            store,
            connections: [connection]
        } = await startService([{ expiresAt: new Date(Date.now() + 60_000) }]);
        const oldRelay = relayFor(OLD_RELAY);
        jest.setSystemTime(Date.now() + 120_000);
        await clientFor(connection).getBalance();

        const result = await settle(
            store.updateConnection(connection.id, {
                relayUrl: NEW_RELAY,
                expiresAt: new Date(Date.now() + 60_000)
            })
        );

        expect(result.success).toBe(true);
        expect(oldRelay.close).toHaveBeenCalled();
    });

    it('deletes an expired connection whose relay the service never opened', async () => {
        const { store } = await startService([
            {},
            {
                relayUrl: THIRD_RELAY,
                expiresAt: new Date('2020-01-01T00:00:00Z')
            }
        ]);

        await store.deleteConnection('conn-2');

        expect(store.connections.map((c) => c.id)).toEqual(['conn-1']);
        expect(relays.has(THIRD_RELAY)).toBe(false);
        expect(relayFor(OLD_RELAY).close).not.toHaveBeenCalled();
    });

    it('closes every relay after unsubscribing when a reset tears the service down', async () => {
        const {
            store,
            connections: [first, second]
        } = await startService([{}, { relayUrl: NEW_RELAY }]);
        const oldRelay = relayFor(OLD_RELAY);
        const newRelay = relayFor(NEW_RELAY);
        const subscribedAtClose: number[] = [];
        for (const relay of [oldRelay, newRelay]) {
            relay.close.mockImplementation(() => {
                subscribedAtClose.push(relay.handlers.size);
                relay.connected = false;
            });
        }

        await store.reset(true);

        expect((store as any).nwcWalletServices.size).toBe(0);
        expect(isSubscribed(first)).toBe(false);
        expect(isSubscribed(second)).toBe(false);
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS - 1);
        expect(oldRelay.close).not.toHaveBeenCalled();
        expect(newRelay.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(oldRelay.close).toHaveBeenCalledTimes(1);
        expect(newRelay.close).toHaveBeenCalledTimes(1);
        expect(subscribedAtClose).toEqual([0, 0]);
    });

    it('keeps a relay open after a reset until a request in flight has replied', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const balanceCall = holdNextCall<{ lightningBalance: number }>(
            balanceStore.getLightningBalance
        );
        const inFlight = clientFor(connection).getBalance();
        await settle(balanceCall.entered);

        await store.reset(true);
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS * 2);

        expect(relay.close).not.toHaveBeenCalled();
        balanceCall.release({ lightningBalance: 5000 });
        expect((await inFlight).error).toBeUndefined();
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS - 1);
        expect(relay.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(relay.close).toHaveBeenCalledTimes(1);
    });

    it('closes the relays after a reset once a request in flight has run for the longest a request can take', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService();
        const relay = relayFor(OLD_RELAY);
        const balanceCall = holdNextCall<{ lightningBalance: number }>(
            balanceStore.getLightningBalance
        );
        const inFlight = clientFor(connection).getBalance();
        await settle(balanceCall.entered);

        await store.reset(true);
        await jest.advanceTimersByTimeAsync(
            MAX_IN_FLIGHT_HANDLER_MS + RELAY_RELEASE_GRACE_MS - 1
        );
        expect(relay.close).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(1);
        expect(relay.close).toHaveBeenCalledTimes(1);

        balanceCall.release({ lightningBalance: 5000 });
        await inFlight;
    });

    it('leaves the relays a restart opens alone when it closes the ones a reset dropped', async () => {
        // The SDK builds a new service, with its own pool, on every start
        (NWCWalletService as unknown as jest.Mock).mockImplementation(
            ({ relayUrls }: { relayUrls: string[] }) => {
                const relay = createFakeRelay(relayUrls[0]);
                relays.set(relayUrls[0], relay);
                return relay;
            }
        );
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startService();
        const droppedRelay = relayFor(OLD_RELAY);
        const balanceCall = holdNextCall<{ lightningBalance: number }>(
            balanceStore.getLightningBalance
        );
        const inFlight = clientFor(connection).getBalance();
        await settle(balanceCall.entered);

        await store.reset(true);
        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
        const restartedRelay = relays.get(OLD_RELAY)!;
        balanceCall.release({ lightningBalance: 5000 });
        await inFlight;
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);

        expect(restartedRelay).not.toBe(droppedRelay);
        expect(droppedRelay.close).toHaveBeenCalledTimes(1);
        expect(restartedRelay.close).not.toHaveBeenCalled();
        expect(isSubscribed(connection)).toBe(true);
        expect(
            (await clientFor(connection).getBalance()).error
        ).toBeUndefined();
    });

    it('closes the remaining relays when one fails to close on reset', async () => {
        silence('warn');
        const { store } = await startService([{}, { relayUrl: NEW_RELAY }]);
        const oldRelay = relayFor(OLD_RELAY);
        const newRelay = relayFor(NEW_RELAY);
        oldRelay.close.mockImplementation(() => {
            throw new Error('close failed');
        });

        await store.reset(true);
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);

        expect(oldRelay.close).toHaveBeenCalled();
        expect(newRelay.close).toHaveBeenCalled();
        expect((store as any).nwcWalletServices.size).toBe(0);
    });

    it('closes and clears every relay when unsubscribing fails on reset', async () => {
        const { store } = await startService([{}, { relayUrl: NEW_RELAY }]);
        const oldRelay = relayFor(OLD_RELAY);
        const newRelay = relayFor(NEW_RELAY);
        jest.spyOn(
            store as any,
            'unsubscribeFromAllConnections'
        ).mockImplementation(async () => {
            // A release scheduled while the unsubscribe runs must not
            // survive the reset and close a relay the next start opens
            (store as any).scheduleReleaseUnusedRelayService(OLD_RELAY);
            throw new Error('unsubscribe failed');
        });

        await expect(store.reset(true)).rejects.toThrow('unsubscribe failed');
        // Check before the timers run: a release that fires also removes
        // itself from the map
        expect((store as any).scheduledRelayReleases.size).toBe(0);
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);

        expect(oldRelay.close).toHaveBeenCalledTimes(1);
        expect(newRelay.close).toHaveBeenCalledTimes(1);
        expect((store as any).nwcWalletServices.size).toBe(0);
        expect((store as any).publishedRelays.size).toBe(0);
        expect((store as any).scheduledRelayReleases.size).toBe(0);
    });

    it('keeps the relays open when a reset keeps the service attached', async () => {
        const {
            store,
            connections: [first, second]
        } = await startService([{}, { relayUrl: NEW_RELAY }]);
        const oldRelay = relayFor(OLD_RELAY);
        const newRelay = relayFor(NEW_RELAY);

        // AppState 'inactive' on iOS with active connections
        await store.reset();
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);

        expect(oldRelay.close).not.toHaveBeenCalled();
        expect(newRelay.close).not.toHaveBeenCalled();
        expect((store as any).nwcWalletServices.size).toBe(2);
        expect(isSubscribed(first)).toBe(true);
        expect(isSubscribed(second)).toBe(true);
    });
});

describe('NostrWalletConnectStore pay_invoice activity upsert', () => {
    const normalizedInvoice = 'lnbc1normalized';
    const uppercaseInvoice = 'LNBC1NORMALIZED';
    const paymentHash = 'abc123paymenthash';

    beforeEach(() => {
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: normalizedInvoice,
            paymentHash,
            descriptionHash: '',
            description: '',
            amount: 100,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPaymentFailed'
        ).mockImplementation(() => undefined);
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPayment'
        ).mockImplementation(() => undefined);
    });

    it('upsertPayInvoiceActivity never demotes success to failed', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 100,
                    isBudgetDebited: true
                }
            ]
        });

        const applied = (store as any).upsertPayInvoiceActivity(connection, {
            id: normalizedInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'failed',
            satAmount: 100,
            error: 'payment timed out'
        });

        expect(applied).toBe(false);
        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0].status).toBe('success');
    });

    it('upsertPayInvoiceActivity keeps isBudgetDebited sticky across merges', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 100,
                    isBudgetDebited: true
                }
            ]
        });

        (store as any).upsertPayInvoiceActivity(connection, {
            id: normalizedInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'success',
            satAmount: 100
        });

        expect(connection.activity[0].isBudgetDebited).toBe(true);
    });

    it('upsertPayInvoiceActivity preserves createdAt on merge', () => {
        const { store } = createStore();
        const createdAt = new Date('2024-06-01T12:00:00Z');
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 100,
                    createdAt
                }
            ]
        });

        (store as any).upsertPayInvoiceActivity(connection, {
            id: normalizedInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'success',
            satAmount: 100,
            createdAt: new Date('2024-06-02T00:00:00Z')
        });

        expect(connection.activity[0].createdAt).toEqual(createdAt);
    });

    // finalizePayment writes success with no createdAt: a retry that the
    // node paid at once is dated to that write
    it.each([
        ['success', undefined],
        ['failed', 'error.failureReasonNoRoute']
    ])(
        'upsertPayInvoiceActivity dates a %s write with no createdAt over a failed invoice to the write',
        (status, error) => {
            const { store } = createStore();
            const firstAttemptAt = new Date(Date.now() - 60 * 60 * 1000);
            const connection = addConnection(store, {
                activity: [
                    {
                        id: normalizedInvoice,
                        type: 'pay_invoice',
                        payment_source: 'lightning',
                        status: 'failed',
                        satAmount: 100,
                        error: 'error.failureReasonNoRoute',
                        createdAt: firstAttemptAt
                    }
                ]
            });
            const before = Date.now();

            (store as any).upsertPayInvoiceActivity(connection, {
                id: normalizedInvoice,
                type: 'pay_invoice',
                payment_source: 'lightning',
                status,
                satAmount: 100,
                error
            });

            expect(connection.activity).toHaveLength(1);
            expect(connection.activity[0].status).toBe(status);
            expect(
                new Date(connection.activity[0].createdAt!).getTime()
            ).toBeGreaterThanOrEqual(before);
        }
    );

    it.each([
        ['pending', 'pending', undefined, true],
        ['timed-out', 'failed', 'views.SendingLightning.paymentTimedOut', true],
        ['failed', 'failed', 'error.failureReasonNoRoute', false],
        ['successful', 'success', undefined, false]
    ])(
        'upsertPayInvoiceActivity dates a %s retry of a failed invoice to the retry',
        async (_, status, error, held) => {
            const { store } = createStore({
                paymentsStore: {
                    payments: [],
                    getPayments: jest.fn(async () => [])
                }
            });
            const connection = addConnection(store, {
                activity: [
                    {
                        id: normalizedInvoice,
                        type: 'pay_invoice',
                        payment_source: 'lightning',
                        status: 'failed',
                        satAmount: 100,
                        error: 'error.failureReasonNoRoute',
                        createdAt: new Date(
                            Date.now() -
                                NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS -
                                1000
                        )
                    }
                ]
            });
            const retriedAt = new Date(Date.now() - 60 * 1000);

            (store as any).upsertPayInvoiceActivity(connection, {
                id: normalizedInvoice,
                type: 'pay_invoice',
                payment_source: 'lightning',
                status,
                satAmount: 100,
                error,
                createdAt: retriedAt
            });

            expect(connection.activity).toHaveLength(1);
            expect(connection.activity[0].createdAt).toEqual(retriedAt);

            // The hold of the retry must not be abandoned for the age of
            // the first attempt.
            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe(status);
            expect(connection.activity[0].createdAt).toEqual(retriedAt);
            expect(
                connection.isUnresolvedPayInvoiceActivity(
                    connection.activity[0]
                )
            ).toBe(held);
        }
    );

    it.each([
        ['pending', undefined],
        ['failed', 'views.SendingLightning.paymentTimedOut'],
        ['success', undefined]
    ])(
        'upsertPayInvoiceActivity keeps createdAt on a %s write over a timed-out row',
        async (status, error) => {
            const { store } = createStore({
                paymentsStore: {
                    payments: [],
                    getPayments: jest.fn(async () => [])
                }
            });
            const firstAttemptAt = new Date(
                Date.now() -
                    NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS -
                    1000
            );
            const connection = addConnection(store, {
                activity: [
                    {
                        id: normalizedInvoice,
                        type: 'pay_invoice',
                        payment_source: 'lightning',
                        status: 'failed',
                        satAmount: 100,
                        error: 'views.SendingLightning.paymentTimedOut',
                        createdAt: firstAttemptAt
                    }
                ]
            });

            // The timed-out attempt may still be in flight, so the row is
            // not a new attempt and its hold keeps its age.
            (store as any).upsertPayInvoiceActivity(connection, {
                id: normalizedInvoice,
                type: 'pay_invoice',
                payment_source: 'lightning',
                status,
                satAmount: 100,
                error,
                createdAt: new Date()
            });

            expect(connection.activity).toHaveLength(1);
            expect(connection.activity[0].status).toBe(status);
            expect(connection.activity[0].createdAt).toEqual(firstAttemptAt);

            // The write must not restart the hold's clock: an unlisted
            // hold this old is released by the next reconciliation.
            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(
                connection.isUnresolvedPayInvoiceActivity(
                    connection.activity[0]
                )
            ).toBe(false);
        }
    );

    it('upsertPayInvoiceActivity keeps createdAt on a success write over a settled row', () => {
        const { store } = createStore();
        const settledAt = new Date(Date.now() - 60 * 60 * 1000);
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 100,
                    isBudgetDebited: true,
                    createdAt: settledAt
                }
            ]
        });

        (store as any).upsertPayInvoiceActivity(connection, {
            id: normalizedInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'success',
            satAmount: 100,
            isBudgetDebited: true
        });

        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0].createdAt).toEqual(settledAt);
    });

    it('upsertPayInvoiceActivity clears error when promoting to success', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'failed',
                    satAmount: 100,
                    error: 'first attempt failed'
                }
            ]
        });

        (store as any).upsertPayInvoiceActivity(connection, {
            id: normalizedInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'success',
            satAmount: 100
        });

        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].error).toBeUndefined();
    });

    it('upsertPayInvoiceActivity merges by paymentHash when ids differ', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 100,
                    paymentHash
                }
            ]
        });

        (store as any).upsertPayInvoiceActivity(connection, {
            id: uppercaseInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'success',
            satAmount: 100,
            paymentHash
        });

        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].id).toBe(uppercaseInvoice);
    });

    it('finalizePayment normalizes invoice id and does not double-debit', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            totalSpendSats: 100,
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 100,
                    isBudgetDebited: true,
                    paymentHash
                }
            ]
        });

        await (store as any).finalizePayment({
            rawInvoice: uppercaseInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            decoded: null,
            connection,
            amountSats: 100,
            feeSats: 0,
            paymentHash
        });

        expect(connection.activity).toHaveLength(1);
        expect(connection.totalSpendSats).toBe(100);
        expect(NostrConnectUtils.decodeInvoiceTags).toHaveBeenCalledWith(
            uppercaseInvoice
        );
    });

    it('recordFailedPayment skips notification when success blocks demote', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 100,
                    isBudgetDebited: true
                }
            ]
        });

        await (store as any).recordFailedPayment({
            rawInvoice: normalizedInvoice,
            connection,
            amountSats: 100,
            payment_source: 'lightning',
            errorMessage: 'payment timed out'
        });

        expect(
            NostrConnectUtils.notifyOutgoingNwcPaymentFailed
        ).not.toHaveBeenCalled();
        expect(connection.activity[0].status).toBe('success');
    });

    it('upsertPayInvoiceActivity never demotes pending to failed', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: [
                {
                    id: normalizedInvoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 100,
                    paymentHash
                }
            ]
        });

        const applied = (store as any).upsertPayInvoiceActivity(connection, {
            id: normalizedInvoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'failed',
            satAmount: 100,
            error: 'payment is in transition'
        });

        expect(applied).toBe(false);
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(100);
    });

    it('recordFailedPayment stores timeout errors as locale keys', async () => {
        const { store } = createStore();
        const connection = addConnection(store);

        await (store as any).recordFailedPayment({
            rawInvoice: normalizedInvoice,
            connection,
            amountSats: 100,
            payment_source: 'lightning',
            errorMessage: 'payment timed out waiting for preimage'
        });

        expect(connection.activity[0].error).toBe(
            'views.SendingLightning.paymentTimedOut'
        );
    });
});

describe('NostrWalletConnectStore payment notifications', () => {
    const invoice = 'lnbc1notify-sent';
    const paymentHash = hex64('d');

    function settledPayment(status = 'SUCCEEDED', preimage = hex64('9')) {
        return new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status,
            value_sat: 10000,
            fee_sat: '50',
            payment_preimage: preimage
        });
    }

    function pendingPayInvoice(overrides: Record<string, unknown> = {}) {
        return {
            id: invoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'pending',
            satAmount: 10000,
            paymentHash,
            createdAt: new Date(Date.now() - 60_000),
            ...overrides
        };
    }

    async function startWithPayment(payment: Payment) {
        const started = await startService([{ maxAmountSats: 10000 }], {
            paymentsStore: {
                payments: [payment],
                getPayments: jest.fn(async () => [payment])
            }
        });
        const connection = started.connections[0];
        connection.activity = [pendingPayInvoice()] as any;
        return { ...started, connection };
    }

    it('publishes payment_sent through the SDK when a pending payment settles', async () => {
        const { store, connection } = await startWithPayment(settledPayment());
        const relay = relays.get(connection.relayUrl)!;

        await (store as any).reconcilePendingPayInvoiceActivities(connection);
        await jest.advanceTimersByTimeAsync(0);

        expect(connection.activity[0].status).toBe('success');
        expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        const [keypair, notification] = relay.publishNotification.mock.calls[0];
        expect(keypair).toEqual({
            walletSecret: SERVICE_PRIV,
            clientPubkey: connection.pubkey
        });
        expect(notification.notification_type).toBe('payment_sent');
        expect(notification.notification).toMatchObject({
            type: 'outgoing',
            state: 'settled',
            payment_hash: paymentHash
        });
    });

    it('does not publish while the payment is still in flight', async () => {
        const { store, connection } = await startWithPayment(
            settledPayment('IN_FLIGHT', hex64('0'))
        );
        const relay = relays.get(connection.relayUrl)!;

        await (store as any).reconcilePendingPayInvoiceActivities(connection);
        await jest.advanceTimersByTimeAsync(0);

        expect(connection.activity[0].status).toBe('pending');
        expect(relay.publishNotification).not.toHaveBeenCalled();
    });

    it('does not publish for a payment that was already settled', async () => {
        const { store, connection } = await startWithPayment(settledPayment());
        const relay = relays.get(connection.relayUrl)!;

        await (store as any).reconcilePendingPayInvoiceActivities(connection);
        await (store as any).reconcilePendingPayInvoiceActivities(connection);
        await jest.advanceTimersByTimeAsync(0);

        expect(relay.publishNotification).toHaveBeenCalledTimes(1);
    });

    describe('make_invoice and finalizePayment', () => {
        const incomingHash = hex64('b');
        const incomingInvoice = 'lnbc1notify-received';
        const PREIMAGE = hex64('7');

        const lightningInvoice = (overrides: Record<string, unknown> = {}) =>
            new Invoice({
                r_hash: Base64Utils.hexToBase64(incomingHash),
                payment_request: incomingInvoice,
                creation_date: String(Math.floor(Date.now() / 1000) - 60),
                expiry: '3600',
                value: '1000',
                ...overrides
            });

        const pendingMakeInvoice = (invoice = lightningInvoice()) => ({
            id: invoice.getPaymentRequest,
            type: 'make_invoice',
            payment_source: 'lightning',
            status: 'pending',
            satAmount: 1000,
            paymentHash: incomingHash,
            invoice,
            createdAt: new Date(Date.now() - 60_000)
        });

        async function startWithInvoice(invoice = lightningInvoice()) {
            const started = await startService([{}]);
            const connection = started.connections[0];
            connection.activity = [pendingMakeInvoice(invoice)] as any;
            return {
                ...started,
                connection,
                activity: connection.activity[0],
                relay: relays.get(connection.relayUrl)!
            };
        }

        const settleOnNode = () => {
            jest.spyOn(
                NostrConnectUtils,
                'lookupInvoicePaidFromNode'
            ).mockResolvedValue(true);
            jest.spyOn(
                NostrWalletConnectStore.prototype as any,
                'refreshLightningInvoiceFromNode'
            ).mockResolvedValue(
                lightningInvoice({
                    settled: true,
                    settle_date: String(Math.floor(Date.now() / 1000)),
                    r_preimage: Base64Utils.hexToBase64(PREIMAGE)
                })
            );
        };

        beforeEach(() => {
            jest.spyOn(
                NostrConnectUtils,
                'decodeInvoiceTags'
            ).mockResolvedValue({
                paymentRequest: invoice,
                paymentHash,
                descriptionHash: '',
                description: '',
                amount: 10000,
                expiryTime: 0,
                createdAt: 0,
                isExpired: false,
                network: 'bitcoin'
            });
        });

        // loadConnections runs on every focus of the connections list
        it('settles the stored row once when the connections reload during list_transactions', async () => {
            const { store, connection, relay } = await startWithInvoice();
            settleOnNode();
            const lookup = holdNextCall<boolean>(
                NostrConnectUtils.lookupInvoicePaidFromNode as jest.Mock
            );
            await store.saveConnections();

            const listing = (store as any).handleListTransactions(
                connection,
                {}
            );
            await lookup.entered;
            await store.loadConnections();
            const [reloaded] = store.connections;
            expect(reloaded).toBe(connection);
            lookup.release(true);
            const first = await listing;

            expect(first.result.transactions[0].state).toBe('settled');
            expect(reloaded.activity[0].status).toBe('success');
            await jest.advanceTimersByTimeAsync(1000);
            expect(persistedConnections()[0].activity[0].status).toBe(
                'success'
            );

            const second = await (store as any).handleListTransactions(
                reloaded,
                {}
            );
            await jest.advanceTimersByTimeAsync(0);

            expect(second.result.transactions[0].state).toBe('settled');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('answers lookup_invoice from the stored row when the connections reload during the check', async () => {
            const { store, connection, activity, relay } =
                await startWithInvoice();
            settleOnNode();
            const lookup = holdNextCall<boolean>(
                NostrConnectUtils.lookupInvoicePaidFromNode as jest.Mock
            );
            await store.saveConnections();

            const response = (store as any).handleLookupInvoice(connection, {
                invoice: activity.id
            });
            await lookup.entered;
            await store.loadConnections();
            const [reloaded] = store.connections;
            lookup.release(true);

            expect((await response).result.state).toBe('settled');
            expect(reloaded.activity[0].status).toBe('success');
            await jest.advanceTimersByTimeAsync(0);
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('settles the stored row once when the connections reload during getActivities', async () => {
            const { store, connection, relay } = await startWithInvoice();
            settleOnNode();
            const lookup = holdNextCall<boolean>(
                NostrConnectUtils.lookupInvoicePaidFromNode as jest.Mock
            );
            await store.saveConnections();

            const activities = store.getActivities(connection.id);
            await lookup.entered;
            await store.loadConnections();
            const [reloaded] = store.connections;
            expect(reloaded).toBe(connection);
            lookup.release(true);
            await activities;
            await jest.advanceTimersByTimeAsync(1000);

            expect(reloaded.activity[0].status).toBe('success');
            expect(persistedConnections()[0].activity[0].status).toBe(
                'success'
            );
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('publishes payment_received when a pending invoice settles', async () => {
            const { store, connection, activity, relay } =
                await startWithInvoice();
            settleOnNode();

            await (store as any).reconcilePendingLightningMakeInvoice(
                connection,
                activity
            );
            await jest.advanceTimersByTimeAsync(0);

            expect(activity.status).toBe('success');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            const [, notification] = relay.publishNotification.mock.calls[0];
            expect(notification.notification_type).toBe('payment_received');
            expect(notification.notification).toMatchObject({
                type: 'incoming',
                state: 'settled',
                payment_hash: incomingHash,
                preimage: PREIMAGE
            });
        });

        it('publishes nothing while the invoice is still open', async () => {
            const { store, connection, activity, relay } =
                await startWithInvoice();
            jest.spyOn(
                NostrConnectUtils,
                'lookupInvoicePaidFromNode'
            ).mockResolvedValue(false);

            await (store as any).reconcilePendingLightningMakeInvoice(
                connection,
                activity
            );
            await jest.advanceTimersByTimeAsync(0);

            expect(activity.status).toBe('pending');
            expect(relay.publishNotification).not.toHaveBeenCalled();
        });

        it('publishes nothing when the invoice expired', async () => {
            const { store, connection, activity, relay } =
                await startWithInvoice(
                    lightningInvoice({
                        payment_request:
                            'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr'
                    })
                );
            jest.spyOn(
                NostrConnectUtils,
                'lookupInvoicePaidFromNode'
            ).mockResolvedValue(false);

            await (store as any).reconcilePendingLightningMakeInvoice(
                connection,
                activity
            );
            await jest.advanceTimersByTimeAsync(0);

            expect(activity.status).toBe('expired');
            expect(relay.publishNotification).not.toHaveBeenCalled();
        });

        describe('when the connections are reloaded during the node lookup', () => {
            // Settles the pending invoice on the node, holding the node
            // lookup so the connections can be reloaded during it, as the
            // connections list and edit screens do on focus
            const settleDuringReload = async (
                run: (store: any, connection: NWCConnection) => Promise<unknown>
            ) => {
                const started = await startWithInvoice();
                const { store, connection } = started;
                await store.saveConnections();
                settleOnNode();
                const lookup = holdNextCall<boolean>(
                    NostrConnectUtils.lookupInvoicePaidFromNode as jest.Mock
                );
                const running = run(store, connection);
                await lookup.entered;
                await store.loadConnections();
                const [reloaded] = store.connections;
                lookup.release(true);
                const result = await running;
                await jest.advanceTimersByTimeAsync(0);
                return { ...started, reloaded, result };
            };

            it('keeps the settlement from getActivities and publishes payment_received once', async () => {
                const { store, connection, reloaded, relay, result } =
                    await settleDuringReload((store, connection) =>
                        store.getActivities(connection.id)
                    );

                expect(reloaded).toBe(connection);
                expect(reloaded.activity[0].status).toBe('success');
                // the rows the Activity screen shows
                expect((result as any).activity[0].status).toBe('success');

                await store.getActivities(connection.id);
                await jest.advanceTimersByTimeAsync(1000);

                expect(relay.publishNotification).toHaveBeenCalledTimes(1);
                expect(persistedConnections()[0].activity[0].status).toBe(
                    'success'
                );
            });

            it('keeps the settlement from lookup_invoice and publishes payment_received once', async () => {
                const { store, connection, reloaded, relay, result } =
                    await settleDuringReload((store, connection) =>
                        store.handleLookupInvoice(connection, {
                            invoice: incomingInvoice
                        })
                    );

                expect((result as any).result.state).toBe('settled');
                expect(reloaded.activity[0].status).toBe('success');

                await (store as any).handleLookupInvoice(connection, {
                    invoice: incomingInvoice
                });
                await jest.advanceTimersByTimeAsync(1000);

                expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            });
        });

        it('publishes payment_received when opening an invoice that was paid', async () => {
            const { store, activity, relay } = await startWithInvoice();
            settleOnNode();

            await store.refreshActivityInvoiceForNavigation(activity);
            await store.refreshActivityInvoiceForNavigation(activity);
            await jest.advanceTimersByTimeAsync(0);

            expect(activity.status).toBe('success');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('publishes payment_received once for overlapping reconciles', async () => {
            const { store, connection, activity, relay } =
                await startWithInvoice();
            settleOnNode();

            await Promise.all([
                (store as any).reconcilePendingLightningMakeInvoice(
                    connection,
                    activity
                ),
                (store as any).reconcilePendingLightningMakeInvoice(
                    connection,
                    activity
                )
            ]);
            await jest.advanceTimersByTimeAsync(0);

            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('publishes payment_received once when the activity screen loads alongside two lookup_invoice calls', async () => {
            const { store, connection, relay } = await startWithInvoice();
            settleOnNode();

            await Promise.all([
                store.getActivities(connection.id),
                (store as any).handleLookupInvoice(connection, {
                    payment_hash: incomingHash
                }),
                (store as any).handleLookupInvoice(connection, {
                    payment_hash: incomingHash
                })
            ]);
            await jest.advanceTimersByTimeAsync(0);

            expect(connection.activity[0].status).toBe('success');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('publishes payment_received once when list_transactions settles an invoice', async () => {
            const { store, connection, relay } = await startWithInvoice();
            settleOnNode();

            const response = await (store as any).handleListTransactions(
                connection,
                {}
            );
            await jest.advanceTimersByTimeAsync(0);

            expect(response.result.transactions[0].state).toBe('settled');
            expect(connection.activity[0].status).toBe('success');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            const [, notification] = relay.publishNotification.mock.calls[0];
            expect(notification.notification_type).toBe('payment_received');
        });

        it('publishes payment_received once when list_transactions and the activity screen settle the same invoice together', async () => {
            const { store, connection, relay } = await startWithInvoice();
            settleOnNode();

            await Promise.all([
                (store as any).handleListTransactions(connection, {}),
                store.getActivities(connection.id),
                (store as any).handleListTransactions(connection, {})
            ]);
            await jest.advanceTimersByTimeAsync(0);

            expect(connection.activity[0].status).toBe('success');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('answers lookup_invoice on a pending pay_invoice from the stored row when the connections reload during the check', async () => {
            const payment = settledPayment();
            let release: (value: any) => void = () => {};
            const gate = new Promise((resolve) => (release = resolve));
            const started = await startService([{ maxAmountSats: 100000 }], {
                paymentsStore: {
                    payments: [payment],
                    getPayments: jest.fn(() => gate)
                }
            });
            const { store } = started;
            const connection = started.connections[0];
            connection.activity = [pendingPayInvoice()] as any;
            await store.saveConnections();

            const response = (store as any).handleLookupInvoice(connection, {
                payment_hash: paymentHash
            });
            await jest.advanceTimersByTimeAsync(0);
            await store.loadConnections();
            const [reloaded] = store.connections;
            expect(reloaded).toBe(connection);
            release([payment]);

            const answer = await response;
            expect(answer.error).toBeUndefined();
            expect(answer.result.state).toBe('settled');
            expect(answer.result.preimage).toBe(hex64('9'));
            expect(reloaded.activity[0].status).toBe('success');
        });

        it('publishes payment_sent once and debits once when finalizePayment lands during a reconcile', async () => {
            const payment = settledPayment();
            let release: (value: any) => void = () => {};
            const gate = new Promise((resolve) => (release = resolve));
            const started = await startService([{ maxAmountSats: 100000 }], {
                paymentsStore: {
                    payments: [payment],
                    getPayments: jest.fn(() => gate)
                }
            });
            const connection = started.connections[0];
            connection.activity = [pendingPayInvoice()] as any;
            const relay = relays.get(connection.relayUrl)!;

            const reconcile = (
                started.store as any
            ).reconcilePendingPayInvoiceActivities(connection);
            await (started.store as any).finalizePayment({
                rawInvoice: invoice,
                type: 'pay_invoice',
                payment_source: 'lightning',
                decoded: payment,
                connection,
                amountSats: 10000,
                feeSats: 50,
                paymentHash
            });
            release([payment]);
            await reconcile;
            await jest.advanceTimersByTimeAsync(0);

            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            expect(connection.totalSpendSats).toBe(10050);
        });

        it('keeps a settled invoice settled when an expiry check resolves after it', async () => {
            const { store, connection, activity, relay } =
                await startWithInvoice(
                    lightningInvoice({
                        payment_request:
                            'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr'
                    })
                );
            let release: (v: boolean) => void = () => {};
            jest.spyOn(
                NostrConnectUtils,
                'lookupInvoicePaidFromNode'
            ).mockReturnValue(new Promise((r) => (release = r)));

            const reconcile = (
                store as any
            ).reconcilePendingLightningMakeInvoice(connection, activity);
            (store as any).settleMakeInvoice(connection, activity, () => {
                activity.status = 'success';
            });
            release(false);
            await reconcile;
            await jest.advanceTimersByTimeAsync(0);

            expect(activity.status).toBe('success');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        describe('Cashu invoices', () => {
            const MINT = 'https://mint.example';
            const cashuRequest = 'lnbc1notify-cashu';

            const cashuInvoice = (paid = false) =>
                new CashuInvoice({
                    quote: 'quote-1',
                    request: cashuRequest,
                    state: paid ? 'PAID' : 'UNPAID',
                    paid,
                    mintUrl: MINT,
                    expiry: Math.floor(Date.now() / 1000) + 3600
                } as any);

            async function startWithCashuInvoice() {
                const cashuStore = new CashuStore(
                    {
                        implementation: 'lnd',
                        lndDir: 'node1',
                        settings: {}
                    } as any,
                    {} as any,
                    {} as any,
                    {} as any
                );
                cashuStore.mintUrls = [MINT];
                cashuStore.selectedMintUrl = MINT;
                cashuStore.cashuWallets = {
                    [MINT]: {
                        walletId: MINT,
                        pubkey: '',
                        errorConnecting: false
                    }
                } as any;
                cashuStore.invoices = [];
                const started = await startService([{}], { cashuStore });
                started.store.cashuEnabled = true;
                const connection = started.connections[0];
                connection.activity = [
                    {
                        id: cashuRequest,
                        type: 'make_invoice',
                        payment_source: 'cashu',
                        status: 'pending',
                        satAmount: 1000,
                        invoice: cashuInvoice(),
                        createdAt: new Date(Date.now() - 60_000)
                    }
                ] as any;
                return {
                    ...started,
                    cashuStore,
                    connection,
                    activity: connection.activity[0],
                    relay: relays.get(connection.relayUrl)!
                };
            }

            // loadConnections runs on every focus of the connections list
            it('settles the stored row once when the connections reload during list_transactions', async () => {
                const { store, cashuStore, connection, relay } =
                    await startWithCashuInvoice();
                const check = jest.spyOn(cashuStore, 'checkInvoicePaid');
                const mint = holdNextCall<any>(check as unknown as jest.Mock);
                await store.saveConnections();

                const listing = (store as any).handleListTransactions(
                    connection,
                    {}
                );
                await mint.entered;
                await store.loadConnections();
                const [reloaded] = store.connections;
                expect(reloaded).toBe(connection);
                mint.release({
                    isPaid: true,
                    amtSat: '1000',
                    updatedInvoice: cashuInvoice(true)
                });
                const first = await listing;

                expect(first.result.transactions[0].state).toBe('settled');
                expect(reloaded.activity[0].status).toBe('success');
                await jest.advanceTimersByTimeAsync(1000);
                expect(persistedConnections()[0].activity[0].status).toBe(
                    'success'
                );

                const second = await (store as any).handleListTransactions(
                    reloaded,
                    {}
                );
                await jest.advanceTimersByTimeAsync(0);

                expect(second.result.transactions[0].state).toBe('settled');
                expect(check).toHaveBeenCalledTimes(1);
                expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            });

            it('publishes payment_received once when a pending Cashu invoice settles', async () => {
                const { store, cashuStore, connection, activity, relay } =
                    await startWithCashuInvoice();
                jest.spyOn(cashuStore, 'checkInvoicePaid').mockResolvedValue({
                    isPaid: true,
                    amtSat: '1000',
                    updatedInvoice: cashuInvoice(true)
                } as any);

                await Promise.all([
                    (store as any).reconcilePendingCashuMakeInvoice(
                        connection,
                        activity
                    ),
                    (store as any).reconcilePendingCashuMakeInvoice(
                        connection,
                        activity
                    )
                ]);
                await jest.advanceTimersByTimeAsync(0);

                expect(activity.status).toBe('success');
                expect(relay.publishNotification).toHaveBeenCalledTimes(1);
                expect(relay.publishNotification).toHaveBeenCalledWith(
                    expect.anything(),
                    expect.objectContaining({
                        notification_type: 'payment_received',
                        notification: expect.objectContaining({
                            type: 'incoming',
                            state: 'settled'
                        })
                    })
                );
            });

            it('stores the paid invoice on a settled activity that still holds the unpaid one, without notifying', async () => {
                const { store, cashuStore, activity, relay } =
                    await startWithCashuInvoice();
                activity.status = 'success';
                cashuStore.invoices = [cashuInvoice(true)];

                const returned =
                    await store.refreshActivityInvoiceForNavigation(activity);
                await jest.advanceTimersByTimeAsync(0);

                expect((returned as CashuInvoice).isPaid).toBe(true);
                expect((activity.invoice as CashuInvoice).isPaid).toBe(true);
                expect(relay.publishNotification).not.toHaveBeenCalled();
            });

            it('keeps a settled Cashu invoice settled when an expiry check resolves after it', async () => {
                const { store, cashuStore, connection, activity, relay } =
                    await startWithCashuInvoice();
                // expiry is read from the decoded BOLT11, so this needs a
                // real expired invoice (the BOLT11 spec example, 2017)
                activity.invoice = new CashuInvoice({
                    quote: 'quote-1',
                    request:
                        'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp',
                    state: 'UNPAID',
                    paid: false,
                    mintUrl: MINT,
                    expiry: 1496314718
                } as any);
                let release: (v: any) => void = () => {};
                jest.spyOn(cashuStore, 'checkInvoicePaid').mockReturnValue(
                    new Promise((r) => (release = r)) as any
                );

                const reconcile = (
                    store as any
                ).reconcilePendingCashuMakeInvoice(connection, activity);
                (store as any).settleMakeInvoice(connection, activity, () => {
                    activity.status = 'success';
                });
                release({ isPaid: false });
                await reconcile;
                await jest.advanceTimersByTimeAsync(0);

                expect(activity.status).toBe('success');
                expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            });

            it('publishes nothing while a Cashu invoice is still unpaid', async () => {
                const { store, cashuStore, connection, activity, relay } =
                    await startWithCashuInvoice();
                jest.spyOn(cashuStore, 'checkInvoicePaid').mockResolvedValue({
                    isPaid: false
                } as any);

                await (store as any).reconcilePendingCashuMakeInvoice(
                    connection,
                    activity
                );
                await jest.advanceTimersByTimeAsync(0);

                expect(activity.status).toBe('pending');
                expect(relay.publishNotification).not.toHaveBeenCalled();
            });

            it('publishes payment_received once when opening a paid Cashu invoice', async () => {
                const { store, cashuStore, activity, relay } =
                    await startWithCashuInvoice();
                cashuStore.invoices = [cashuInvoice(true)];

                await store.refreshActivityInvoiceForNavigation(activity);
                await store.refreshActivityInvoiceForNavigation(activity);
                await jest.advanceTimersByTimeAsync(0);

                expect(activity.status).toBe('success');
                expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            });
        });

        it('publishes payment_sent once when finalizePayment follows a reconcile of the same payment', async () => {
            const payment = settledPayment();
            const { store, connection } = await startWithPayment(payment);
            const relay = relays.get(connection.relayUrl)!;

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );
            await (store as any).finalizePayment({
                rawInvoice: invoice,
                type: 'pay_invoice',
                payment_source: 'lightning',
                decoded: payment,
                connection,
                amountSats: 10000,
                feeSats: 50,
                paymentHash
            });
            await jest.advanceTimersByTimeAsync(0);

            expect(connection.activity[0].status).toBe('success');
            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        });

        it('publishes payment_sent when finalizePayment records a new payment', async () => {
            const { store, connections } = await startService([
                { maxAmountSats: 10000 }
            ]);
            const connection = connections[0];
            const relay = relays.get(connection.relayUrl)!;

            await (store as any).finalizePayment({
                rawInvoice: invoice,
                type: 'pay_invoice',
                payment_source: 'lightning',
                decoded: settledPayment(),
                connection,
                amountSats: 10000,
                feeSats: 50,
                paymentHash
            });
            await jest.advanceTimersByTimeAsync(0);

            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            expect(relay.publishNotification.mock.calls[0][1]).toMatchObject({
                notification_type: 'payment_sent'
            });
        });

        it('publishes the pay_invoice row when a make_invoice row has the same id', async () => {
            const { store, connections } = await startService([
                { maxAmountSats: 10000 }
            ]);
            const connection = connections[0];
            const relay = relays.get(connection.relayUrl)!;
            connection.activity = [
                {
                    id: invoice,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 10000,
                    paymentHash,
                    createdAt: new Date()
                }
            ] as any;

            await (store as any).finalizePayment({
                rawInvoice: invoice,
                type: 'pay_invoice',
                payment_source: 'lightning',
                decoded: settledPayment(),
                connection,
                amountSats: 10000,
                feeSats: 50,
                paymentHash
            });
            await jest.advanceTimersByTimeAsync(0);

            expect(relay.publishNotification).toHaveBeenCalledTimes(1);
            expect(relay.publishNotification.mock.calls[0][1]).toMatchObject({
                notification_type: 'payment_sent',
                notification: { type: 'outgoing', fees_paid: 50000 }
            });
        });
    });

    it('does not publish for a zero-amount activity', async () => {
        const { store, connection } = await startWithPayment(settledPayment());
        const relay = relays.get(connection.relayUrl)!;
        connection.activity[0].satAmount = 0;

        await (store as any).notifyConnection(
            connection,
            'payment_sent',
            connection.activity[0]
        );

        expect(relay.publishNotification).not.toHaveBeenCalled();
    });

    it('only warns when the relay service or wallet keys are missing', async () => {
        const { store, connection } = await startWithPayment(settledPayment());
        const relay = relays.get(connection.relayUrl)!;
        const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});

        (store as any).nwcWalletServices.delete(connection.relayUrl);
        await (store as any).notifyConnection(
            connection,
            'payment_sent',
            connection.activity[0]
        );
        expect(warn).toHaveBeenCalledTimes(1);

        (store as any).nwcWalletServices.set(connection.relayUrl, relay);
        (store as any).walletServiceKeys = null;
        await (store as any).notifyConnection(
            connection,
            'payment_sent',
            connection.activity[0]
        );

        expect(warn).toHaveBeenCalledTimes(2);
        expect(relay.publishNotification).not.toHaveBeenCalled();
    });

    it('keeps the payment state when publishing the notification fails', async () => {
        const { store, connection } = await startWithPayment(settledPayment());
        const relay = relays.get(connection.relayUrl)!;
        relay.publishNotification.mockRejectedValue(new Error('no relay'));
        const consoleError = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});

        await (store as any).reconcilePendingPayInvoiceActivities(connection);
        await jest.advanceTimersByTimeAsync(0);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(relay.publishNotification).toHaveBeenCalledTimes(1);
        // logged once, by notifyConnection
        expect(consoleError).toHaveBeenCalledTimes(1);
    });
});

describe('NostrWalletConnectStore request event replay guard', () => {
    // A 64-hex event id; the first 16 characters are the part kept
    const eventId = (n: number | string) =>
        `${(typeof n === 'number' ? n.toString(16) : n).padStart(
            16,
            '0'
        )}${'a'.repeat(48)}`;
    const keyOf = (id: string) => id.slice(0, 16);

    const storedEventIds = (id = 'conn-1'): string[] | undefined =>
        JSON.parse(storedItems.get(NWC_PROCESSED_EVENTS_KEY) ?? '{}')[id];
    const seedEventIds = (ids: Record<string, string[]>) =>
        storedItems.set(NWC_PROCESSED_EVENTS_KEY, JSON.stringify(ids));

    it('claims an unseen event id and skips it when it is delivered again', async () => {
        const {
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);

        expect(await client.recordEvent(eventId(1))).toBeUndefined();
        expect(await client.recordEvent(eventId(1))).toBe('ALREADY_PROCESSED');
        expect(await client.recordEvent(eventId(2))).toBeUndefined();
        expect(storedEventIds()).toEqual([
            keyOf(eventId(1)),
            keyOf(eventId(2))
        ]);
    });

    it('saves only the first 16 characters of the id, before the request can run', async () => {
        const {
            connections: [connection]
        } = await startService();

        await clientFor(connection).recordEvent(eventId(1));

        expect(storedEventIds()).toEqual([keyOf(eventId(1))]);
        expect(storedEventIds()![0]).toHaveLength(16);
    });

    it('does not put the ids in the stored connections', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();

        await clientFor(connection).recordEvent(eventId(1));
        await store.saveConnections();

        expect(storedItems.get(NWC_CONNECTIONS_KEY)).not.toContain(
            keyOf(eventId(1))
        );
    });

    it('skips ids processed before a restart', async () => {
        seedEventIds({ 'conn-1': [keyOf(eventId(7))] });
        const {
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);

        expect(await client.recordEvent(eventId(7))).toBe('ALREADY_PROCESSED');
        expect(await client.recordEvent(eventId(8))).toBeUndefined();
    });

    it('keeps one list per connection', async () => {
        const {
            connections: [first, second]
        } = await startService([{}, {}]);

        await clientFor(first).recordEvent(eventId(1));

        expect(await clientFor(second).recordEvent(eventId(1))).toBeUndefined();
        expect(storedEventIds('conn-1')).toEqual([keyOf(eventId(1))]);
        expect(storedEventIds('conn-2')).toEqual([keyOf(eventId(1))]);
    });

    it('drops the oldest ids once the list is full', async () => {
        seedEventIds({
            'conn-1': Array.from({ length: 2000 }, (_, i) => keyOf(eventId(i)))
        });
        const {
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);

        await client.recordEvent(eventId(5000));

        expect(storedEventIds()).toHaveLength(2000);
        expect(storedEventIds()![0]).toBe(keyOf(eventId(1)));
        expect(storedEventIds()![1999]).toBe(keyOf(eventId(5000)));
        expect(await client.recordEvent(eventId(0))).toBeUndefined();
    });

    it('forgets the ids of a connection that no longer exists', async () => {
        seedEventIds({
            'conn-1': [keyOf(eventId(1))],
            deleted: [keyOf(eventId(2))]
        });

        await startService();
        await jest.advanceTimersByTimeAsync(0);

        expect(storedEventIds('deleted')).toBeUndefined();
        expect(storedEventIds('conn-1')).toEqual([keyOf(eventId(1))]);
    });

    it("keeps another wallet's ids when the connections are loaded", async () => {
        seedEventIds({
            'conn-1': [keyOf(eventId(1))],
            'conn-2': [keyOf(eventId(2))]
        });

        // conn-2 belongs to another wallet, so it is not loaded into the
        // store, but its ids must outlive every load of the current wallet
        const {
            store,
            connections: [connection]
        } = await startService([{}, { nodePubkey: 'another-node-pubkey' }]);
        await store.loadConnections();
        await jest.advanceTimersByTimeAsync(0);

        expect(store.connections.map((c) => c.id)).toEqual(['conn-1']);
        expect(storedEventIds('conn-2')).toEqual([keyOf(eventId(2))]);
        expect(storedEventIds('conn-1')).toEqual([keyOf(eventId(1))]);
        expect(await clientFor(connection).recordEvent(eventId(1))).toBe(
            'ALREADY_PROCESSED'
        );
        // the other wallet's list is still there once the wallet is current
        await store.saveConnections();
        expect(storedEventIds('conn-2')).toEqual([keyOf(eventId(2))]);
    });

    it('loads the ids again after a failed read', async () => {
        const read = (Storage.getItem as jest.Mock).getMockImplementation()!;
        let failing = true;
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) => {
                if (failing && key === NWC_PROCESSED_EVENTS_KEY) {
                    throw new Error('keychain read failed');
                }
                return read(key);
            }
        );
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        seedEventIds({ 'conn-1': [keyOf(eventId(7))] });
        const {
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);

        // the ids cannot be read, so the request is skipped
        expect(await client.recordEvent(eventId(1))).toBe('ALREADY_PROCESSED');

        // the read works again: the stored ids load and the request runs
        failing = false;
        expect(await client.recordEvent(eventId(1))).toBeUndefined();
        expect(await client.recordEvent(eventId(7))).toBe('ALREADY_PROCESSED');
        expect(storedEventIds()).toEqual([
            keyOf(eventId(7)),
            keyOf(eventId(1))
        ]);
    });

    it('removes the ids with the rest of the connection data', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        await clientFor(connection).recordEvent(eventId(1));

        await store.deleteAllConnectionData();

        expect(storedItems.has(NWC_PROCESSED_EVENTS_KEY)).toBe(false);
    });

    it('does not write the ids of deleted connections back after a data wipe', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        await clientFor(connection).recordEvent(eventId(1));

        await store.deleteAllConnectionData();
        const next = addConnection(store, {
            id: 'conn-2',
            pubkey: hex64('b')
        });
        await (store as any).recordNwcRequestEvent(next, eventId(2));

        expect(storedEventIds('conn-1')).toBeUndefined();
        expect(storedEventIds('conn-2')).toEqual([keyOf(eventId(2))]);
        expect(
            Object.keys(
                JSON.parse(storedItems.get(NWC_PROCESSED_EVENTS_KEY) ?? '{}')
            )
        ).toEqual(['conn-2', 'marks']);
        expect(storedMarks()).toEqual({});
    });

    it('skips the request when the id cannot be saved, then lets a later delivery run', async () => {
        const {
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        failWrites(NWC_PROCESSED_EVENTS_KEY, { once: true });

        expect(await client.recordEvent(eventId(1))).toBe('ALREADY_PROCESSED');
        expect(await client.recordEvent(eventId(1))).toBeUndefined();
        expect(storedEventIds()).toEqual([keyOf(eventId(1))]);
    });

    it('keeps an id claimed meanwhile when another id cannot be saved', async () => {
        const {
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
        const write = holdNextWrite(NWC_PROCESSED_EVENTS_KEY);
        failWrites(NWC_PROCESSED_EVENTS_KEY, { once: true });

        const first = client.recordEvent(eventId(1));
        await write.entered;
        // claimed on another subscription while the first is being saved
        const second = client.recordEvent(eventId(2));
        await jest.advanceTimersByTimeAsync(0);
        write.release(undefined);

        expect(await first).toBe('ALREADY_PROCESSED');
        expect(await second).toBeUndefined();
        expect(storedEventIds()).toEqual([keyOf(eventId(2))]);
        expect(await client.recordEvent(eventId(2))).toBe('ALREADY_PROCESSED');
        expect(await client.recordEvent(eventId(1))).toBeUndefined();
    });

    it('queues one write for the claims made while another is running', async () => {
        const {
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const write = holdNextWrite(NWC_PROCESSED_EVENTS_KEY);
        (Storage.setItem as jest.Mock).mockClear();

        const first = client.recordEvent(eventId(1));
        await write.entered;
        const burst = [2, 3, 4, 5, 6].map((i) =>
            Promise.resolve(client.recordEvent(eventId(i)))
        );
        await jest.advanceTimersByTimeAsync(0);
        write.release(undefined);

        expect(await first).toBeUndefined();
        expect(await Promise.all(burst)).toEqual([
            undefined,
            undefined,
            undefined,
            undefined,
            undefined
        ]);
        // the running write and one for the five claims behind it
        const writes = (Storage.setItem as jest.Mock).mock.calls.filter(
            ([key]) => key === NWC_PROCESSED_EVENTS_KEY
        );
        expect(writes).toHaveLength(2);
        expect(storedEventIds()).toEqual(
            [1, 2, 3, 4, 5, 6].map((i) => keyOf(eventId(i)))
        );
    });

    it('keeps an id when the connections are loaded while it is being saved', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const client = clientFor(connection);
        const write = holdNextWrite(NWC_PROCESSED_EVENTS_KEY);

        const first = client.recordEvent(eventId(1));
        await write.entered;
        await store.loadConnections();
        write.release(undefined);

        expect(await first).toBeUndefined();
        expect(await client.recordEvent(eventId(1))).toBe('ALREADY_PROCESSED');
        await client.recordEvent(eventId(2));
        expect(storedEventIds()).toEqual([
            keyOf(eventId(1)),
            keyOf(eventId(2))
        ]);
    });

    // The tests above call recordEvent directly. This one lets the real SDK
    // call it, to show it does so before the handler and for every
    // subscribe() call, which has its own queue.
    it('runs a request once when the SDK delivers the same signed event on two subscriptions', async () => {
        const sdk = jest.requireActual('@getalby/sdk');
        const nostrTools = jest.requireActual('nostr-tools');
        const { hexToBytes } = jest.requireActual('@noble/hashes/utils.js');
        const clientSecret = hex64('4');
        const clientPubkey = nostrTools.getPublicKey(hexToBytes(clientSecret));
        const {
            connections: [connection]
        } = await startService([{ pubkey: clientPubkey }]);
        const getBalance = jest.fn().mockResolvedValue({
            result: { balance: 1000 },
            error: undefined
        });
        const handler = {
            recordEvent: clientFor(connection).recordEvent,
            getBalance
        };

        const service = new sdk.NWCWalletService({ relayUrls: [OLD_RELAY] });
        const onevents: ((event: unknown) => Promise<void>)[] = [];
        service.pool = {
            subscribe: jest.fn((_relays, _filter, params) => {
                onevents.push(params.onevent);
                return { close: jest.fn() };
            })
        };
        service._checkConnected = jest.fn().mockResolvedValue(undefined);
        service._publishWithRetry = jest.fn().mockResolvedValue(true);
        const keypair = new sdk.NWCWalletServiceKeyPair(
            hex64('3'),
            clientPubkey
        );
        const event = nostrTools.finalizeEvent(
            {
                kind: 23194,
                created_at: Math.floor(Date.now() / 1000),
                tags: [['p', keypair.walletPubkey]],
                content: await service.encrypt(
                    keypair,
                    JSON.stringify({ method: 'get_balance', params: {} }),
                    'nip04'
                )
            },
            hexToBytes(clientSecret)
        );

        await service.subscribe(keypair, handler);
        await service.subscribe(keypair, handler);
        await onevents[0](event);
        await onevents[1](event);
        await onevents[0](event);

        expect(getBalance).toHaveBeenCalledTimes(1);
        expect(storedEventIds()).toEqual([keyOf(event.id)]);
    });

    describe('pay_invoice retried with a new event', () => {
        const invoice = 'lnbc1already-paid';
        const paymentHash = hex64('c');
        const preimage = hex64('9');
        const invoiceTags = {
            paymentRequest: invoice,
            paymentHash,
            descriptionHash: '',
            description: '',
            amount: 5000,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        };

        beforeEach(() => {
            (BackendUtils.decodePaymentRequest as jest.Mock).mockResolvedValue({
                timestamp: String(Math.floor(Date.now() / 1000) - 60),
                expiry: '3600'
            });
            jest.spyOn(
                NostrConnectUtils,
                'decodeInvoiceTags'
            ).mockResolvedValue(invoiceTags);
            jest.spyOn(
                NostrConnectUtils,
                'resolvePayInvoiceAmount'
            ).mockResolvedValue({ amountSats: 5000, zeroAmountInvoice: false });
        });

        const payment = () =>
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 5000,
                fee_sat: '3',
                payment_preimage: preimage
            });

        const payCollaborators = (payments: Payment[] = []) => ({
            transactionsStore: {
                reset: jest.fn(),
                sendPaymentSilently: jest.fn().mockResolvedValue({}),
                getPaymentOutcome: jest.fn().mockReturnValue({}),
                loading: false
            },
            paymentsStore: {
                payments,
                getPayments: jest.fn().mockResolvedValue(payments)
            }
        });

        const activity = (status: string, overrides: object = {}) => ({
            id: invoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status,
            satAmount: 5000,
            fees_paid: 3,
            paymentHash,
            ...overrides
        });

        it('returns the preimage of an invoice it paid, also after the connections are loaded again', async () => {
            // the node lists the payment only once this connection sent it;
            // listed before, it would be refused as paid elsewhere
            const collaborators = payCollaborators();
            collaborators.transactionsStore.sendPaymentSilently.mockImplementation(
                async () => {
                    collaborators.paymentsStore.payments.push(payment());
                    return {};
                }
            );
            const {
                store,
                transactionsStore,
                connections: [connection]
            } = await startService(
                [{ permissions: ['pay_invoice'], maxAmountSats: 100000 }],
                collaborators
            );
            const client = clientFor(connection);

            const first = await client.payInvoice({ invoice });
            expect(first.result?.preimage).toBe(preimage);

            // what a restart does: the row comes back from storage
            await store.saveConnections();
            await store.loadConnections();
            const retry = await client.payInvoice({ invoice });

            expect(retry).toEqual({
                result: { preimage, fees_paid: 3000 },
                error: undefined
            });
            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
        });

        it('returns the preimage of a paid Cashu invoice after the connections are loaded again', async () => {
            const cashuPayment = new CashuPayment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 5000,
                fee_sat: '3',
                payment_preimage: preimage
            } as any);
            const payLnInvoiceFromEcash = jest.fn();
            const {
                store,
                connections: [connection]
            } = await startService(
                [
                    {
                        permissions: ['pay_invoice'],
                        maxAmountSats: 100000,
                        activity: [
                            activity('success', {
                                payment_source: 'cashu',
                                payment: cashuPayment
                            })
                        ]
                    }
                ],
                {
                    cashuStore: {
                        selectedMintUrl: 'https://mint.example',
                        isProperlyConfigured: () => true,
                        getPayReq: jest.fn(),
                        payLnInvoiceFromEcash
                    }
                }
            );
            store.cashuEnabled = true;
            const client = clientFor(connection);

            // what a restart does: the row comes back from storage
            await store.saveConnections();
            await store.loadConnections();
            const retry = await client.payInvoice({ invoice });

            expect(retry).toEqual({
                result: { preimage, fees_paid: 3000 },
                error: undefined
            });
            expect(payLnInvoiceFromEcash).not.toHaveBeenCalled();
        });

        it('reports no fee for a paid Cashu invoice whose fee the mint did not say, after the connections are loaded again', async () => {
            const cashuPayment = new CashuPayment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 5000,
                fee_msat: 4000,
                fee_unknown: true,
                payment_preimage: preimage
            } as any);
            const payLnInvoiceFromEcash = jest.fn();
            const {
                store,
                connections: [connection]
            } = await startService(
                [
                    {
                        permissions: ['pay_invoice'],
                        maxAmountSats: 100000,
                        activity: [
                            activity('success', {
                                payment_source: 'cashu',
                                payment: cashuPayment,
                                fees_paid: 0
                            })
                        ]
                    }
                ],
                {
                    cashuStore: {
                        selectedMintUrl: 'https://mint.example',
                        isProperlyConfigured: () => true,
                        getPayReq: jest.fn(),
                        payLnInvoiceFromEcash
                    }
                }
            );
            store.cashuEnabled = true;
            const client = clientFor(connection);

            await store.saveConnections();
            await store.loadConnections();
            const retry = await client.payInvoice({ invoice });

            expect(retry).toEqual({
                result: { preimage, fees_paid: 0 },
                error: undefined
            });
            expect(payLnInvoiceFromEcash).not.toHaveBeenCalled();
        });

        it('leaves a paid invoice whose preimage is unknown to the pay handler', async () => {
            const {
                transactionsStore,
                connections: [connection]
            } = await startService(
                [
                    {
                        permissions: ['pay_invoice'],
                        maxAmountSats: 100000,
                        activity: [activity('success')]
                    }
                ],
                payCollaborators()
            );

            await clientFor(connection).payInvoice({ invoice });

            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
        });

        it('pays again when the stored preimage is all zeros, also after the connections are loaded again', async () => {
            const zeros = '0'.repeat(64);
            const collaborators = payCollaborators();
            collaborators.transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_preimage: zeros,
                error: true,
                status: 'FAILED',
                isIncomplete: true
            });
            const {
                store,
                transactionsStore,
                connections: [connection]
            } = await startService(
                [{ permissions: ['pay_invoice'], maxAmountSats: 100000 }],
                collaborators
            );
            const client = clientFor(connection);

            await client.payInvoice({ invoice });
            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );

            // what a restart does: the row comes back from storage
            await store.saveConnections();
            await store.loadConnections();
            await client.payInvoice({ invoice });

            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                2
            );
        });

        it('pays again when the earlier attempt failed', async () => {
            const {
                transactionsStore,
                connections: [connection]
            } = await startService(
                [
                    {
                        permissions: ['pay_invoice'],
                        maxAmountSats: 100000,
                        activity: [activity('failed')]
                    }
                ],
                payCollaborators()
            );

            await clientFor(connection).payInvoice({ invoice });

            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
        });

        it('leaves an undecodable invoice to the pay handler', async () => {
            jest.spyOn(
                NostrConnectUtils,
                'decodeInvoiceTags'
            ).mockRejectedValue(new Error('bad invoice'));
            const { store, connections } = await startService([
                { permissions: ['pay_invoice'] }
            ]);

            expect(
                await (store as any).getSettledPayInvoiceResponse(
                    connections[0],
                    'not-an-invoice'
                )
            ).toBeUndefined();
        });
    });
});

describe('NostrWalletConnectStore connection data scoping', () => {
    const WALLET_ONLY_HASH = hex64('f');
    const CONNECTION_HASH = hex64('e');
    const CONNECTION_INVOICE = 'lnbc1connection-only';

    function buildScopedStore() {
        return createStore({
            paymentsStore: {
                getPayments: jest.fn().mockResolvedValue(undefined),
                payments: [
                    {
                        paymentHash: WALLET_ONLY_HASH,
                        getAmount: '1000',
                        getPaymentRequest: 'lnbc1wallet-payment',
                        getTimestamp: 1_700_000_000
                    }
                ]
            },
            invoicesStore: {
                getInvoices: jest.fn().mockResolvedValue(undefined),
                invoices: [
                    {
                        getRHash: WALLET_ONLY_HASH,
                        getAmount: '2000',
                        getPaymentRequest: 'lnbc1wallet-invoice',
                        getCreationDate: 1_700_000_000
                    }
                ]
            },
            transactionsStore: {
                getTransactions: jest.fn().mockResolvedValue(undefined),
                transactions: [
                    {
                        tx_hash: 'onchain-wallet-tx',
                        amount: 50_000,
                        dest_addresses: ['bcrt1qsecretaddress'],
                        raw_tx_hex: 'deadbeef',
                        time_stamp: 1_700_000_000,
                        num_confirmations: 1
                    }
                ]
            }
        });
    }

    function seedConnection(
        store: NostrWalletConnectStore,
        overrides: Record<string, unknown> = {}
    ) {
        return addConnection(store, {
            id: 'conn-readonly',
            name: 'Read Only App',
            permissions: ['lookup_invoice', 'list_transactions'],
            ...overrides
        });
    }

    it('list_transactions returns only the connection activity for read-only connections', async () => {
        const { store, paymentsStore, invoicesStore, transactionsStore } =
            buildScopedStore();
        const connection = seedConnection(store, {
            activity: [
                {
                    id: CONNECTION_INVOICE,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 50,
                    paymentHash: CONNECTION_HASH
                }
            ]
        });

        const response = await (store as any).handleListTransactions(
            connection,
            {}
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.transactions).toHaveLength(1);
        expect(response.result?.transactions[0].payment_hash).toBe(
            CONNECTION_HASH
        );
        expect(paymentsStore.getPayments).not.toHaveBeenCalled();
        expect(invoicesStore.getInvoices).not.toHaveBeenCalled();
        expect(transactionsStore.getTransactions).not.toHaveBeenCalled();
    });

    it('lookup_invoice rejects hashes outside the connection activity', async () => {
        const { store } = buildScopedStore();
        const connection = seedConnection(store);

        const response = await (store as any).handleLookupInvoice(connection, {
            payment_hash: WALLET_ONLY_HASH
        });

        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe('NOT_FOUND');
    });

    it('lookup_invoice returns invoices recorded on the connection', async () => {
        const { store } = buildScopedStore();
        const connection = seedConnection(store, {
            activity: [
                {
                    id: CONNECTION_INVOICE,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 50,
                    paymentHash: CONNECTION_HASH
                }
            ]
        });

        const response = await (store as any).handleLookupInvoice(connection, {
            payment_hash: CONNECTION_HASH
        });

        expect(response.error).toBeUndefined();
        expect(response.result?.payment_hash).toBe(CONNECTION_HASH);
        expect(response.result?.type).toBe('incoming');
    });

    it('lookup_invoice includes preimage for a settled make_invoice', async () => {
        const PREIMAGE = hex64('a');
        const { store } = buildScopedStore();
        const settledInvoice = new Invoice({
            r_hash: Base64Utils.hexToBase64(CONNECTION_HASH),
            payment_request: CONNECTION_INVOICE,
            creation_date: String(1_700_000_000),
            expiry: String(3600),
            value: '1000',
            settled: true,
            settle_date: String(1_700_000_500),
            r_preimage: Base64Utils.hexToBase64(PREIMAGE)
        });
        const connection = seedConnection(store, {
            activity: [
                {
                    id: CONNECTION_INVOICE,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 50,
                    paymentHash: CONNECTION_HASH,
                    invoice: settledInvoice
                }
            ]
        });

        const response = await (store as any).handleLookupInvoice(connection, {
            payment_hash: CONNECTION_HASH
        });

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe(PREIMAGE);
        expect(response.result?.state).toBe('settled');
    });

    it('lookup_invoice includes preimage after invoice rehydration from storage', async () => {
        const PREIMAGE = hex64('a');
        const { store } = buildScopedStore();
        const connection = seedConnection(store, {
            activity: [
                {
                    id: CONNECTION_INVOICE,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 50,
                    paymentHash: CONNECTION_HASH,
                    preimage: PREIMAGE,
                    invoice: {
                        r_hash: Base64Utils.hexToBase64(CONNECTION_HASH),
                        payment_request: CONNECTION_INVOICE,
                        creation_date: String(1_700_000_000),
                        expiry: String(3600),
                        value: '1000',
                        settled: true,
                        settle_date: String(1_700_000_500)
                    }
                }
            ]
        });

        const response = await (store as any).handleLookupInvoice(connection, {
            payment_hash: CONNECTION_HASH
        });

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe(PREIMAGE);
        expect(response.result?.state).toBe('settled');
    });

    describe('refreshPendingMakeInvoices', () => {
        const buildStore = () => {
            const built = buildScopedStore();
            jest.spyOn(built.store as any, 'scheduleSave').mockImplementation(
                () => undefined
            );
            return built;
        };

        const pendingActivity = (id: string, overrides = {}) => ({
            id,
            type: 'make_invoice',
            payment_source: 'lightning',
            status: 'pending',
            satAmount: 1000,
            invoice: { payment_request: id },
            createdAt: new Date(),
            ...overrides
        });

        it('promotes a pending invoice that has been paid and persists it', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                permissions: ['make_invoice', 'lookup_invoice'],
                activity: [pendingActivity('lnbc1paid')]
            });
            jest.spyOn(
                store as any,
                'reconcilePendingMakeInvoiceActivity'
            ).mockImplementation(async (activity: any) => {
                activity.status = 'success';
            });

            await store.refreshPendingMakeInvoices({ force: true });

            expect(connection.activity[0].status).toBe('success');
            expect(connection.totalReceivedActivitySats).toBe(1000);
            expect((store as any).scheduleSave).toHaveBeenCalled();
        });

        it('looks up an expired pending invoice before closing it', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                permissions: ['make_invoice', 'lookup_invoice'],
                activity: [
                    pendingActivity('lnbc1paidthenexpired', {
                        expiresAt: new Date(Date.now() - 60_000)
                    }),
                    pendingActivity('lnbc1unpaidexpired', {
                        expiresAt: new Date(Date.now() - 60_000)
                    })
                ]
            });
            jest.spyOn(
                store as any,
                'reconcilePendingMakeInvoiceActivity'
            ).mockImplementation(async (activity: any) => {
                activity.status =
                    activity.id === 'lnbc1paidthenexpired'
                        ? 'success'
                        : 'expired';
            });

            await store.refreshPendingMakeInvoices({ force: true });

            expect(connection.activity[0].status).toBe('success');
            expect(connection.activity[1].status).toBe('expired');
            expect(connection.totalReceivedActivitySats).toBe(1000);
        });

        it('tolerates persisted string dates', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                activity: [
                    pendingActivity('lnbc1strdate', {
                        createdAt: '2024-01-01T00:00:00.000Z',
                        expiresAt: '2024-01-02T00:00:00.000Z'
                    })
                ]
            });
            const reconcile = jest
                .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                .mockResolvedValue(undefined);

            await expect(
                store.refreshPendingMakeInvoices({ force: true })
            ).resolves.toBeUndefined();

            expect(reconcile).toHaveBeenCalledTimes(1);
            expect(connection.activity[0].status).toBe('pending');
        });

        it('rotates through more than 20 pending invoices across refreshes', async () => {
            const { store } = buildStore();
            const base = Date.now();
            seedConnection(store, {
                activity: Array.from({ length: 25 }, (_, i) =>
                    pendingActivity(`lnbc1inv${i}`, {
                        createdAt: new Date(base - i * 1000)
                    })
                )
            });
            const reconcile = jest
                .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                .mockResolvedValue(undefined);
            const idsOf = () =>
                reconcile.mock.calls.map((call: any[]) => call[0].id);

            await store.refreshPendingMakeInvoices({ force: true });
            expect(reconcile).toHaveBeenCalledTimes(20);
            expect(idsOf()).toContain('lnbc1inv0');
            expect(idsOf()).not.toContain('lnbc1inv24');

            await store.refreshPendingMakeInvoices({ force: true });
            expect(idsOf()).toContain('lnbc1inv24');
            expect(new Set(idsOf()).size).toBe(25);
        });

        it('does not let unconfigured Cashu invoices use the lookup limit', async () => {
            const { store } = buildStore();
            const base = Date.now();
            seedConnection(store, {
                activity: [
                    ...Array.from({ length: 20 }, (_, i) =>
                        pendingActivity(`cashu${i}`, {
                            payment_source: 'cashu',
                            createdAt: new Date(base + i * 1000)
                        })
                    ),
                    pendingActivity('lnbc1older', {
                        createdAt: new Date(base - 100_000)
                    })
                ]
            });
            expect(store.isCashuConfigured).toBe(false);
            const reconcile = jest
                .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                .mockResolvedValue(undefined);

            await store.refreshPendingMakeInvoices({ force: true });

            expect(reconcile).toHaveBeenCalledTimes(1);
            expect((reconcile.mock.calls[0] as any[])[0].id).toBe('lnbc1older');
        });

        it('runs one refresh at a time and does not re-check the same invoices on the trailing run', async () => {
            const { store } = buildStore();
            seedConnection(store, {
                activity: [pendingActivity('lnbc1single')]
            });
            let release: () => void = () => undefined;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const reconcile = jest
                .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                .mockImplementation(() => gate);

            const first = store.refreshPendingMakeInvoices({ force: true });
            const second = store.refreshPendingMakeInvoices({ force: true });
            const third = store.refreshPendingMakeInvoices({ force: true });
            await Promise.resolve();
            expect(reconcile).toHaveBeenCalledTimes(1);

            release();
            await Promise.all([first, second, third]);

            // trailing run found the same objects already checked
            expect(reconcile).toHaveBeenCalledTimes(1);

            // a fresh cycle checks them again
            await store.refreshPendingMakeInvoices({ force: true });
            expect(reconcile).toHaveBeenCalledTimes(2);
        });

        it('re-checks invoices on the trailing run when connections were reloaded mid-flight', async () => {
            const { store } = buildStore();
            seedConnection(store, {
                activity: [pendingActivity('lnbc1reloaded')]
            });
            let release: () => void = () => undefined;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const reconcile = jest
                .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                .mockImplementationOnce(() => gate)
                .mockResolvedValue(undefined);

            const first = store.refreshPendingMakeInvoices({ force: true });
            await Promise.resolve();
            // loadConnections replaces the connection (and activity) objects
            seedConnection(store, {
                activity: [pendingActivity('lnbc1reloaded')]
            });
            const second = store.refreshPendingMakeInvoices({ force: true });

            release();
            await Promise.all([first, second]);

            expect(reconcile).toHaveBeenCalledTimes(2);
        });

        describe('with Cashu configured', () => {
            const cashuPending = (id: string, overrides = {}) =>
                pendingActivity(id, {
                    payment_source: 'cashu',
                    // older than the min age gate
                    createdAt: new Date(Date.now() - 60_000),
                    invoice: { paymentRequest: id, quote: `quote-${id}` },
                    ...overrides
                });

            const enableCashu = (store: any) => {
                store.settingsStore.settings.ecash.enableCashu = true;
                store.cashuEnabled = true;
                store.cashuStore = {
                    isProperlyConfigured: () => true,
                    invoices: []
                };
            };

            it('skips Cashu invoices inside the per-connection debounce', async () => {
                const { store } = buildStore();
                const connection = seedConnection(store, {
                    activity: [cashuPending('cashu-debounced')]
                });
                enableCashu(store);
                expect(store.isCashuConfigured).toBe(true);
                const reconcile = jest
                    .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                    .mockResolvedValue(undefined);
                (store as any).lastPendingInvoiceStatusFetchByConnection.set(
                    connection.id,
                    Date.now()
                );

                await store.refreshPendingMakeInvoices({ force: true });
                expect(reconcile).not.toHaveBeenCalled();

                (store as any).lastPendingInvoiceStatusFetchByConnection.set(
                    connection.id,
                    Date.now() - 31_000
                );
                await store.refreshPendingMakeInvoices({ force: true });
                expect(reconcile).toHaveBeenCalledTimes(1);
            });

            it('stamps the debounce so an immediate second refresh skips Cashu', async () => {
                const { store } = buildStore();
                seedConnection(store, {
                    activity: [cashuPending('cashu-stamped')]
                });
                enableCashu(store);
                const reconcile = jest
                    .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                    .mockResolvedValue(undefined);

                await store.refreshPendingMakeInvoices({ force: true });
                await store.refreshPendingMakeInvoices({ force: true });

                expect(reconcile).toHaveBeenCalledTimes(1);
            });

            it('rehydrates a stored Cashu invoice before reconciling', async () => {
                const { store } = buildStore();
                seedConnection(store, {
                    activity: [cashuPending('cashu-rehydrate')]
                });
                enableCashu(store);
                let seen: unknown;
                jest.spyOn(
                    store as any,
                    'reconcilePendingMakeInvoiceActivity'
                ).mockImplementation(async (activity: any) => {
                    seen = activity.invoice;
                });

                await store.refreshPendingMakeInvoices({ force: true });

                expect(seen).toBeInstanceOf(CashuInvoice);
            });
        });

        it('skips non-forced refreshes inside the throttle window', async () => {
            const { store } = buildStore();
            seedConnection(store, {
                activity: [pendingActivity('lnbc1throttle')]
            });
            const reconcile = jest
                .spyOn(store as any, 'reconcilePendingMakeInvoiceActivity')
                .mockResolvedValue(undefined);

            await store.refreshPendingMakeInvoices();
            expect(reconcile).toHaveBeenCalledTimes(1);

            await store.refreshPendingMakeInvoices();
            expect(reconcile).toHaveBeenCalledTimes(1);

            await store.refreshPendingMakeInvoices({ force: true });
            expect(reconcile).toHaveBeenCalledTimes(2);
        });

        it('promotes an expired lightning invoice the node reports as paid', async () => {
            const { store } = buildStore();
            const expiredInvoice = {
                payment_request: 'lnbc1expiredpaid',
                r_hash: Base64Utils.hexToBase64(CONNECTION_HASH),
                creation_date: String(1_700_000_000),
                expiry: String(60),
                value: '1000'
            };
            const connection = seedConnection(store, {
                permissions: ['make_invoice', 'lookup_invoice'],
                activity: [
                    pendingActivity('lnbc1expiredpaid', {
                        invoice: expiredInvoice,
                        expiresAt: new Date(Date.now() - 60_000)
                    })
                ]
            });
            const lookup = jest
                .spyOn(NostrConnectUtils, 'lookupInvoicePaidFromNode')
                .mockResolvedValue(true);
            jest.spyOn(
                store as any,
                'refreshLightningInvoiceFromNode'
            ).mockResolvedValue(undefined);

            await store.refreshPendingMakeInvoices({ force: true });

            expect(lookup).toHaveBeenCalledTimes(1);
            expect(connection.activity[0].status).toBe('success');
            expect(connection.totalReceivedActivitySats).toBe(1000);
            lookup.mockRestore();
        });

        it('closes an expired lightning invoice the node reports as unpaid', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                activity: [
                    pendingActivity('lnbc1expiredunpaid', {
                        expiresAt: new Date(Date.now() - 60_000)
                    })
                ]
            });
            const lookup = jest
                .spyOn(NostrConnectUtils, 'lookupInvoicePaidFromNode')
                .mockResolvedValue(false);
            const coerce = jest
                .spyOn(NostrConnectUtils, 'coerceLightningInvoice')
                .mockReturnValue({
                    isPaid: false,
                    isExpired: true,
                    getPaymentRequest: 'lnbc1expiredunpaid',
                    getRHash: CONNECTION_HASH
                } as any);

            await store.refreshPendingMakeInvoices({ force: true });

            expect(lookup).toHaveBeenCalledTimes(1);
            expect(connection.activity[0].status).toBe('expired');
            expect(connection.totalReceivedActivitySats).toBe(0);
            lookup.mockRestore();
            coerce.mockRestore();
        });

        it('keeps an expired lightning invoice pending when the node lookup fails', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                activity: [
                    pendingActivity('lnbc1expiredunknown', {
                        expiresAt: new Date(Date.now() - 60_000)
                    })
                ]
            });
            (BackendUtils.lookupInvoice as jest.Mock).mockRejectedValue(
                new Error('Tor down')
            );
            const coerce = jest
                .spyOn(NostrConnectUtils, 'coerceLightningInvoice')
                .mockReturnValue({
                    isPaid: false,
                    isExpired: true,
                    getPaymentRequest: '',
                    getRHash: CONNECTION_HASH
                } as any);

            await store.refreshPendingMakeInvoices({ force: true });

            expect(BackendUtils.lookupInvoice).toHaveBeenCalledTimes(1);
            expect(connection.activity[0].status).toBe('pending');
            coerce.mockRestore();
            (BackendUtils.lookupInvoice as jest.Mock).mockReset();
        });

        it('keeps the next wallet connections when a save is pending across a wallet switch', async () => {
            // not the describe's buildStore: it replaces scheduleSave
            const { store, nodeInfoStore } = createStore();
            storedItems.set(
                NWC_CONNECTIONS_KEY,
                JSON.stringify([
                    connectionData({ id: 'conn-a' }),
                    connectionData({
                        id: 'conn-b',
                        pubkey: hex64('b'),
                        nodePubkey: 'node-b'
                    })
                ])
            );
            await store.loadConnections();
            expect(store.connections.map((c) => c.id)).toEqual(['conn-a']);
            (store as any).scheduleSave();

            // the new wallet is current while the old connections are still
            // in memory, as when initializeService reloads after a switch
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };
            await store.loadConnections();
            await jest.advanceTimersByTimeAsync(1000);

            expect(store.connections.map((c) => c.id)).toEqual(['conn-b']);
            expect(persistedConnections().map((c) => c.id)).toEqual([
                'conn-a',
                'conn-b'
            ]);
        });

        it('keeps an expired lightning invoice pending when it is missing from the LndHub list', async () => {
            // LNbits lists only the newest invoices, so a miss is not an
            // answer
            const { store } = buildStore();
            const connection = seedConnection(store, {
                activity: [
                    pendingActivity('lnbc1expiredlndhub', {
                        expiresAt: new Date(Date.now() - 60_000)
                    })
                ]
            });
            (BackendUtils.lookupInvoice as jest.Mock).mockRejectedValue(
                new Error('backends.LndHub.invoiceNotInList')
            );
            const coerce = jest
                .spyOn(NostrConnectUtils, 'coerceLightningInvoice')
                .mockReturnValue({
                    isPaid: false,
                    isExpired: true,
                    getPaymentRequest: '',
                    getRHash: CONNECTION_HASH
                } as any);

            await store.refreshPendingMakeInvoices({ force: true });

            expect(BackendUtils.lookupInvoice).toHaveBeenCalledTimes(1);
            expect(connection.activity[0].status).toBe('pending');
            coerce.mockRestore();
            (BackendUtils.lookupInvoice as jest.Mock).mockReset();
        });

        it('closes an expired lightning invoice the node no longer has', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                activity: [
                    pendingActivity('lnbc1expiredgone', {
                        expiresAt: new Date(Date.now() - 60_000)
                    })
                ]
            });
            (BackendUtils.lookupInvoice as jest.Mock).mockRejectedValue(
                new Error('unable to locate invoice')
            );
            const coerce = jest
                .spyOn(NostrConnectUtils, 'coerceLightningInvoice')
                .mockReturnValue({
                    isPaid: false,
                    isExpired: true,
                    getPaymentRequest: '',
                    getRHash: CONNECTION_HASH
                } as any);

            await store.refreshPendingMakeInvoices({ force: true });

            expect(BackendUtils.lookupInvoice).toHaveBeenCalledTimes(1);
            expect(connection.activity[0].status).toBe('expired');
            coerce.mockRestore();
            (BackendUtils.lookupInvoice as jest.Mock).mockReset();
        });

        it('does not look up the previous wallet invoices on a trailing run after a wallet switch', async () => {
            const { store, nodeInfoStore, settingsStore } = createStore();
            // 21 pending, so the trailing run has one invoice left to check
            const activity = Array.from({ length: 21 }, (_, i) => ({
                id: `lnbc1old${i}`,
                type: 'make_invoice',
                payment_source: 'lightning',
                status: 'pending',
                satAmount: 1000,
                invoice: { payment_request: `lnbc1old${i}` },
                createdAt: new Date(Date.now() - (i + 1) * 1000),
                expiresAt: new Date(Date.now() - 60_000)
            }));
            storedItems.set(
                NWC_CONNECTIONS_KEY,
                JSON.stringify([
                    connectionData({ id: 'conn-a', activity }),
                    connectionData({
                        id: 'conn-b',
                        pubkey: hex64('b'),
                        nodePubkey: 'node-b'
                    })
                ])
            );
            await store.loadConnections();
            const coerce = jest
                .spyOn(NostrConnectUtils, 'coerceLightningInvoice')
                .mockReturnValue({
                    isPaid: false,
                    isExpired: true,
                    getPaymentRequest: '',
                    getRHash: CONNECTION_HASH
                } as any);
            let release: () => void = () => undefined;
            const gate = new Promise<void>((resolve) => {
                release = resolve;
            });
            const askedNodes: string[] = [];
            (BackendUtils.lookupInvoice as jest.Mock).mockImplementation(
                async () => {
                    const node = nodeInfoStore.nodeInfo.nodeId;
                    askedNodes.push(node);
                    if (node === 'node-b') {
                        throw new Error('unable to locate invoice');
                    }
                    // the old node is slow (Tor) and the run outlives the
                    // switch
                    await gate;
                    throw new Error('Network request failed');
                }
            );

            const first = store.refreshPendingMakeInvoices({ force: true });
            await Promise.resolve();
            const second = store.refreshPendingMakeInvoices({ force: true });
            // wallet switch: the old connections stay in memory until
            // initializeService reloads them
            settingsStore.connectionSeq++;
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };
            release();
            await Promise.all([first, second]);
            await jest.advanceTimersByTimeAsync(1000);

            expect(askedNodes).not.toContain('node-b');
            expect(
                store.connections[0].activity.every(
                    (a) => a.status === 'pending'
                )
            ).toBe(true);
            expect(persistedConnections().map((c) => c.id)).toEqual([
                'conn-a',
                'conn-b'
            ]);
            coerce.mockRestore();
            (BackendUtils.lookupInvoice as jest.Mock).mockReset();
        });

        it('does not save connections the wallet switched away from during the lookups', async () => {
            const { store, settingsStore } = buildStore();
            const connection = seedConnection(store, {
                activity: [pendingActivity('lnbc1switchedwallet')]
            });
            const scheduleSave = store['scheduleSave' as keyof typeof store];
            (scheduleSave as jest.Mock).mockClear();
            jest.spyOn(
                store as any,
                'reconcilePendingMakeInvoiceActivity'
            ).mockImplementation(async () => {
                connection.activity[0].status = 'success';
                // the wallet is switched while the lookups run
                settingsStore.connectionSeq += 1;
                return connection.activity[0];
            });

            await store.refreshPendingMakeInvoices({ force: true });

            expect(connection.activity[0].status).toBe('success');
            expect(scheduleSave).not.toHaveBeenCalled();
        });

        it('saves the changes when the wallet did not change', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                activity: [pendingActivity('lnbc1samewallet')]
            });
            const scheduleSave = store['scheduleSave' as keyof typeof store];
            (scheduleSave as jest.Mock).mockClear();
            jest.spyOn(
                store as any,
                'reconcilePendingMakeInvoiceActivity'
            ).mockImplementation(async () => {
                connection.activity[0].status = 'success';
                return connection.activity[0];
            });

            await store.refreshPendingMakeInvoices({ force: true });

            expect(scheduleSave).toHaveBeenCalledTimes(1);
        });

        it('checks nothing without a wallet', async () => {
            const { store, settingsStore } = buildStore();
            seedConnection(store, {
                activity: [pendingActivity('lnbc1nowallet')]
            });
            const reconcile = jest.spyOn(
                store as any,
                'reconcilePendingMakeInvoiceActivity'
            );
            settingsStore.implementation = undefined;

            await store.refreshPendingMakeInvoices({ force: true });

            expect(reconcile).not.toHaveBeenCalled();
        });

        it('does not save when nothing changed and survives lookup errors', async () => {
            const { store } = buildStore();
            const connection = seedConnection(store, {
                activity: [pendingActivity('lnbc1stillpending')]
            });
            jest.spyOn(
                store as any,
                'reconcilePendingMakeInvoiceActivity'
            ).mockRejectedValue(new Error('node unavailable'));
            const errorSpy = jest
                .spyOn(console, 'error')
                .mockImplementation(() => undefined);

            await expect(
                store.refreshPendingMakeInvoices({ force: true })
            ).resolves.toBeUndefined();

            expect(connection.activity[0].status).toBe('pending');
            expect((store as any).scheduleSave).not.toHaveBeenCalled();
            errorSpy.mockRestore();
        });
    });
});

function makePendingMakeInvoiceActivity(
    id: string,
    expiresAt: Date,
    overrides: Record<string, unknown> = {}
) {
    return {
        id,
        type: 'make_invoice' as const,
        payment_source: 'lightning' as const,
        status: 'pending' as const,
        createdAt: new Date('2024-01-01T00:00:00Z'),
        expiresAt,
        ...overrides
    };
}

describe('NostrWalletConnectStore list_transactions pending make_invoice', () => {
    const HASH = hex64('b');
    const REQUEST = 'lnbc1list-pending';
    const PREIMAGE = hex64('7');

    const lightningInvoice = (overrides: Record<string, unknown> = {}) =>
        new Invoice({
            r_hash: Base64Utils.hexToBase64(HASH),
            payment_request: REQUEST,
            creation_date: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600',
            value: '1000',
            ...overrides
        });

    function setup() {
        const { store } = createStore();
        const connection = addConnection(store, {
            permissions: ['make_invoice', 'list_transactions'],
            activity: [
                {
                    id: REQUEST,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 1000,
                    paymentHash: HASH,
                    invoice: lightningInvoice(),
                    createdAt: new Date(Date.now() - 60_000),
                    // recorded as a Date, as recordMakeInvoiceActivity does
                    expiresAt: new Date(Date.now() + 3_540_000)
                }
            ]
        });
        return { store, connection };
    }

    it('lists a make_invoice that was paid on the node', async () => {
        const { store, connection } = setup();
        const scheduleSave = jest
            .spyOn(store as any, 'scheduleSave')
            .mockImplementation(() => {});
        jest.spyOn(
            NostrConnectUtils,
            'lookupInvoicePaidFromNode'
        ).mockResolvedValue(true);
        jest.spyOn(
            NostrWalletConnectStore.prototype as any,
            'refreshLightningInvoiceFromNode'
        ).mockResolvedValue(
            lightningInvoice({
                settled: true,
                settle_date: String(Math.floor(Date.now() / 1000)),
                r_preimage: Base64Utils.hexToBase64(PREIMAGE)
            })
        );

        const response = await (store as any).handleListTransactions(
            connection,
            {}
        );

        expect(response.error).toBeUndefined();
        expect(response.result.transactions).toHaveLength(1);
        expect(response.result.transactions[0]).toMatchObject({
            type: 'incoming',
            state: 'settled',
            payment_hash: HASH,
            preimage: PREIMAGE
        });
        expect(response.result.total_count).toBe(1);
        expect(connection.activity[0].status).toBe('success');
        // the settled status is saved, not only held in memory
        expect(scheduleSave).toHaveBeenCalled();
    });

    it('lists an open make_invoice as pending when the app asks for unpaid invoices', async () => {
        const { store, connection } = setup();
        jest.spyOn(
            NostrConnectUtils,
            'lookupInvoicePaidFromNode'
        ).mockResolvedValue(false);

        const asked = await (store as any).handleListTransactions(connection, {
            unpaid: true
        });
        // NIP-47: unpaid is false unless the app sends it
        const byDefault = await (store as any).handleListTransactions(
            connection,
            {}
        );

        expect(asked.result.transactions).toHaveLength(1);
        expect(asked.result.transactions[0]).toMatchObject({
            type: 'incoming',
            state: 'pending',
            payment_hash: HASH
        });
        // unix seconds, not the milliseconds a Date turns into: a client
        // reads milliseconds as an expiry tens of thousands of years away
        const nowSeconds = Math.floor(Date.now() / 1000);
        expect(asked.result.transactions[0].expires_at).toBeGreaterThan(
            nowSeconds
        );
        expect(asked.result.transactions[0].expires_at).toBeLessThan(
            nowSeconds + 3600
        );
        expect(byDefault.result.transactions).toHaveLength(0);
        expect(connection.activity[0].status).toBe('pending');
    });

    it('lists an expired make_invoice as expired, with its expiry, when the app asks for unpaid invoices', async () => {
        const { store, connection } = setup();
        // "expired" is read from the decoded BOLT11, so this needs a real
        // invoice: the BOLT11 spec example, created in 2017 with a 60 second
        // expiry. creation_date and expiry match it, as they do on a real
        // node's invoice, because expires_at is built from them.
        connection.activity[0].invoice = lightningInvoice({
            payment_request:
                'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp',
            creation_date: '1496314658',
            expiry: '60'
        });
        connection.activity[0].expiresAt = new Date((1496314658 + 60) * 1000);
        jest.spyOn(
            NostrConnectUtils,
            'lookupInvoicePaidFromNode'
        ).mockResolvedValue(false);

        const asked = await (store as any).handleListTransactions(connection, {
            unpaid_incoming: true
        });
        const byDefault = await (store as any).handleListTransactions(
            connection,
            {}
        );

        expect(connection.activity[0].status).toBe('expired');
        expect(asked.result.transactions).toHaveLength(1);
        // NIP-47 lists "expired" for invoices and keeps "failed" for payments
        expect(asked.result.transactions[0]).toMatchObject({
            type: 'incoming',
            state: 'expired',
            payment_hash: HASH
        });
        expect(asked.result.transactions[0].expires_at).toBe(1496314658 + 60);
        expect(byDefault.result.transactions).toHaveLength(0);
    });

    it('lists the newest activity first and paginates from the newest', async () => {
        const { store, connection } = setup();
        jest.spyOn(
            NostrConnectUtils,
            'lookupInvoicePaidFromNode'
        ).mockResolvedValue(false);
        const now = Math.floor(Date.now() / 1000);
        const entry = (name: string, secondsAgo: number) => ({
            id: `lnbc1order-${name}`,
            type: 'make_invoice',
            payment_source: 'lightning',
            status: 'pending',
            satAmount: 1000,
            paymentHash: hex64(name),
            invoice: lightningInvoice({
                r_hash: Base64Utils.hexToBase64(hex64(name)),
                payment_request: `lnbc1order-${name}`,
                creation_date: String(now - secondsAgo)
            }),
            createdAt: new Date((now - secondsAgo) * 1000),
            expiresAt: new Date((now - secondsAgo + 3600) * 1000)
        });
        // stored out of time order, so the result cannot simply follow
        // insertion order
        connection.activity = [
            entry('2', 600),
            entry('1', 3000),
            entry('3', 60)
        ] as any;

        const all = await (store as any).handleListTransactions(connection, {
            unpaid: true
        });
        const firstPage = await (store as any).handleListTransactions(
            connection,
            { unpaid: true, limit: 1 }
        );
        const secondPage = await (store as any).handleListTransactions(
            connection,
            { unpaid: true, limit: 1, offset: 1 }
        );

        expect(
            all.result.transactions.map((tx: any) => tx.payment_hash)
        ).toEqual([hex64('3'), hex64('2'), hex64('1')]);
        expect(all.result.total_count).toBe(3);
        expect(firstPage.result.transactions[0].payment_hash).toBe(hex64('3'));
        expect(secondPage.result.transactions[0].payment_hash).toBe(hex64('2'));
    });

    it('still answers when the node cannot be reached to check an invoice', async () => {
        const { store, connection } = setup();
        // the node is asked through decodeInvoiceTags; lookupInvoicePaidFromNode
        // turns any failure into "not paid"
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockRejectedValue(
            new Error('node unreachable')
        );

        const response = await (store as any).handleListTransactions(
            connection,
            { unpaid: true }
        );

        expect(response.error).toBeUndefined();
        expect(response.result.transactions).toHaveLength(1);
        expect(response.result.transactions[0].state).toBe('pending');
        expect(connection.activity[0].status).toBe('pending');
    });

    it('settles a Lightning make_invoice stored as a plain object', async () => {
        const { store, connection } = setup();
        const plain = (invoice: Invoice) => JSON.parse(JSON.stringify(invoice));
        jest.spyOn(
            NostrConnectUtils,
            'lookupInvoicePaidFromNode'
        ).mockResolvedValue(true);
        jest.spyOn(
            NostrWalletConnectStore.prototype as any,
            'refreshLightningInvoiceFromNode'
        ).mockResolvedValue(
            lightningInvoice({
                settled: true,
                settle_date: String(Math.floor(Date.now() / 1000)),
                r_preimage: Base64Utils.hexToBase64(PREIMAGE)
            })
        );
        connection.activity[0].invoice = plain(lightningInvoice());

        const paid = await (store as any).handleListTransactions(
            connection,
            {}
        );

        expect(connection.activity[0].status).toBe('success');
        expect(paid.result.transactions[0]).toMatchObject({
            state: 'settled',
            preimage: PREIMAGE
        });
    });

    it('expires a Lightning make_invoice stored as a plain object', async () => {
        const { store, connection } = setup();
        jest.spyOn(
            NostrConnectUtils,
            'lookupInvoicePaidFromNode'
        ).mockResolvedValue(false);
        connection.activity[0].invoice = JSON.parse(
            JSON.stringify(
                lightningInvoice({
                    payment_request:
                        'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp',
                    creation_date: '1496314658',
                    expiry: '60'
                })
            )
        );

        const response = await (store as any).handleListTransactions(
            connection,
            { unpaid: true }
        );

        expect(connection.activity[0].status).toBe('expired');
        expect(response.result.transactions[0].state).toBe('expired');
    });

    describe('Cashu invoices', () => {
        const MINT = 'https://mint.example';
        const cashuRequest = 'lnbc1list-cashu';
        // The expiry is read from the decoded BOLT11: the BOLT11 spec
        // example, created in 2017 with a 60 second expiry
        const expiredRequest =
            'lnbc2500u1pvjluezpp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdq5xysxxatsyp3k7enxv4jsxqzpuaztrnwngzn3kdzw5hydlzf03qdgm2hdq27cqv3agm2awhz5se903vruatfhq77w3ls4evs3ch9zw97j25emudupq63nyw24cg27h2rspfj9srp';
        // as stored: a plain object, without the CashuInvoice getters
        const storedCashuInvoice = (expired: boolean) => ({
            quote: 'quote-1',
            request: expired ? expiredRequest : cashuRequest,
            state: 'UNPAID',
            paid: false,
            mintUrl: MINT
        });

        function setupCashu({
            ageMs = 60_000,
            expired = false,
            configured = true
        }: { ageMs?: number; expired?: boolean; configured?: boolean } = {}) {
            const checkInvoicePaid = jest
                .fn()
                .mockResolvedValue({ isPaid: false });
            const { store } = createStore({
                cashuStore: {
                    isProperlyConfigured: () => configured,
                    checkInvoicePaid,
                    invoices: []
                }
            });
            store.cashuEnabled = configured;
            const connection = addConnection(store, {
                permissions: ['make_invoice', 'list_transactions'],
                activity: [
                    {
                        id: cashuRequest,
                        type: 'make_invoice',
                        payment_source: 'cashu',
                        status: 'pending',
                        satAmount: 1000,
                        invoice: storedCashuInvoice(expired),
                        createdAt: new Date(Date.now() - ageMs)
                    }
                ]
            });
            return { store, connection, checkInvoicePaid };
        }

        it('lists an expired Cashu make_invoice stored as a plain object as expired', async () => {
            const { store, connection } = setupCashu({ expired: true });

            const response = await (store as any).handleListTransactions(
                connection,
                { unpaid: true }
            );

            expect(connection.activity[0].status).toBe('expired');
            expect(response.result.transactions).toHaveLength(1);
            expect(response.result.transactions[0].state).toBe('expired');
        });

        it('looks up an expired Cashu make_invoice stored as a plain object as expired', async () => {
            const { store, connection } = setupCashu({ expired: true });

            const response = await (store as any).handleLookupInvoice(
                connection,
                { invoice: cashuRequest }
            );

            expect(response.error).toBeUndefined();
            expect(response.result.state).toBe('expired');
            expect(connection.activity[0].status).toBe('expired');
        });

        it('asks the mint about a pending invoice once it is old enough', async () => {
            const { store, connection, checkInvoicePaid } = setupCashu();

            await (store as any).handleListTransactions(connection, {});

            expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
            expect(checkInvoicePaid.mock.calls[0][0]).toBe('quote-1');
        });

        it('does not ask the mint about an invoice younger than 5 seconds', async () => {
            const { store, connection, checkInvoicePaid } = setupCashu({
                ageMs: 1_000
            });

            await (store as any).handleListTransactions(connection, {});

            expect(checkInvoicePaid).not.toHaveBeenCalled();
        });

        it('asks the mint again only after 30 seconds', async () => {
            const { store, connection, checkInvoicePaid } = setupCashu();

            await (store as any).handleListTransactions(connection, {});
            await (store as any).handleListTransactions(connection, {});
            expect(checkInvoicePaid).toHaveBeenCalledTimes(1);

            await jest.advanceTimersByTimeAsync(29_000);
            await (store as any).handleListTransactions(connection, {});
            expect(checkInvoicePaid).toHaveBeenCalledTimes(1);

            await jest.advanceTimersByTimeAsync(1_000);
            await (store as any).handleListTransactions(connection, {});
            expect(checkInvoicePaid).toHaveBeenCalledTimes(2);
        });

        it('does not ask the mint when Cashu is not configured', async () => {
            const { store, connection, checkInvoicePaid } = setupCashu({
                configured: false
            });

            const response = await (store as any).handleListTransactions(
                connection,
                { unpaid: true }
            );

            expect(response.error).toBeUndefined();
            expect(checkInvoicePaid).not.toHaveBeenCalled();
            expect(response.result.transactions[0].state).toBe('pending');
        });
    });
});

describe('NostrWalletConnectStore make_invoice limits', () => {
    it('does not count expired pending make_invoice toward the outstanding cap', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: Array.from({ length: 10 }, (_, i) =>
                makePendingMakeInvoiceActivity(
                    `lnbc-expired-${i}`,
                    new Date('2020-01-01T00:00:00Z')
                )
            )
        });

        const result = (store as any).checkMakeInvoiceLimits(connection);

        expect(result).toBeNull();
    });

    it('does not count paid pending make_invoice toward the outstanding cap', () => {
        const paymentRequests = Array.from(
            { length: 10 },
            (_, i) => `lnbc-paid-${i}`
        );
        const invoices = paymentRequests.map(
            (paymentRequest) =>
                new Invoice({
                    payment_request: paymentRequest,
                    state: 'settled'
                })
        );
        const { store } = createStore({ invoicesStore: { invoices } });
        const connection = addConnection(store, {
            activity: paymentRequests.map((id) =>
                makePendingMakeInvoiceActivity(
                    id,
                    new Date('2099-01-01T00:00:00Z')
                )
            )
        });

        const result = (store as any).checkMakeInvoiceLimits(connection);

        expect(result).toBeNull();
    });

    it('rate limits when active pending make_invoice count reaches the cap', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: Array.from({ length: 10 }, (_, i) =>
                makePendingMakeInvoiceActivity(
                    `lnbc-active-${i}`,
                    new Date('2099-01-01T00:00:00Z')
                )
            )
        });

        const result = (store as any).checkMakeInvoiceLimits(connection);

        expect(result?.error?.code).toBe(Nip47ErrorCode.RATE_LIMITED);
    });

    it('does not advance the per-window rate limit during limit checks alone', () => {
        const { store } = createStore();
        const connection = addConnection(store);
        const now = Date.now();
        (store as any).makeInvoiceTimestampsByConnection.set(
            connection.id,
            Array.from({ length: 4 }, () => now)
        );

        for (let i = 0; i < 3; i++) {
            expect(
                (store as any).checkMakeInvoiceLimits(connection)
            ).toBeNull();
        }

        expect(
            (store as any).makeInvoiceTimestampsByConnection.get(connection.id)
        ).toHaveLength(4);
    });

    it('records a rate-limit timestamp only after a successful make_invoice', () => {
        const { store } = createStore();
        const connection = addConnection(store);

        (store as any).recordMakeInvoiceRateLimitTimestamp(connection.id);

        expect(
            (store as any).makeInvoiceTimestampsByConnection.get(connection.id)
        ).toHaveLength(1);
    });

    it('rate limits when the per-window timestamp cap is reached', () => {
        const { store } = createStore();
        const connection = addConnection(store);
        const now = Date.now();
        (store as any).makeInvoiceTimestampsByConnection.set(
            connection.id,
            Array.from({ length: 5 }, () => now)
        );

        const result = (store as any).checkMakeInvoiceLimits(connection);

        expect(result?.error?.code).toBe(Nip47ErrorCode.RATE_LIMITED);
    });
});

describe('NostrWalletConnectStore concurrent make_invoice limits', () => {
    const deferred = () => {
        let resolve: (value: any) => void = () => {};
        let reject: (reason: any) => void = () => {};
        const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    const setup = (activity: any[] = []) => {
        const invoicesStore = new InvoicesStore(
            { settings: {} } as any,
            { resetFee: jest.fn(), flow_error: false } as any,
            {} as any,
            {} as any
        );
        (invoicesStore as any).getInvoices = jest.fn().mockResolvedValue([]);
        const { store } = createStore({ invoicesStore });
        const connection = addConnection(store, {
            permissions: ['make_invoice'],
            activity
        });
        return { store, connection };
    };

    const request = (store: any, connection: any) =>
        store.handleMakeInvoice(connection, { amount: 1000_000 });

    const inFlight = (store: any, connection: any) =>
        store.inFlightMakeInvoicesByConnection.get(connection.id);

    beforeEach(() => {
        (BackendUtils.createInvoice as jest.Mock).mockReset();
        (BackendUtils.supportsDescriptionHashInvoices as jest.Mock)
            .mockReset()
            .mockReturnValue(false);
        (BackendUtils.supportsDescriptionHashOnlyInvoices as jest.Mock)
            .mockReset()
            .mockReturnValue(true);
        jest.spyOn(
            NostrConnectUtils,
            'decodeInvoiceTagsForMakeInvoice'
        ).mockImplementation(async (_paymentRequest, rHash) => ({
            paymentHash: rHash || '',
            descriptionHash: '',
            expiryTime: 4_000_000_000
        }));
        jest.spyOn(NostrConnectUtils, 'notifyNwcInvoiceReady').mockReturnValue(
            undefined as any
        );
    });

    it('lets only the per-window limit of a burst reach the backend', async () => {
        const { store, connection } = setup();
        const pending = Array.from({ length: 8 }, deferred);
        pending.forEach((d) =>
            (BackendUtils.createInvoice as jest.Mock).mockReturnValueOnce(
                d.promise
            )
        );

        const responses = Array.from({ length: 8 }, () =>
            request(store, connection)
        );
        await flushMicrotasks();

        expect(BackendUtils.createInvoice).toHaveBeenCalledTimes(5);
        const refused = await Promise.all(responses.slice(5));
        refused.forEach((response: any) =>
            expect(response.error?.code).toBe(Nip47ErrorCode.RATE_LIMITED)
        );

        pending
            .slice(0, 5)
            .forEach((d, i) =>
                d.resolve({ payment_request: `lnbc-${i}`, r_hash: `0${i}` })
            );
        const accepted = await Promise.all(responses.slice(0, 5));
        accepted.forEach((response: any) =>
            expect(response.error).toBeUndefined()
        );
        expect(inFlight(store, connection)).toBeUndefined();
    });

    it('counts requests in flight toward the pending invoice cap', async () => {
        const { store, connection } = setup(
            Array.from({ length: 9 }, (_, i) =>
                makePendingMakeInvoiceActivity(
                    `lnbc-active-${i}`,
                    new Date('2099-01-01T00:00:00Z')
                )
            )
        );
        const first = deferred();
        (BackendUtils.createInvoice as jest.Mock).mockReturnValueOnce(
            first.promise
        );

        const a = request(store, connection);
        const b = request(store, connection);
        await flushMicrotasks();

        expect(BackendUtils.createInvoice).toHaveBeenCalledTimes(1);
        expect((await b).error?.code).toBe(Nip47ErrorCode.RATE_LIMITED);

        first.resolve({ payment_request: 'lnbc-first', r_hash: 'aa' });
        expect((await a).error).toBeUndefined();
    });

    it('releases the slot when the backend fails', async () => {
        const { store, connection } = setup();
        (BackendUtils.createInvoice as jest.Mock).mockRejectedValueOnce(
            new Error('backend down')
        );

        const failed = await request(store, connection);

        expect(failed.error?.code).toBe(Nip47ErrorCode.INTERNAL_ERROR);
        expect(inFlight(store, connection)).toBeUndefined();

        (BackendUtils.createInvoice as jest.Mock).mockResolvedValueOnce({
            payment_request: 'lnbc-next',
            r_hash: 'bb'
        });
        expect((await request(store, connection)).error).toBeUndefined();
    });

    it('releases the slot when a request in flight fails later', async () => {
        const { store, connection } = setup();
        const held = deferred();
        (BackendUtils.createInvoice as jest.Mock).mockReturnValueOnce(
            held.promise
        );

        const first = request(store, connection);
        await flushMicrotasks();
        expect(inFlight(store, connection)).toBe(1);

        held.reject(new Error('timeout'));
        await first;

        expect(inFlight(store, connection)).toBeUndefined();
    });

    it('keeps the in-flight counts of connections apart', async () => {
        const { store, connection } = setup();
        const other = addConnection(store, {
            id: 'conn-other',
            permissions: ['make_invoice']
        });
        const held = Array.from({ length: 5 }, deferred);
        held.forEach((d) =>
            (BackendUtils.createInvoice as jest.Mock).mockReturnValueOnce(
                d.promise
            )
        );
        const burst = Array.from({ length: 5 }, () =>
            request(store, connection)
        );
        await flushMicrotasks();

        (BackendUtils.createInvoice as jest.Mock).mockResolvedValueOnce({
            payment_request: 'lnbc-other',
            r_hash: 'cc'
        });
        expect((await request(store, other)).error).toBeUndefined();

        held.forEach((d, i) =>
            d.resolve({ payment_request: `lnbc-${i}`, r_hash: `0${i}` })
        );
        await Promise.all(burst);
    });
});

describe('NostrWalletConnectStore make_invoice invoice isolation', () => {
    const deferred = () => {
        let resolve: (value: any) => void = () => {};
        const promise = new Promise((r) => (resolve = r));
        return { promise, resolve };
    };

    const setup = () => {
        const invoicesStore = new InvoicesStore(
            { settings: {} } as any,
            { resetFee: jest.fn(), flow_error: false } as any,
            {} as any,
            {} as any
        );
        (invoicesStore as any).getInvoices = jest.fn().mockResolvedValue([]);
        const { store } = createStore({ invoicesStore });
        const connection = addConnection(store, {
            permissions: ['make_invoice']
        });
        return { store, connection, invoicesStore };
    };

    beforeEach(() => {
        (BackendUtils.supportsDescriptionHashInvoices as jest.Mock)
            .mockReset()
            .mockReturnValue(false);
        (BackendUtils.supportsDescriptionHashOnlyInvoices as jest.Mock)
            .mockReset()
            .mockReturnValue(true);
        jest.spyOn(
            NostrConnectUtils,
            'decodeInvoiceTagsForMakeInvoice'
        ).mockImplementation(async (_paymentRequest, rHash) => ({
            paymentHash: rHash || '',
            descriptionHash: '',
            expiryTime: 4_000_000_000
        }));
        jest.spyOn(NostrConnectUtils, 'notifyNwcInvoiceReady').mockReturnValue(
            undefined as any
        );
    });

    it('answers overlapping make_invoice requests with their own invoices', async () => {
        const { store, connection } = setup();
        const first = deferred();
        const second = deferred();
        (BackendUtils.createInvoice as jest.Mock)
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);

        const a = (store as any).handleMakeInvoice(connection, {
            amount: 1000_000
        });
        const b = (store as any).handleMakeInvoice(connection, {
            amount: 2000_000
        });
        await flushMicrotasks();
        // both backend calls finish in the same tick
        first.resolve({ payment_request: 'lnbc-first', r_hash: 'aa' });
        second.resolve({ payment_request: 'lnbc-second', r_hash: 'bb' });

        const [responseA, responseB] = await Promise.all([a, b]);
        expect(responseA.error).toBeUndefined();
        expect(responseB.error).toBeUndefined();
        expect(responseA.result.invoice).toBe('lnbc-first');
        expect(responseB.result.invoice).toBe('lnbc-second');
    });

    it('answers with the payment hash of the invoice, not the backend r_hash encoding', async () => {
        const { store, connection } = setup();
        // BOLT11 spec example, the same vector as utils/LncPayUtils.test.ts
        const invoice =
            'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr';
        const hex =
            '0001020304050607080900010203040506070809000102030405060708090102';
        // LND REST returns r_hash as base64
        (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
            payment_request: invoice,
            r_hash: Buffer.from(hex, 'hex').toString('base64')
        });
        // the real decoder, not the stub of the other tests
        jest.spyOn(
            NostrConnectUtils,
            'decodeInvoiceTagsForMakeInvoice'
        ).mockRestore();

        const response = await (store as any).handleMakeInvoice(connection, {
            amount: 250_000_000
        });

        expect(response.result.payment_hash).toBe(hex);
        expect(connection.activity[0].paymentHash).toBe(hex);
    });

    it('rejects a description_hash request on a backend that cannot set it', async () => {
        const { store, connection } = setup();
        (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
            payment_request: 'lnbc-plain',
            r_hash: 'ee'
        });

        const response = await (store as any).handleMakeInvoice(connection, {
            amount: 1000_000,
            description_hash: 'ab'.repeat(32)
        });

        expect(response.error?.code).toBe(Nip47ErrorCode.NOT_IMPLEMENTED);
        expect(BackendUtils.createInvoice).not.toHaveBeenCalled();
        expect(connection.activity).toHaveLength(0);
    });

    describe('on a backend that can set a description hash', () => {
        const HASH = 'ab'.repeat(32);

        beforeEach(() => {
            (
                BackendUtils.supportsDescriptionHashInvoices as jest.Mock
            ).mockReturnValue(true);
        });

        it('makes the invoice with the hash and records it', async () => {
            const { store, connection } = setup();
            (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
                payment_request: 'lnbc-hash',
                r_hash: 'dd'
            });

            const response = await (store as any).handleMakeInvoice(
                connection,
                {
                    amount: 21_000,
                    description: 'zap',
                    description_hash: HASH
                }
            );

            expect(response.error).toBeUndefined();
            expect(response.result.invoice).toBe('lnbc-hash');
            expect(BackendUtils.createInvoice).toHaveBeenCalledWith(
                expect.objectContaining({
                    memo: 'zap',
                    description_hash: HASH
                })
            );
            expect(connection.activity).toHaveLength(1);
        });

        // An LSP would wrap the invoice in its own, which does not carry
        // the hash
        it('makes the invoice without an LSP', async () => {
            const { store, connection, invoicesStore } = setup();
            const createUnifiedInvoice = jest.spyOn(
                invoicesStore,
                'createUnifiedInvoice'
            );
            (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
                payment_request: 'lnbc-hash',
                r_hash: 'dd'
            });

            const response = await (store as any).handleMakeInvoice(
                connection,
                {
                    amount: 21_000,
                    description: 'zap',
                    description_hash: HASH
                }
            );

            expect(response.error).toBeUndefined();
            expect(createUnifiedInvoice).toHaveBeenCalledWith(
                expect.objectContaining({
                    descriptionHash: HASH,
                    noLsp: true
                })
            );
        });

        it('accepts the hash in uppercase hex', async () => {
            const { store, connection } = setup();
            (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
                payment_request: 'lnbc-hash',
                r_hash: 'dd'
            });

            const response = await (store as any).handleMakeInvoice(
                connection,
                { amount: 21_000, description_hash: HASH.toUpperCase() }
            );

            expect(response.error).toBeUndefined();
        });

        it.each(['zz'.repeat(32), 'ab'.repeat(31), 'ab'.repeat(33), 'xyz'])(
            'refuses the hash %p, which is not 32 bytes of hex, before any backend call',
            async (descriptionHash) => {
                const { store, connection } = setup();

                const response = await (store as any).handleMakeInvoice(
                    connection,
                    { amount: 21_000, description_hash: descriptionHash }
                );

                expect(response.error?.code).toBe(Nip47ErrorCode.OTHER);
                expect(BackendUtils.createInvoice).not.toHaveBeenCalled();
                expect(connection.activity).toHaveLength(0);
            }
        );

        // test() reads an array as its string, and CLN's toLowerCase threw
        it.each([[['ab'.repeat(32)]], [12345]])(
            'refuses a hash %p that is not a string, with a reply',
            async (descriptionHash) => {
                const { store, connection } = setup();

                const response = await (store as any).handleMakeInvoice(
                    connection,
                    { amount: 21_000, description_hash: descriptionHash }
                );

                expect(response.error?.code).toBe(Nip47ErrorCode.OTHER);
                expect(BackendUtils.createInvoice).not.toHaveBeenCalled();
            }
        );

        // LNbits sends description_hash: null with every plain request
        it.each([null, ''])(
            'still makes a plain invoice when description_hash is %p',
            async (descriptionHash) => {
                const { store, connection } = setup();
                (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
                    payment_request: 'lnbc-plain',
                    r_hash: 'ee'
                });

                const response = await (store as any).handleMakeInvoice(
                    connection,
                    { amount: 21_000, description_hash: descriptionHash }
                );

                expect(response.error).toBeUndefined();
                expect(
                    (BackendUtils.createInvoice as jest.Mock).mock.calls[0][0]
                ).not.toHaveProperty('description_hash');
            }
        );

        // CLN hashes the description it is sent, so it needs that text
        describe('that needs the description the hash was made from', () => {
            const DESCRIPTION = 'zap';
            const DESCRIPTION_HASH = createHash('sha256')
                .update(DESCRIPTION)
                .digest('hex');

            beforeEach(() => {
                (
                    BackendUtils.supportsDescriptionHashOnlyInvoices as jest.Mock
                ).mockReturnValue(false);
            });

            it.each([
                ['no description', undefined],
                ['another description', 'not the zap']
            ])(
                'refuses the hash with %s as not implemented, before any backend call',
                async (_, description) => {
                    const { store, connection } = setup();

                    const response = await (store as any).handleMakeInvoice(
                        connection,
                        {
                            amount: 21_000,
                            description,
                            description_hash: DESCRIPTION_HASH
                        }
                    );

                    expect(response.error?.code).toBe(
                        Nip47ErrorCode.NOT_IMPLEMENTED
                    );
                    expect(BackendUtils.createInvoice).not.toHaveBeenCalled();
                    expect(connection.activity).toHaveLength(0);
                }
            );

            // a missing description is sent as '', which CLN can hash
            it('makes the invoice for the hash of an empty description', async () => {
                const { store, connection } = setup();
                (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
                    payment_request: 'lnbc-empty',
                    r_hash: 'dd'
                });
                const emptyHash = createHash('sha256').update('').digest('hex');

                const response = await (store as any).handleMakeInvoice(
                    connection,
                    { amount: 21_000, description_hash: emptyHash }
                );

                expect(response.error).toBeUndefined();
                expect(BackendUtils.createInvoice).toHaveBeenCalledWith(
                    expect.objectContaining({
                        memo: '',
                        description_hash: emptyHash
                    })
                );
            });

            it.each([DESCRIPTION_HASH, DESCRIPTION_HASH.toUpperCase()])(
                'makes the invoice when the description hashes to %p',
                async (descriptionHash) => {
                    const { store, connection } = setup();
                    (BackendUtils.createInvoice as jest.Mock).mockResolvedValue(
                        { payment_request: 'lnbc-hash', r_hash: 'dd' }
                    );

                    const response = await (store as any).handleMakeInvoice(
                        connection,
                        {
                            amount: 21_000,
                            description: DESCRIPTION,
                            description_hash: descriptionHash
                        }
                    );

                    expect(response.error).toBeUndefined();
                    expect(BackendUtils.createInvoice).toHaveBeenCalledWith(
                        expect.objectContaining({
                            memo: DESCRIPTION,
                            description_hash: descriptionHash
                        })
                    );
                }
            );
        });
    });

    // LNbits sends description_hash: null with every plain invoice request
    it.each([null, ''])(
        'still makes an invoice when description_hash is %p',
        async (descriptionHash) => {
            const { store, connection } = setup();
            (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
                payment_request: 'lnbc-plain',
                r_hash: 'ff'
            });

            const response = await (store as any).handleMakeInvoice(
                connection,
                { amount: 1000_000, description_hash: descriptionHash }
            );

            expect(response.error).toBeUndefined();
            expect(response.result.invoice).toBe('lnbc-plain');
        }
    );

    it('answers RATE_LIMITED without calling the backend when a limit is hit', async () => {
        const { store, connection } = setup();
        jest.spyOn(store as any, 'checkMakeInvoiceLimits').mockReturnValue(
            NostrConnectUtils.createNip47Error(
                'limit reached',
                Nip47ErrorCode.RATE_LIMITED
            )
        );

        const response = await (store as any).handleMakeInvoice(connection, {
            amount: 1000_000
        });

        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.RATE_LIMITED);
        expect(BackendUtils.createInvoice).not.toHaveBeenCalled();
        expect(connection.activity).toHaveLength(0);
    });

    it.each([{}, { paymentRequest: '' }, { paymentRequest: 42 }, undefined])(
        'answers INTERNAL_ERROR when the invoice comes back as %p',
        async (invoiceResult) => {
            const { store, connection, invoicesStore } = setup();
            (invoicesStore as any).createUnifiedInvoice = jest
                .fn()
                .mockResolvedValue(invoiceResult);

            const response = await (store as any).handleMakeInvoice(
                connection,
                { amount: 1000_000 }
            );

            expect(response.result).toBeUndefined();
            expect(response.error?.code).toBe(Nip47ErrorCode.INTERNAL_ERROR);
            // the missing invoice is reported as such, not as a TypeError
            expect(response.error?.message).toBe(
                'stores.NostrWalletConnectStore.error.failedToCreateInvoice'
            );
            expect(connection.activity).toHaveLength(0);
        }
    );

    it.each([undefined, null])(
        'answers a make_invoice request with %p params with an error',
        async (request) => {
            const { store, connection } = setup();

            const response = await (store as any).handleMakeInvoice(
                connection,
                request
            );

            expect(response.result).toBeUndefined();
            expect(response.error?.code).toBe(Nip47ErrorCode.INTERNAL_ERROR);
        }
    );

    it('does not replace the invoice shown on the Receive screen', async () => {
        const { store, connection, invoicesStore } = setup();
        invoicesStore.payment_request = 'lnbc-on-screen';
        (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
            payment_request: 'lnbc-nwc',
            r_hash: 'cc'
        });

        const response = await (store as any).handleMakeInvoice(connection, {
            amount: 1000_000
        });

        expect(response.result.invoice).toBe('lnbc-nwc');
        expect(invoicesStore.payment_request).toBe('lnbc-on-screen');
    });

    it('never fetches an on-chain address, even when the backend can receive on-chain', async () => {
        const { store, connection, invoicesStore } = setup();
        (BackendUtils.supportsOnchainReceiving as jest.Mock).mockReturnValue(
            true
        );
        invoicesStore.payment_request = 'lnbc-on-screen';
        invoicesStore.onChainAddress = 'bcrt1-on-screen';
        const getNewAddress = jest.fn().mockResolvedValue('bcrt1-nwc');
        (invoicesStore as any).getNewAddress = getNewAddress;
        (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
            payment_request: 'lnbc-nwc',
            r_hash: 'dd'
        });

        try {
            const response = await (store as any).handleMakeInvoice(
                connection,
                { amount: 1000_000 }
            );

            expect(response.result.invoice).toBe('lnbc-nwc');
            expect(getNewAddress).not.toHaveBeenCalled();
            expect(invoicesStore.onChainAddress).toBe('bcrt1-on-screen');
            expect(invoicesStore.payment_request).toBe('lnbc-on-screen');
        } finally {
            (
                BackendUtils.supportsOnchainReceiving as jest.Mock
            ).mockReturnValue(false);
        }
    });

    it('returns the backend error when the invoice cannot be created', async () => {
        const { store, connection, invoicesStore } = setup();
        (BackendUtils.createInvoice as jest.Mock).mockResolvedValue({
            error: true,
            message: 'node offline'
        });

        const response = await (store as any).handleMakeInvoice(connection, {
            amount: 1000_000
        });

        expect(response.error?.code).toBe(Nip47ErrorCode.INTERNAL_ERROR);
        expect(response.error?.message).toBe('node offline');
        expect(invoicesStore.error_msg).toBeFalsy();
        expect(connection.activity).toHaveLength(0);
    });
});

describe('NostrWalletConnectStore make_invoice from Cashu', () => {
    const deferred = () => {
        let resolve: (value: any) => void = () => {};
        const promise = new Promise((r) => (resolve = r));
        return { promise, resolve };
    };

    const MINT = 'https://mint.example';

    const setup = () => {
        const cashuStore = new CashuStore(
            { implementation: 'lnd', lndDir: 'node1', settings: {} } as any,
            {} as any,
            {} as any,
            {} as any
        );
        cashuStore.mintUrls = [MINT];
        cashuStore.selectedMintUrl = MINT;
        cashuStore.cashuWallets = {
            [MINT]: { walletId: MINT, pubkey: '', errorConnecting: false }
        } as any;
        cashuStore.invoices = [];
        const { store } = createStore({ cashuStore });
        // isCashuConfigured is a computed, so satisfy its inputs rather
        // than trying to redefine it
        store.cashuEnabled = true;
        const connection = addConnection(store, {
            permissions: ['make_invoice']
        });
        return { store, connection, cashuStore };
    };

    beforeEach(() => {
        (BackendUtils.supportsDescriptionHashInvoices as jest.Mock)
            .mockReset()
            .mockReturnValue(false);
        (BackendUtils.supportsDescriptionHashOnlyInvoices as jest.Mock)
            .mockReset()
            .mockReturnValue(true);
        jest.spyOn(
            NostrConnectUtils,
            'decodeInvoiceTagsForMakeInvoice'
        ).mockResolvedValue({
            paymentHash: '',
            descriptionHash: '',
            expiryTime: 4_000_000_000
        } as any);
        jest.spyOn(NostrConnectUtils, 'notifyNwcInvoiceReady').mockReturnValue(
            undefined as any
        );
    });

    it('rejects a description_hash request without making a Cashu invoice, even on a backend that can set it', async () => {
        (
            BackendUtils.supportsDescriptionHashInvoices as jest.Mock
        ).mockReturnValue(true);
        const { store, connection, cashuStore } = setup();
        cashuStore.createInvoice = jest.fn();

        const response = await (store as any).handleMakeInvoice(connection, {
            amount: 1000_000,
            description_hash: 'ab'.repeat(32)
        });

        expect(response.error?.code).toBe(Nip47ErrorCode.NOT_IMPLEMENTED);
        expect(cashuStore.createInvoice).not.toHaveBeenCalled();
        expect(connection.activity).toHaveLength(0);
    });

    it.each([{}, undefined])(
        'answers FAILED_TO_CREATE_INVOICE when the Cashu invoice comes back as %p',
        async (cashuInvoice) => {
            const { store, connection, cashuStore } = setup();
            cashuStore.createInvoice = jest
                .fn()
                .mockResolvedValue(cashuInvoice);

            const response = await (store as any).handleMakeInvoice(
                connection,
                { amount: 1000_000 }
            );

            expect(response.result).toBeUndefined();
            expect(response.error?.code).toBe(
                Nip47ErrorCode.FAILED_TO_CREATE_INVOICE
            );
            // a mint error resolves undefined: report the missing invoice,
            // not a TypeError from reading it
            expect(response.error?.message).toBe(
                'stores.NostrWalletConnectStore.error.failedToCreateCashuInvoice'
            );
            expect(connection.activity).toHaveLength(0);
        }
    );

    it('answers overlapping make_invoice requests with their own invoices', async () => {
        const { store, connection, cashuStore } = setup();
        const first = deferred();
        const second = deferred();
        const createMintQuote = jest
            .fn()
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);
        cashuStore.createMintQuoteCDK = createMintQuote;
        const quote = (id: string, request: string) => ({
            id,
            request,
            state: 'Unpaid',
            expiry: 4_000_000_000
        });

        const a = (store as any).handleMakeInvoice(connection, {
            amount: 1000_000
        });
        const b = (store as any).handleMakeInvoice(connection, {
            amount: 2000_000
        });
        await flushMicrotasks();
        expect(createMintQuote).toHaveBeenCalledTimes(2);
        // the second request finishes first, so the first one is the
        // superseded call when its quote arrives
        second.resolve(quote('quote-second', 'lnbc-second'));
        first.resolve(quote('quote-first', 'lnbc-first'));

        const [responseA, responseB] = await Promise.all([a, b]);
        expect(responseA.error).toBeUndefined();
        expect(responseB.error).toBeUndefined();
        expect(responseA.result.invoice).toBe('lnbc-first');
        expect(responseB.result.invoice).toBe('lnbc-second');
        expect(connection.activity.map((entry) => entry.id).sort()).toEqual([
            'lnbc-first',
            'lnbc-second'
        ]);
    });

    it('list_transactions lists a Cashu invoice that was paid at the mint', async () => {
        const { store, connection, cashuStore } = setup();
        const request = 'lnbc1list-pending-cashu';
        const cashuInvoice = (paid: boolean) =>
            new CashuInvoice({
                quote: 'quote-list',
                request,
                state: paid ? 'PAID' : 'UNPAID',
                paid,
                mintUrl: MINT,
                expiry: Math.floor(Date.now() / 1000) + 3600
            } as any);
        connection.activity = [
            {
                id: request,
                type: 'make_invoice',
                payment_source: 'cashu',
                status: 'pending',
                satAmount: 1000,
                invoice: cashuInvoice(false),
                createdAt: new Date(Date.now() - 60_000)
            }
        ] as any;
        const checkInvoicePaid = jest
            .spyOn(cashuStore, 'checkInvoicePaid')
            .mockResolvedValue({
                isPaid: true,
                amtSat: '1000',
                updatedInvoice: cashuInvoice(true)
            } as any);

        const response = await (store as any).handleListTransactions(
            connection,
            {}
        );

        expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
        expect(response.error).toBeUndefined();
        expect(response.result.transactions).toHaveLength(1);
        expect(response.result.transactions[0]).toMatchObject({
            type: 'incoming',
            state: 'settled'
        });
        expect(connection.activity[0].status).toBe('success');
    });
});

// CDK can hold a balance at a mint that is not in mintUrls (#6085). No send
// or pay flow draws from it, so NWC does not offer it.
describe('NostrWalletConnectStore Cashu balance at unlisted mints', () => {
    const MINT = 'https://mint.example';
    const UNLISTED = 'https://unlisted.mint';
    const invoice = 'lnbc1cashuunlistedmint';

    const setup = (permissions: string[]) => {
        const cashuStore = new CashuStore(
            { implementation: 'lnd', lndDir: 'node1', settings: {} } as any,
            {} as any,
            {} as any,
            {} as any
        );
        cashuStore.mintUrls = [MINT];
        cashuStore.selectedMintUrl = MINT;
        cashuStore.cashuWallets = {
            [MINT]: { walletId: MINT, pubkey: '', errorConnecting: false }
        } as any;
        cashuStore.mintBalances = { [MINT]: 1000, [UNLISTED]: 5000 };
        cashuStore.totalBalanceSats = 6000;
        const { store } = createStore({ cashuStore });
        // isCashuConfigured is a computed, so satisfy its inputs rather
        // than trying to redefine it
        store.cashuEnabled = true;
        const connection = addConnection(store, { permissions });
        return { store, connection, cashuStore };
    };

    it('leaves it out of get_balance', async () => {
        const { store, connection } = setup(['get_balance']);

        const response = await (store as any).handleGetBalance(connection);

        expect(response.result.balance).toBe(1_000_000);
    });

    // getPayReq plans from listed mints only and refuses this amount first,
    // so the plan here has no error to reach the balance pre-check
    it('refuses a pay_invoice only that balance could cover, before the melt', async () => {
        const { store, connection, cashuStore } = setup(['pay_invoice']);
        jest.spyOn(
            NostrConnectUtils,
            'getPayInvoiceAmountSats'
        ).mockResolvedValue(3000);
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: invoice,
            paymentHash: hex64('6'),
            descriptionHash: '',
            description: '',
            amount: 3000,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(cashuStore, 'getPayReq').mockResolvedValue({
            paymentRequest: invoice,
            payReq: new Invoice({
                payment_request: invoice,
                num_satoshis: '3000'
            } as any),
            meltQuote: { quote: 'quote-1', amount: 3000, fee_reserve: 2 },
            meltQuotes: [],
            plannerSkips: [],
            feeEstimate: 2,
            mintBalance: 1000,
            amount: 3000
        } as any);
        const pay = jest
            .spyOn(cashuStore, 'payLnInvoiceFromEcash')
            .mockResolvedValue(undefined as any);

        const response = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toEqual({
            code: Nip47ErrorCode.INSUFFICIENT_BALANCE,
            message:
                'stores.NostrWalletConnectStore.error.cashuInsufficientBalance'
        });
        expect(pay).not.toHaveBeenCalled();
    });

    it('leaves it out of the max budget', async () => {
        const { store } = setup([]);

        await store.loadMaxBudget();

        expect(store.maxBudgetSource).toBe('cashu');
        expect(store.maxBudgetLimit).toBe(1000);
    });
});

describe('NostrWalletConnectStore activity prune', () => {
    it('never prunes unresolved pay_invoice entries when trimming the activity log', () => {
        const { store } = createStore();
        const oldest = new Date('2024-01-01T00:00:00Z');
        const activity = [
            {
                id: 'lnbc-pending-pay',
                type: 'pay_invoice' as const,
                payment_source: 'lightning' as const,
                status: 'pending' as const,
                satAmount: 1000,
                createdAt: oldest
            },
            ...Array.from({ length: 99 }, (_, i) => ({
                id: `lnbc-make-${i}`,
                type: 'make_invoice' as const,
                payment_source: 'lightning' as const,
                status: 'success' as const,
                createdAt: new Date(oldest.getTime() + (i + 1) * 1000)
            }))
        ];
        const connection = addConnection(store, { activity });
        connection.activity.push({
            id: 'lnbc-make-new',
            type: 'make_invoice',
            payment_source: 'lightning',
            status: 'success',
            createdAt: new Date('2024-06-01T00:00:00Z')
        });

        (store as any).pruneConnectionActivity(connection);

        expect(connection.activity).toHaveLength(100);
        expect(
            connection.activity.find((a) => a.id === 'lnbc-pending-pay')
        ).toBeDefined();
        expect(
            connection.activity.find((a) => a.id === 'lnbc-make-0')
        ).toBeUndefined();
        expect(connection.pendingSpendSats).toBe(1000);
    });

    it('never prunes timeout-failed pay_invoice entries awaiting reconcile', () => {
        const { store } = createStore();
        const oldest = new Date('2024-01-01T00:00:00Z');
        const activity = [
            {
                id: 'lnbc-timeout-failed-pay',
                type: 'pay_invoice' as const,
                payment_source: 'lightning' as const,
                status: 'failed' as const,
                satAmount: 1000,
                error: 'views.SendingLightning.paymentTimedOut',
                createdAt: oldest
            },
            ...Array.from({ length: 99 }, (_, i) => ({
                id: `lnbc-make-${i}`,
                type: 'make_invoice' as const,
                payment_source: 'lightning' as const,
                status: 'success' as const,
                createdAt: new Date(oldest.getTime() + (i + 1) * 1000)
            }))
        ];
        const connection = addConnection(store, { activity });
        connection.activity.push({
            id: 'lnbc-make-new',
            type: 'make_invoice',
            payment_source: 'lightning',
            status: 'success',
            createdAt: new Date('2024-06-01T00:00:00Z')
        });

        (store as any).pruneConnectionActivity(connection);

        expect(connection.activity).toHaveLength(100);
        expect(
            connection.activity.find((a) => a.id === 'lnbc-timeout-failed-pay')
        ).toBeDefined();
    });

    it('never prunes a pending cashu pay_invoice hold', () => {
        const { store } = createStore();
        const oldest = new Date('2024-01-01T00:00:00Z');
        const connection = addConnection(store, {
            activity: [
                {
                    id: 'lnbc-pending-cashu-pay',
                    type: 'pay_invoice' as const,
                    payment_source: 'cashu' as const,
                    status: 'pending' as const,
                    satAmount: 1000,
                    feeLimitSats: 5,
                    createdAt: oldest
                },
                ...Array.from({ length: 100 }, (_, i) => ({
                    id: `lnbc-make-${i}`,
                    type: 'make_invoice' as const,
                    payment_source: 'lightning' as const,
                    status: 'success' as const,
                    createdAt: new Date(oldest.getTime() + (i + 1) * 1000)
                }))
            ]
        });

        (store as any).pruneConnectionActivity(connection);

        expect(
            connection.activity.find((a) => a.id === 'lnbc-pending-cashu-pay')
        ).toBeDefined();
        expect(connection.pendingSpendSats).toBe(1005);
    });

    it('stops pruning when every activity entry is still pending', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: Array.from({ length: 101 }, (_, i) => ({
                id: `lnbc-pending-${i}`,
                type: 'pay_invoice' as const,
                payment_source: 'lightning' as const,
                status: 'pending' as const,
                satAmount: 1,
                createdAt: new Date(2024, 0, 1, 0, 0, i)
            }))
        });

        (store as any).pruneConnectionActivity(connection);

        expect(connection.activity).toHaveLength(101);
    });

    it('prunes expired pending make_invoice entries past the cap', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: Array.from({ length: 150 }, (_, i) =>
                makePendingMakeInvoiceActivity(
                    `lnbc-expired-${i}`,
                    new Date('2020-01-01T00:00:00Z'),
                    { createdAt: new Date(2024, 0, 1, 0, 0, i) }
                )
            )
        });
        // the outstanding cap never trips, so the client keeps creating:
        expect((store as any).checkMakeInvoiceLimits(connection)).toBeNull();
        (store as any).pruneConnectionActivity(connection);
        expect(connection.activity.length).toBeLessThanOrEqual(100);
    });
});

describe('NostrWalletConnectStore pay_invoice hold release', () => {
    const hour = 60 * 60 * 1000;

    function pendingPayInvoice(
        invoice: string,
        overrides: Record<string, unknown> = {}
    ) {
        return {
            id: invoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'pending',
            satAmount: 10000,
            createdAt: new Date(Date.now() - 2 * hour),
            ...overrides
        };
    }

    it('frees the budget held by a pay_invoice pending for over an hour', async () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [pendingPayInvoice('lnbc1stuck')]
        });
        expect(connection.canSpend(1)).toBe(false);

        expect(store.releasePayInvoiceHold(connection.id, 'lnbc1stuck')).toBe(
            true
        );

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.activity[0].isHoldReleased).toBe(true);
        expect(connection.canSpend(10000)).toBe(true);

        // the release is saved with the connection
        await jest.advanceTimersByTimeAsync(1000);
        expect(persistedConnections()[0].activity[0].isHoldReleased).toBe(true);
    });

    it('refreshes the budget limits when a hold is released, and not when it is kept', () => {
        const { store } = createStore();
        const refresh = jest.spyOn(store as any, 'scheduleMaxBudgetRefresh');
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                pendingPayInvoice('lnbc1stuck'),
                pendingPayInvoice('lnbc1recent', {
                    createdAt: new Date(Date.now() - hour + 60_000)
                })
            ]
        });

        store.releasePayInvoiceHold(connection.id, 'lnbc1recent');
        expect(refresh).not.toHaveBeenCalled();

        store.releasePayInvoiceHold(connection.id, 'lnbc1stuck');
        expect(refresh).toHaveBeenCalledTimes(1);
    });

    it('keeps the hold of a pay_invoice pending for less than an hour', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                pendingPayInvoice('lnbc1recent', {
                    createdAt: new Date(Date.now() - hour + 60_000)
                })
            ]
        });

        expect(store.releasePayInvoiceHold(connection.id, 'lnbc1recent')).toBe(
            false
        );

        expect(connection.activity[0].isHoldReleased).toBeUndefined();
        expect(connection.canSpend(1)).toBe(false);
    });

    it('releases nothing for an unknown connection or payment', () => {
        const { store } = createStore();
        const connection = addConnection(store, {
            activity: [pendingPayInvoice('lnbc1stuck')]
        });

        expect(store.releasePayInvoiceHold('missing', 'lnbc1stuck')).toBe(
            false
        );
        expect(store.releasePayInvoiceHold(connection.id, 'lnbc1missing')).toBe(
            false
        );
        expect(connection.activity[0].isHoldReleased).toBeUndefined();
    });

    it('debits a released pay_invoice that the node later lists as settled, even past the budget', async () => {
        const invoice = 'lnbc1released-settles';
        const payments: Payment[] = [];
        const { store } = createStore({
            paymentsStore: {
                payments,
                getPayments: jest.fn(async () => payments)
            }
        });
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [pendingPayInvoice(invoice)]
        });
        store.releasePayInvoiceHold(connection.id, invoice);
        // the freed budget is spent on another payment
        connection.trackSpending(8000);

        payments.push(
            new Payment({
                payment_request: invoice,
                payment_hash: hex64('d'),
                status: 'SUCCEEDED',
                value_sat: 10000,
                fee_sat: '20',
                payment_preimage: hex64('8')
            })
        );
        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(18020);
        expect(connection.budgetLimitReached).toBe(true);
    });

    it('marks a released pay_invoice failed once the node lists it as failed', async () => {
        const invoice = 'lnbc1released-fails';
        const payments = [
            new Payment({
                payment_request: invoice,
                payment_hash: hex64('c'),
                status: 'FAILED',
                value_sat: 10000,
                failure_reason: 'FAILURE_REASON_NO_ROUTE'
            })
        ];
        const { store } = createStore({
            paymentsStore: {
                payments,
                getPayments: jest.fn(async () => payments)
            }
        });
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [pendingPayInvoice(invoice)]
        });
        store.releasePayInvoiceHold(connection.id, invoice);

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.canSpend(10000)).toBe(true);
    });
});

describe('NostrWalletConnectStore timeout-failed pay_invoice reconcile', () => {
    function storeWithNodePayments(payments: Payment[]) {
        return createStore({
            paymentsStore: {
                payments,
                getPayments: jest.fn(async () => payments)
            }
        });
    }

    function timeoutFailedActivity(
        invoice: string,
        overrides: Record<string, unknown> = {}
    ) {
        return {
            id: invoice,
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'failed',
            satAmount: 10000,
            error: 'views.SendingLightning.paymentTimedOut',
            createdAt: new Date(Date.now() - 60_000),
            ...overrides
        };
    }

    const staleCreatedAt = () =>
        new Date(
            Date.now() -
                NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS -
                1000
        );

    it('debits a timeout-failed pay_invoice once the node later shows settlement', async () => {
        const invoice = 'lnbc1timeout-missed-debit';
        const paymentHash = hex64('e');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 10000,
                fee_sat: '50',
                payment_preimage: hex64('9')
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        expect(connection.canSpend(10000)).toBe(true);

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(10050);
        expect(connection.canSpend(1)).toBe(false);
    });

    // The connections list reloads the connections on every focus. The
    // reload keeps the in-memory objects, so the debit is not lost
    it('debits the stored connection when a reload lands while the node payments are fetched', async () => {
        const invoice = 'lnbc1timeout-reload-during-fetch';
        const paymentHash = hex64('5');
        const paymentsStore = {
            payments: [] as Payment[],
            getPayments: jest.fn(async () => [])
        };
        const {
            store,
            connections: [connection]
        } = await startService(
            [
                {
                    maxAmountSats: 20000,
                    activity: [timeoutFailedActivity(invoice, { paymentHash })]
                }
            ],
            { paymentsStore }
        );
        // Let the next reconcile fetch from the node again
        (store as any).lastPendingPaymentStatusFetchByConnection.clear();
        const fetched = holdNextCall<Payment[]>(paymentsStore.getPayments);

        const reconcile = (store as any).reconcilePendingPayInvoiceActivities(
            connection
        );
        await fetched.entered;
        await store.loadConnections();
        const [reloaded] = store.connections;
        expect(reloaded).toBe(connection);
        paymentsStore.payments = [
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 10000,
                fee_sat: '50',
                payment_preimage: hex64('9')
            })
        ];
        fetched.release(paymentsStore.payments);
        expect(await reconcile).toBe(true);

        expect(store.connections[0]).toBe(reloaded);
        expect(reloaded.activity[0].status).toBe('success');
        expect(reloaded.totalSpendSats).toBe(10050);
        await jest.advanceTimersByTimeAsync(1000);
        expect(persistedConnections()[0].totalSpendSats).toBe(10050);
    });

    it('debits a fractional listed amount and fee rounded up when the activity has no amount', async () => {
        const invoice = 'lnbc1timeout-fractional-amount';
        const paymentHash = hex64('d');
        // CLN lists the exact amount: 2999 msat paid with a 1500 msat fee
        const { store } = storeWithNodePayments([
            new Payment({
                bolt11: invoice,
                payment_hash: paymentHash,
                status: 'complete',
                amount_msat: '2999msat',
                amount_sent_msat: '4499msat',
                payment_preimage: hex64('9')
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                timeoutFailedActivity(invoice, {
                    paymentHash,
                    satAmount: undefined
                })
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(5);
    });

    it('lists a payment settled while the connections were reloaded with list_transactions', async () => {
        const invoice = 'lnbc1timeout-list-during-reload';
        const paymentHash = hex64('5');
        const paymentsStore = {
            payments: [] as Payment[],
            getPayments: jest.fn(async () => [])
        };
        const {
            store,
            connections: [connection]
        } = await startService(
            [
                {
                    maxAmountSats: 20000,
                    activity: [timeoutFailedActivity(invoice, { paymentHash })]
                }
            ],
            { paymentsStore }
        );
        (store as any).lastPendingPaymentStatusFetchByConnection.clear();
        const fetched = holdNextCall<Payment[]>(paymentsStore.getPayments);

        const listing = (store as any).handleListTransactions(connection, {});
        await fetched.entered;
        await store.loadConnections();
        paymentsStore.payments = [
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 10000,
                fee_sat: '50',
                payment_preimage: hex64('9')
            })
        ];
        fetched.release(paymentsStore.payments);
        const listed = await listing;

        expect(store.connections[0].activity[0].status).toBe('success');
        expect(listed.result.transactions.map((tx: any) => tx.state)).toEqual([
            'settled'
        ]);
    });

    it('promotes a timeout-failed pay_invoice to pending when the node still shows in-flight', async () => {
        const invoice = 'lnbc1timeout-still-inflight';
        const paymentHash = hex64('f');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'IN_FLIGHT',
                payment_preimage: hex64('0')
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(10000);
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.canSpend(1)).toBe(false);
    });

    it('does not promote a CLN-shaped failed sendpay to pending', async () => {
        const invoice = 'lnbc1cln-failed-shape';
        const paymentHash = hex64('8');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'failed',
                payment_preimage: hex64('0')
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.pendingSpendSats).toBe(0);
        expect(connection.canSpend(10000)).toBe(true);
    });

    it('keeps the hold when CLN lists a pending retry after a failed attempt', async () => {
        const invoice = 'lnbc1cln-retry-after-failure';
        const paymentHash = hex64('7');
        // CLN lists one entry per pay/xpay call, oldest first
        const clnAttempt = (status: string) =>
            new Payment({
                bolt11: invoice,
                payment_hash: paymentHash,
                status
            });
        const { store } = storeWithNodePayments([
            clnAttempt('failed'),
            clnAttempt('pending')
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(10000);
        expect(connection.canSpend(1)).toBe(false);
    });

    it('keeps the hold when lnd lists a failed attempt next to a retry in flight', async () => {
        const invoice = 'lnbc1lnd-retry-in-flight';
        const paymentHash = hex64('6');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'IN_FLIGHT',
                failure_reason: 'FAILURE_REASON_NONE',
                payment_preimage: hex64('0'),
                htlcs: [{ status: 'FAILED' }, { status: 'IN_FLIGHT' }]
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(10000);
        expect(connection.canSpend(1)).toBe(false);
    });

    it('keeps the hold when a payment listed as failed still has an HTLC in flight', async () => {
        // matches both isListedPaymentFailed (FAILED status) and
        // isListedPaymentInTransit (open HTLC), so this only holds if in
        // transit is checked first
        const invoice = 'lnbc1lnd-failed-htlc-out';
        const paymentHash = hex64('7');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'FAILED',
                failure_reason: 'FAILURE_REASON_NONE',
                payment_preimage: hex64('0'),
                htlcs: [{ status: 'FAILED' }, { status: 'IN_FLIGHT' }]
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(10000);
        expect(connection.canSpend(1)).toBe(false);
    });

    it('does not debit a genuine route failure that never settled', async () => {
        const { store } = storeWithNodePayments([]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                timeoutFailedActivity('lnbc1genuine-fail', {
                    error: 'route not found'
                })
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.canSpend(10000)).toBe(true);
    });

    it('overwrites the timeout error once the node confirms failure', async () => {
        const invoice = 'lnbc1timeout-confirmed-fail';
        const paymentHash = hex64('a');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'FAILED',
                failure_reason: 'FAILURE_REASON_NO_ROUTE',
                value_sat: 10000
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].error).toBe('error.failureReasonNoRoute');
        expect(
            NostrConnectUtils.isPaymentTimedOutMessage(
                connection.activity[0].error
            )
        ).toBe(false);
    });

    it('saves and refreshes the budget once across repeated reconciles of a node-confirmed failure', async () => {
        const invoice = 'lnbc1timeout-churn';
        const paymentHash = hex64('b');
        const { store, balanceStore } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'FAILED',
                failure_reason: 'FAILURE_REASON_NO_ROUTE',
                value_sat: 10000
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [timeoutFailedActivity(invoice, { paymentHash })]
        });

        const changed = [];
        for (let i = 0; i < 3; i++) {
            changed.push(
                await (store as any).reconcilePendingPayInvoiceActivities(
                    connection
                )
            );
            await jest.advanceTimersByTimeAsync(1000);
        }

        expect(changed).toEqual([true, false, false]);
        expect(connectionWrites()).toBe(1);
        expect(balanceStore.getLightningBalance).toHaveBeenCalledTimes(1);
    });

    it('debits a stale hold when the node lists settlement instead of abandoning', async () => {
        const invoice = 'lnbc1stale-settled-probe';
        const paymentHash = hex64('1');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 10000,
                fee_sat: '50',
                payment_preimage: hex64('2')
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                timeoutFailedActivity(invoice, {
                    paymentHash,
                    createdAt: staleCreatedAt()
                })
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(10050);
        expect(connection.activity[0].error).toBeUndefined();
    });

    it('keeps a stale hold when the node still lists the payment in-flight', async () => {
        const invoice = 'lnbc1stale-inflight-probe';
        const paymentHash = hex64('3');
        const { store } = storeWithNodePayments([
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'IN_FLIGHT',
                payment_preimage: hex64('0')
            })
        ]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                timeoutFailedActivity(invoice, {
                    paymentHash,
                    createdAt: staleCreatedAt()
                })
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(
            connection.isUnresolvedPayInvoiceActivity(connection.activity[0])
        ).toBe(true);
        expect(connection.activity[0].error).toBeUndefined();
        expect(connection.pendingSpendSats).toBe(10000);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('abandons a permanent pending hold when the node never lists the payment', async () => {
        const { store } = storeWithNodePayments([]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                {
                    id: 'lnbc1permanent-pending-hold',
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 10000,
                    createdAt: staleCreatedAt()
                }
            ]
        });

        expect(connection.pendingSpendSats).toBe(10000);
        expect(
            connection.isUnresolvedPayInvoiceActivity(connection.activity[0])
        ).toBe(true);

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].error).toBe('error.paymentFailed');
        expect(
            connection.isUnresolvedPayInvoiceActivity(connection.activity[0])
        ).toBe(false);
        expect(connection.pendingSpendSats).toBe(0);
        expect(connection.canSpend(10000)).toBe(true);
    });

    it('abandons a permanent timeout-failed hold when the node never lists the payment', async () => {
        const { store } = storeWithNodePayments([]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                timeoutFailedActivity('lnbc1permanent-timeout-hold', {
                    createdAt: staleCreatedAt()
                })
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].error).toBe('error.paymentFailed');
        expect(
            connection.isUnresolvedPayInvoiceActivity(connection.activity[0])
        ).toBe(false);
        expect(connection.canSpend(10000)).toBe(true);
    });

    it('does not abandon a recent unresolved hold with no node listing', async () => {
        const { store } = storeWithNodePayments([]);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                {
                    id: 'lnbc1recent-hold',
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 10000,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(
            connection.isUnresolvedPayInvoiceActivity(connection.activity[0])
        ).toBe(true);
        expect(connection.pendingSpendSats).toBe(10000);
    });

    it('keeps an unlisted hold after its invoice has expired', async () => {
        const { store } = storeWithNodePayments([]);
        const hour = 60 * 60 * 1000;
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                {
                    id: 'lnbc1expired-invoice-hold',
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 10000,
                    createdAt: new Date(Date.now() - 25 * hour),
                    expiresAt: new Date(Date.now() - 25 * hour + 600_000)
                }
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(10000);
        expect(connection.canSpend(1)).toBe(false);
    });
});

describe('NostrWalletConnectStore targeted pending payment lookup', () => {
    const invoice = 'lnbc1targeted-lookup';
    const paymentHash = hex64('d');

    const pendingActivity = (overrides: Record<string, unknown> = {}) => ({
        id: invoice,
        type: 'pay_invoice',
        payment_source: 'lightning',
        status: 'pending',
        satAmount: 10000,
        paymentHash,
        createdAt: new Date(Date.now() - 60_000),
        ...overrides
    });

    const seedPending = (
        store: NostrWalletConnectStore,
        activityOverrides: Record<string, unknown> = {}
    ) =>
        addConnection(store, {
            maxAmountSats: 10000,
            activity: [pendingActivity(activityOverrides)]
        });

    beforeEach(() => {
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
    });

    it('settles a pending pay_invoice via lookupPayment without fetching the payment list', async () => {
        const { store, paymentsStore } = createStore();
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 10000,
            fee_sat: '50',
            payment_preimage: hex64('9')
        });
        const connection = seedPending(store);

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        // a short track probe: an in-flight payment holds LND REST's
        // track request open past list_transactions' 10s client timeout
        expect(BackendUtils.lookupPayment).toHaveBeenCalledWith({
            payment_hash: paymentHash,
            trackTimeoutMs: 2000
        });
        expect(paymentsStore.getPayments).not.toHaveBeenCalled();
        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(10050);
    });

    it('falls back to the payment list scan when the backend has no lookup', async () => {
        const { store, paymentsStore } = createStore();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(
            false
        );
        const connection = seedPending(store);

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
        expect(paymentsStore.getPayments).toHaveBeenCalled();
        expect(connection.activity[0].status).toBe('pending');
    });

    it('falls back to the payment list scan when a pending activity lacks a payment hash', async () => {
        const { store, paymentsStore } = createStore();
        const connection = seedPending(store, { paymentHash: undefined });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
        expect(paymentsStore.getPayments).toHaveBeenCalled();
    });

    it('falls back to the payment list scan when a lookup fails', async () => {
        const { store, paymentsStore } = createStore();
        (BackendUtils.lookupPayment as jest.Mock).mockRejectedValue(
            new Error('node unreachable')
        );
        const connection = seedPending(store);

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(paymentsStore.getPayments).toHaveBeenCalled();
        expect(connection.activity[0].status).toBe('pending');
    });

    it('leaves a recent pending hold untouched when the node has no record', async () => {
        const { store, paymentsStore } = createStore();
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);
        const connection = seedPending(store);

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(paymentsStore.getPayments).not.toHaveBeenCalled();
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(10000);
    });

    it('looks up each unique hash once for duplicate pending activities', async () => {
        const { store } = createStore();
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);
        const connection = addConnection(store, {
            maxAmountSats: 10000,
            activity: [
                pendingActivity({ satAmount: 5000 }),
                pendingActivity({ id: `${invoice}-retry`, satAmount: 5000 })
            ]
        });

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);
    });
});

describe('NostrWalletConnectStore handleLightningPayInvoice replay guard', () => {
    const invoice = 'lnbc1replay-guard';
    const paymentHash = hex64('c');

    beforeEach(() => {
        (BackendUtils.decodePaymentRequest as jest.Mock).mockResolvedValue({
            timestamp: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600'
        });
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: invoice,
            paymentHash,
            descriptionHash: '',
            description: '',
            amount: 5000,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(
            NostrConnectUtils,
            'resolvePayInvoiceAmount'
        ).mockResolvedValue({ amountSats: 5000, zeroAmountInvoice: false });
    });

    function buildHandlerStore(nodePayments: Payment[] = []) {
        return createStore({
            transactionsStore: {
                reset: jest.fn(),
                sendPayment: jest.fn(),
                sendPaymentSilently: jest.fn().mockResolvedValue({}),
                getPaymentOutcome: jest.fn().mockReturnValue({}),
                payment_hash: null,
                payment_preimage: null,
                payment_fee: 0,
                status: null,
                isIncomplete: null,
                error: false,
                payment_error: null,
                loading: false
            },
            balanceStore: {
                getLightningBalance: jest
                    .fn()
                    .mockResolvedValue({ lightningBalance: 100000 })
            },
            paymentsStore: {
                payments: nodePayments,
                getPayments: jest.fn().mockResolvedValue(nodePayments)
            }
        });
    }

    it('refuses to replay pay_invoice while a pending hold exists', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 5000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(5000);
    });

    it('still refuses to replay pay_invoice after the hold is released', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 5000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000)
                }
            ]
        });
        expect(store.releasePayInvoiceHold(connection.id, invoice)).toBe(true);
        expect(connection.pendingSpendSats).toBe(0);

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        // the node is not asked to pay the invoice a second time
        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0].status).toBe('pending');
    });

    it('finalizes and debits when the payment errors but the node lists settlement', async () => {
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            settled
        ]);
        // not listed before the send, settled after it
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [settled]
                : []
        );
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_hash: paymentHash,
            payment_error: 'views.SendingLightning.paymentTimedOut',
            status: 'FAILED',
            isIncomplete: true
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe(hex64('d'));
        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(5010);
    });

    it('refuses an invoice the node lists as paid by someone else', async () => {
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });
        const { store, transactionsStore } = buildHandlerStore([settled]);
        // what LND answers when asked to pay a paid invoice
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'invoice is already paid'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        expect(response.error?.message).toBe(
            'stores.NostrWalletConnectStore.error.invoiceAlreadyPaid'
        );
        expect(JSON.stringify(response)).not.toContain(hex64('d'));
        expect(connection.activity).toHaveLength(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('refuses an invoice someone else paid between the lookup and the send', async () => {
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            settled
        ]);
        // the wallet UI pays the invoice after the preflight lookup, so the
        // node lists nothing before the send and the settled payment after
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [settled]
                : []
        );
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'invoice is already paid'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        expect(response.error?.message).toBe(
            'stores.NostrWalletConnectStore.error.invoiceAlreadyPaid'
        );
        expect(JSON.stringify(response)).not.toContain(hex64('d'));
        expect(
            connection.activity.some(
                (activity: any) => activity.status === 'success'
            )
        ).toBe(false);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('refuses an LDK duplicate payment started after the lookup', async () => {
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            settled
        ]);
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [settled]
                : []
        );
        // what LDK Node rejects a send with when the hash has a payment
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            new Error(
                'A payment with the given hash has already been initiated.'
            )
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        expect(JSON.stringify(response)).not.toContain(hex64('d'));
        expect(connection.activity).toHaveLength(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('refuses when another payment for the hash went in flight after the lookup', async () => {
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'IN_FLIGHT',
            value_sat: 5000,
            htlcs: [{ status: 'IN_FLIGHT' }]
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            inFlight
        ]);
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [inFlight]
                : []
        );
        // what LND answers while another payment for the hash is in flight
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'payment is in transition'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        expect(response.error?.message).toBe(
            'stores.NostrWalletConnectStore.error.paymentInProgress'
        );
        expect(connection.activity).toHaveLength(0);
        expect(connection.pendingSpendSats).toBe(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('keeps an own pending attempt on its existing path', async () => {
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'IN_FLIGHT',
            value_sat: 5000,
            htlcs: [{ status: 'IN_FLIGHT' }]
        });
        const { store, transactionsStore } = buildHandlerStore([inFlight]);
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'payment is in transition'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 5000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(5000);
    });

    it('keeps reporting in-transition as a failure after an own failed attempt', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'payment is in transition'
        });
        // a rejected dispatch can be recorded failed while the node still
        // has it in flight, so the in-flight payment may be this one's
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'failed',
                    error: 'Connection reset',
                    satAmount: 5000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.error?.code).toBe(Nip47ErrorCode.FAILED_TO_PAY_INVOICE);
    });

    it('refuses an invoice the node lists in flight for someone else', async () => {
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'IN_FLIGHT',
            value_sat: 5000,
            htlcs: [{ status: 'IN_FLIGHT' }]
        });
        const { store, transactionsStore } = buildHandlerStore([inFlight]);
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        expect(response.error?.message).toBe(
            'stores.NostrWalletConnectStore.error.paymentInProgress'
        );
        expect(connection.activity).toHaveLength(0);
        expect(connection.pendingSpendSats).toBe(0);
    });

    // A dispatch rejected by a transport error after reaching the node is
    // recorded failed and not reconciled, so the settled payment the node
    // lists may be this connection's. It cannot be told apart from one the
    // wallet made after a failed attempt, and both are adopted and debited.
    it.each(['Network request failed', 'no route'])(
        'adopts and debits a settled payment after an own attempt failed with %s',
        async (error) => {
            const settled = new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 5000,
                fee_sat: '10',
                payment_preimage: hex64('d')
            });
            const { store, transactionsStore } = buildHandlerStore([settled]);
            transactionsStore.getPaymentOutcome.mockReturnValue({
                error: true,
                payment_error: 'invoice is already paid'
            });
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000,
                activity: [
                    {
                        id: invoice,
                        type: 'pay_invoice',
                        payment_source: 'lightning',
                        status: 'failed',
                        error,
                        satAmount: 5000,
                        paymentHash,
                        createdAt: new Date(Date.now() - 60_000)
                    }
                ]
            });

            const response = await (store as any).handleLightningPayInvoice(
                connection,
                { invoice },
                () => true
            );

            expect(response.error).toBeUndefined();
            expect(response.result?.preimage).toBe(hex64('d'));
            expect(connection.activity).toHaveLength(1);
            expect(connection.activity[0].status).toBe('success');
            expect(connection.totalSpendSats).toBe(5010);
        }
    );

    it('still answers with the preimage of an invoice this connection paid', async () => {
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });
        const { store, transactionsStore } = buildHandlerStore([settled]);
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'invoice is already paid'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            totalSpendSats: 5010,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 5000,
                    fees_paid: 10,
                    isBudgetDebited: true,
                    paymentHash,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe(hex64('d'));
    });

    it("answers with its own payment's result, not the shared store's", async () => {
        const { store, transactionsStore } = buildHandlerStore();
        // a payment the user made from the wallet UI meanwhile
        Object.assign(transactionsStore, {
            payment_hash: hex64('a'),
            payment_preimage: hex64('b'),
            payment_fee: '7',
            status: 'SUCCEEDED',
            isIncomplete: false
        });
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_hash: paymentHash,
            payment_preimage: hex64('d'),
            payment_fee: '10',
            status: 'SUCCEEDED',
            isIncomplete: false
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.result?.preimage).toBe(hex64('d'));
        expect(connection.activity[0].paymentHash).toBe(paymentHash);
        expect(connection.totalSpendSats).toBe(5010);
        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledWith({
            payment_request: invoice,
            amount: undefined,
            max_parts: '1',
            fee_limit_sat: 1000,
            timeout_seconds: 120
        });
        // the user's payment screen is left alone
        expect(transactionsStore.reset).not.toHaveBeenCalled();
        expect(transactionsStore.sendPayment).not.toHaveBeenCalled();
        expect(transactionsStore.payment_preimage).toBe(hex64('b'));
    });

    it('records its payment as pending while it is held, whatever the shared store shows', async () => {
        jest.useFakeTimers();
        try {
            const { store, transactionsStore } = buildHandlerStore();
            // the payment stays out for the whole wait
            transactionsStore.sendPaymentSilently.mockReturnValue(
                new Promise(() => {})
            );
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            let settled = false;
            const pendingResponse = (store as any)
                .handleLightningPayInvoice(connection, { invoice }, () => true)
                .finally(() => {
                    settled = true;
                });
            await jest.advanceTimersByTimeAsync(10_000);

            // a payment the user made from the wallet UI settles meanwhile
            Object.assign(transactionsStore, {
                loading: false,
                payment_hash: hex64('a'),
                payment_preimage: hex64('b'),
                payment_fee: '7',
                status: 'SUCCEEDED',
                isIncomplete: false
            });

            // the request waits out the 125 s ceiling
            await jest.advanceTimersByTimeAsync(114_999);
            expect(settled).toBe(false);
            await jest.advanceTimersByTimeAsync(1);
            expect(settled).toBe(true);
            const response = await pendingResponse;

            expect(response.error).toBeUndefined();
            expect(response.result).toEqual({ preimage: '', fees_paid: 0 });
            expect(connection.activity[0].status).toBe('pending');
            expect(connection.activity[0].paymentHash).toBe(paymentHash);
            // the amount plus the 1000 sat fee cap held while pending
            expect(connection.pendingSpendSats).toBe(6000);
            expect(connection.totalSpendSats).toBe(0);
        } finally {
            jest.useRealTimers();
        }
    });

    it('fails the request when its own payment is rejected', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        Object.assign(transactionsStore, {
            payment_hash: hex64('a'),
            payment_preimage: hex64('b'),
            status: 'SUCCEEDED'
        });
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            new Error('no route')
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.FAILED_TO_PAY_INVOICE);
        expect(response.error?.message).toBe('no route');
        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].error).toBe('no route');
        expect(connection.totalSpendSats).toBe(0);
    });

    it("does not take LND's all-zero preimage as proof of settlement", async () => {
        const failed = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'FAILED',
            failure_reason: 'FAILURE_REASON_NO_ROUTE',
            value_sat: 5000,
            payment_preimage: hex64('0')
        });
        const { store, transactionsStore } = buildHandlerStore([failed]);
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_hash: paymentHash,
            payment_preimage: hex64('0'),
            error: true,
            payment_error: 'error.failureReasonNoRoute',
            status: 'FAILED',
            isIncomplete: true
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe('FAILED_TO_PAY_INVOICE');
        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].isBudgetDebited).toBeFalsy();
        expect(connection.totalSpendSats).toBe(0);
    });

    it('checkPaymentErrors does not take an all-zero preimage as paid', async () => {
        // a failed outcome without an error message or payment hash reaches
        // the preimage check in checkPaymentErrors
        const { store, transactionsStore } = buildHandlerStore([]);
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_preimage: hex64('0'),
            error: true,
            status: 'FAILED',
            isIncomplete: true
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.result).toBeUndefined();
        expect(response.error).toEqual({
            code: 'FAILED_TO_PAY_INVOICE',
            message: 'stores.NostrWalletConnectStore.error.noPreimageReceived'
        });
        expect(connection.activity[0].status).toBe('failed');
        expect(connection.totalSpendSats).toBe(0);
    });

    // a failed outcome that has a payment hash but no error message.
    // Embedded LND keeps the numeric status (3 = FAILED).
    it.each([
        { status: 'FAILED', listed: false },
        { status: 'FAILED', listed: true },
        { status: 3, listed: true }
    ])(
        'does not assume a failed payment succeeded from its payment hash (status $status, listed $listed)',
        async ({ status, listed }) => {
            const failed = new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'FAILED',
                failure_reason: 'FAILURE_REASON_NO_ROUTE',
                value_sat: 5000,
                payment_preimage: hex64('0')
            });
            const { store, transactionsStore } = buildHandlerStore(
                listed ? [failed] : []
            );
            transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_hash: paymentHash,
                payment_preimage: hex64('0'),
                error: true,
                status,
                isIncomplete: true
            });
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            const response = await (store as any).handleLightningPayInvoice(
                connection,
                { invoice },
                () => true
            );

            expect(response.result).toBeUndefined();
            expect(response.error).toEqual({
                code: 'FAILED_TO_PAY_INVOICE',
                message:
                    'stores.NostrWalletConnectStore.error.noPreimageReceived'
            });
            expect(connection.activity).toHaveLength(1);
            expect(connection.activity[0].status).toBe('failed');
            expect(connection.activity[0].isBudgetDebited).toBeFalsy();
            expect(connection.totalSpendSats).toBe(0);
        }
    );

    it('holds the budget when the send request is rejected but the node lists the payment in flight', async () => {
        // listed by hash only; the rejected request left no hash in the state
        const inFlight = new Payment({
            payment_hash: paymentHash,
            value_sat: 5000,
            status: 'IN_FLIGHT'
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            inFlight
        ]);
        // listed once this request has sent: a payment the lookup before
        // the send finds was made elsewhere and is refused
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [inFlight]
                : []
        );
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            new Error('unexpected end of stream')
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(5000);
        expect(connection.remainingBudget).toBe(0);
    });

    it('holds the budget when a proxy answers the send with its own error and the node lists the payment in flight', async () => {
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            value_sat: 5000,
            status: 'IN_FLIGHT'
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            inFlight
        ]);
        // listed once this request has sent: a payment the lookup before
        // the send finds was made elsewhere and is refused
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [inFlight]
                : []
        );
        // no gRPC code in the body: not LND's answer
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            markRestErrorResponse(new Error('Bad Gateway'), undefined, 502)
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(6000);
    });

    // The invoice went in flight from the payment screen or another
    // connection after the lookup. LND refuses a second send for the hash
    // with AlreadyExists, so this request sent nothing and the listed
    // payment is not its own.
    it('refuses the request when the node refuses the send as in transition', async () => {
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            value_sat: 5000,
            status: 'IN_FLIGHT'
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            inFlight
        ]);
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [inFlight]
                : []
        );
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            markRestErrorResponse(new Error('payment is in transition'), 6, 409)
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error).toEqual({
            code: Nip47ErrorCode.INVALID_INVOICE,
            message: 'stores.NostrWalletConnectStore.error.paymentInProgress'
        });
        expect(connection.activity).toHaveLength(0);
        expect(connection.pendingSpendSats).toBe(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    // After an own failed attempt the in-flight payment may be this
    // connection's, so the refusal is not read as another payment's. It is
    // the node's own answer, which shows this send went nowhere: the request
    // fails and nothing is held.
    it('fails the request when the node refuses the send as in transition after an own failed attempt', async () => {
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            value_sat: 5000,
            status: 'IN_FLIGHT'
        });
        const { store, transactionsStore } = buildHandlerStore([inFlight]);
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            markRestErrorResponse(new Error('payment is in transition'), 6, 409)
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'failed',
                    error: 'Connection reset',
                    satAmount: 5000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.FAILED_TO_PAY_INVOICE);
        expect(connection.activity.map((a: any) => a.status)).toEqual([
            'failed'
        ]);
        expect(connection.pendingSpendSats).toBe(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    // CLN answers a failed pay with a 500 and a JSON-RPC code, which only
    // reads as the node's answer when the backend is known to be CLN
    it('fails the request when Core Lightning answers the send with its own error', async () => {
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            value_sat: 5000,
            status: 'IN_FLIGHT'
        });
        const { store, transactionsStore, settingsStore, paymentsStore } =
            buildHandlerStore([inFlight]);
        // listed once this request has sent: a payment the lookup before
        // the send finds was made elsewhere and is refused
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [inFlight]
                : []
        );
        settingsStore.implementation = 'cln-rest';
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            markJsonRpcCode(markHttpStatus(new Error('pay failed'), 500), {
                code: -1
            })
        );
        const connection = addConnection(store, {
            implementation: 'cln-rest',
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error?.code).toBe(Nip47ErrorCode.FAILED_TO_PAY_INVOICE);
        expect(connection.activity[0].status).toBe('failed');
        expect(connection.pendingSpendSats).toBe(0);
    });

    it('classifies a rejected send by the backend it was sent to', async () => {
        const { store, transactionsStore, settingsStore } = buildHandlerStore();
        // the wallet is switched while the send is out. A rejection on
        // embedded LND is always the node's answer; on LND REST a dropped
        // connection is not.
        transactionsStore.sendPaymentSilently.mockImplementation(async () => {
            settingsStore.implementation = 'embedded-lnd';
            throw new Error('unexpected end of stream');
        });

        const paymentState = await (store as any).sendLightningPayment(
            invoice,
            undefined,
            100
        );

        expect(paymentState.error).toBe(true);
        expect(paymentState.mayHaveBeenSent).toBe(true);
    });

    it('looks the payment up by the hash in the payment state before the invoice hash', async () => {
        // the node reports and lists the payment under a hash other than
        // the one the invoice decodes to
        const stateHash = hex64('9');
        const settled = new Payment({
            payment_hash: stateHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });
        const { store, transactionsStore } = buildHandlerStore([settled]);
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_hash: stateHash,
            payment_error: 'views.SendingLightning.paymentTimedOut',
            status: 'FAILED',
            isIncomplete: true
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe(hex64('d'));
        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].paymentHash).toBe(stateHash);
        expect(connection.totalSpendSats).toBe(5010);
        expect(connection.pendingSpendSats).toBe(0);
    });
    it('holds the budget for a pending CLN pay reply the payments list misses, and debits it once listed', async () => {
        // the outcome is derived by the real TransactionsStore from what
        // CLN's /v1/pay returns while the payment is still in flight
        const cln = new TransactionsStore(
            { implementation: 'cln-rest', settings: {} } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any
        );
        const { store, transactionsStore, paymentsStore } = buildHandlerStore();
        transactionsStore.sendPaymentSilently.mockResolvedValue({
            status: 'pending',
            payment_hash: paymentHash,
            amount_msat: 5_000_000
        });
        transactionsStore.getPaymentOutcome.mockImplementation(
            cln.getPaymentOutcome
        );
        jest.spyOn(console, 'warn').mockImplementation(() => {});
        // the lookup before the send finds nothing; once the request has
        // sent, the payments list cannot be read
        paymentsStore.getPayments = jest.fn(async () => {
            if (transactionsStore.sendPaymentSilently.mock.calls.length > 0) {
                throw new Error('offline');
            }
            return [];
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.activity[0].paymentHash).toBe(paymentHash);
        // the amount plus the 1000 sat fee cap it was sent with
        expect(connection.pendingSpendSats).toBe(6000);
        expect(connection.totalSpendSats).toBe(0);

        paymentsStore.payments = [
            new Payment({
                payment_request: invoice,
                payment_hash: paymentHash,
                status: 'SUCCEEDED',
                value_sat: 5000,
                fee_sat: '10',
                payment_preimage: hex64('d')
            })
        ];
        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.pendingSpendSats).toBe(0);
        expect(connection.totalSpendSats).toBe(5010);
    });

    it('refuses a send LND rejected as AlreadyExists, whatever the text', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        // LND REST and embedded LND reject the send with gRPC code 6
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            markNodeResponded(new Error('reworded by a later lnd'), 6)
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        expect(connection.activity).toHaveLength(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('adopts after an own failed attempt when LND rejects as AlreadyExists', async () => {
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });
        const { store, transactionsStore } = buildHandlerStore([settled]);
        transactionsStore.sendPaymentSilently.mockRejectedValue(
            markNodeResponded(new Error('invoice is already paid'), 6)
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'failed',
                    error: 'Network request failed',
                    satAmount: 5000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe(hex64('d'));
        expect(connection.totalSpendSats).toBe(5010);
    });

    it('finalizes a send that returned a preimage even with a refusal text', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_hash: paymentHash,
            payment_preimage: hex64('d'),
            payment_fee: '10',
            error: true,
            payment_error: 'invoice is already paid'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe(hex64('d'));
        expect(connection.activity[0].status).toBe('success');
        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(5010);
    });

    it('answers with an error when the payment list cannot be read before the send', async () => {
        const { store, transactionsStore, paymentsStore } = buildHandlerStore();
        paymentsStore.getPayments = jest
            .fn()
            .mockRejectedValue(new Error('node unreachable'));
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INTERNAL_ERROR);
        expect(connection.activity).toHaveLength(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    describe('on a backend with lookupPayment', () => {
        const settledRaw = {
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        };

        beforeEach(() => {
            (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(
                true
            );
            (BackendUtils.lookupPayment as jest.Mock).mockReset();
        });

        afterEach(() => {
            (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(
                false
            );
            (BackendUtils.lookupPayment as jest.Mock).mockReset();
        });

        const pay = (store: any, connection: any) =>
            store.handleLightningPayInvoice(
                connection,
                { invoice },
                () => true
            );

        it('refuses an invoice paid elsewhere without fetching the payment list', async () => {
            (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
                settledRaw
            );
            const { store, transactionsStore, paymentsStore } =
                buildHandlerStore();
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            const response = await pay(store, connection);

            expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);
            const lookup = (BackendUtils.lookupPayment as jest.Mock).mock
                .calls[0][0];
            expect(lookup.payment_hash).toBe(paymentHash);
            expect(lookup.trackTimeoutMs).toBe(2000);
            // bounded from the invoice's creation time (60 s ago) less the
            // 10 minute slack
            const nowSeconds = Math.floor(Date.now() / 1000);
            expect(lookup.creation_date_start).toBeGreaterThan(
                nowSeconds - 60 - 600 - 5
            );
            expect(lookup.creation_date_start).toBeLessThanOrEqual(
                nowSeconds - 60 - 600
            );
            expect(paymentsStore.getPayments).not.toHaveBeenCalled();
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
            expect(JSON.stringify(response)).not.toContain(hex64('d'));
            expect(connection.activity).toHaveLength(0);
            expect(connection.totalSpendSats).toBe(0);
        });

        it('refuses an invoice in flight elsewhere', async () => {
            (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
                payment_hash: paymentHash,
                status: 'IN_FLIGHT'
            });
            const { store, transactionsStore } = buildHandlerStore();
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            const response = await pay(store, connection);

            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        });

        it.each([
            ['has no payment for the hash', null],
            ['has only a failed payment', { status: 'FAILED' }]
        ])('sends when the node %s', async (_label, raw) => {
            (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
                raw && { ...raw, payment_hash: paymentHash }
            );
            const { store, transactionsStore, paymentsStore } =
                buildHandlerStore();
            transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_hash: paymentHash,
                payment_preimage: hex64('e'),
                payment_fee: '10',
                status: 'SUCCEEDED'
            });
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            const response = await pay(store, connection);

            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
            // only the refresh after the send
            expect(paymentsStore.getPayments).toHaveBeenCalledTimes(1);
            expect(response.result?.preimage).toBe(hex64('e'));
            expect(connection.totalSpendSats).toBe(5010);
        });

        it('falls back to the payment list when the lookup rejects', async () => {
            // what embedded LND and LNC answer when the scanned page is full
            (BackendUtils.lookupPayment as jest.Mock).mockRejectedValue(
                paymentLookupInconclusiveError()
            );
            const { store, transactionsStore, paymentsStore } =
                buildHandlerStore([new Payment(settledRaw)]);
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            const response = await pay(store, connection);

            expect(paymentsStore.getPayments).toHaveBeenCalledTimes(1);
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        });

        it('answers with an error when the lookup and the list both fail', async () => {
            (BackendUtils.lookupPayment as jest.Mock).mockRejectedValue(
                new Error('node unreachable')
            );
            const { store, transactionsStore, paymentsStore } =
                buildHandlerStore();
            paymentsStore.getPayments = jest
                .fn()
                .mockRejectedValue(new Error('node unreachable'));
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            const response = await pay(store, connection);

            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(response.error?.code).toBe(Nip47ErrorCode.INTERNAL_ERROR);
            expect(connection.totalSpendSats).toBe(0);
        });

        it('does not look up an invoice the connection has a record for', async () => {
            const { store, transactionsStore } = buildHandlerStore();
            transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_hash: paymentHash,
                payment_preimage: hex64('e'),
                status: 'SUCCEEDED'
            });
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000,
                activity: [
                    {
                        id: invoice,
                        type: 'pay_invoice',
                        payment_source: 'lightning',
                        status: 'failed',
                        error: 'no route',
                        satAmount: 5000,
                        paymentHash,
                        createdAt: new Date(Date.now() - 60_000)
                    }
                ]
            });

            await pay(store, connection);

            expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
        });
    });

    it('holds a retry of the same invoice after a released hold failed', async () => {
        const failed = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'FAILED',
            value_sat: 5000,
            failure_reason: 'FAILURE_REASON_NO_ROUTE'
        });
        const inFlight = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'IN_FLIGHT',
            value_sat: 5000,
            htlcs: [{ status: 'IN_FLIGHT' }]
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            failed
        ]);
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 5000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000)
                }
            ]
        });
        expect(store.releasePayInvoiceHold(connection.id, invoice)).toBe(true);

        // the node lists the released attempt as failed
        await (store as any).reconcilePendingPayInvoiceActivities(connection);
        expect(connection.activity[0].status).toBe('failed');

        // the app pays the same invoice again and this attempt stays in flight
        paymentsStore.payments = [inFlight];
        paymentsStore.getPayments = jest.fn(async () => [inFlight]);
        transactionsStore.getPaymentOutcome.mockReturnValue({
            status: 'IN_FLIGHT'
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalled();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.activity[0].isHoldReleased).toBeFalsy();
        expect(connection.pendingSpendSats).toBeGreaterThanOrEqual(5000);
    });
});

// Backend calls go to whichever wallet is active when they are made, so a
// pay request that outlives a wallet switch must not read the balance of,
// or pay from, the wallet switched to.
describe('NostrWalletConnectStore pay_invoice across a wallet switch', () => {
    const invoice = 'lnbc1wallet-switch';
    const invoiceTags = {
        paymentRequest: invoice,
        paymentHash: hex64('c'),
        descriptionHash: '',
        description: '',
        amount: 5000,
        expiryTime: 0,
        createdAt: 0,
        isExpired: false,
        network: 'bitcoin'
    };

    beforeEach(() => {
        (BackendUtils.decodePaymentRequest as jest.Mock).mockResolvedValue({
            timestamp: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600'
        });
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue(
            invoiceTags
        );
        jest.spyOn(
            NostrConnectUtils,
            'resolvePayInvoiceAmount'
        ).mockResolvedValue({ amountSats: 5000, zeroAmountInvoice: false });
    });

    const payCollaborators = () => ({
        transactionsStore: {
            reset: jest.fn(),
            sendPaymentSilently: jest.fn().mockResolvedValue({}),
            getPaymentOutcome: jest.fn().mockReturnValue({}),
            loading: false
        },
        paymentsStore: {
            payments: [],
            getPayments: jest.fn().mockResolvedValue([])
        }
    });

    const SWITCHED = {
        result: undefined,
        error: {
            code: 'INTERNAL_ERROR',
            message:
                'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
        }
    };

    it('does not pay when the wallet is switched while the invoice is decoded', async () => {
        const { store, settingsStore, balanceStore, transactionsStore } =
            createStore(payCollaborators());
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });
        (BackendUtils.decodePaymentRequest as jest.Mock).mockImplementation(
            async () => {
                settingsStore.connectionSeq++;
                return {};
            }
        );

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            settingsStore.getConnectionGuard()
        );

        expect(response).toEqual(SWITCHED);
        expect(balanceStore.getLightningBalance).not.toHaveBeenCalled();
        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(connection.activity).toEqual([]);
    });

    it('does not pay when the wallet is switched while the balance is read', async () => {
        const { store, settingsStore, balanceStore, transactionsStore } =
            createStore(payCollaborators());
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });
        balanceStore.getLightningBalance.mockImplementation(async () => {
            settingsStore.connectionSeq++;
            return { lightningBalance: 100000 };
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            settingsStore.getConnectionGuard()
        );

        expect(response).toEqual(SWITCHED);
        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
    });

    // The reconcile would read the newly selected wallet's payments, which
    // do not list this connection's payment, and release its hold
    it('does not reconcile a pending payment when the wallet is switched while the invoice is decoded', async () => {
        const { store, settingsStore, paymentsStore } = createStore(
            payCollaborators()
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: 'lnbc1earlier',
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 1000,
                    createdAt: new Date(
                        Date.now() -
                            NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS -
                            1000
                    )
                }
            ]
        });
        (BackendUtils.decodePaymentRequest as jest.Mock).mockImplementation(
            async () => {
                settingsStore.connectionSeq++;
                return {};
            }
        );

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            settingsStore.getConnectionGuard()
        );

        expect(response).toEqual(SWITCHED);
        expect(paymentsStore.getPayments).not.toHaveBeenCalled();
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(1000);
    });

    it('does not read the balance when the wallet is switched while the invoice tags are decoded', async () => {
        const { store, settingsStore, balanceStore, transactionsStore } =
            createStore(payCollaborators());
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockImplementation(
            async () => {
                settingsStore.connectionSeq++;
                return invoiceTags;
            }
        );

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            settingsStore.getConnectionGuard()
        );

        expect(response).toEqual(SWITCHED);
        expect(balanceStore.getLightningBalance).not.toHaveBeenCalled();
        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
    });

    it('does not pay when the connection no longer belongs to the active wallet', async () => {
        const { store, settingsStore, nodeInfoStore, transactionsStore } =
            createStore(payCollaborators());
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });
        nodeInfoStore.nodeInfo = { nodeId: 'another-node-pubkey' };

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            settingsStore.getConnectionGuard()
        );

        expect(response).toEqual(SWITCHED);
        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
    });

    it('does not run a request queued behind another payment after a switch', async () => {
        const {
            settingsStore,
            transactionsStore,
            connections: [connection]
        } = await startService(
            [{ permissions: ['pay_invoice'], maxAmountSats: 100000 }],
            payCollaborators()
        );
        const client = clientFor(connection);
        const firstPayment = holdNextCall<any>(
            transactionsStore.sendPaymentSilently
        );

        const first = client.payInvoice({ invoice });
        await firstPayment.entered;
        const queued = client.payInvoice({ invoice: 'lnbc1queued' });
        await flushMicrotasks();
        settingsStore.connectionSeq++;
        firstPayment.release({});
        await first;

        expect(await queued).toEqual(SWITCHED);
        expect(BackendUtils.decodePaymentRequest).not.toHaveBeenCalledWith([
            'lnbc1queued'
        ]);
        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(1);
    });

    describe('when the wallet list changes', () => {
        const wallet = (host: string) => ({
            implementation: 'lnd',
            host,
            port: '8080'
        });
        const [W0, W1, W2, W3] = ['w0', 'w1', 'w2', 'w3'].map((name) =>
            wallet(`${name}.example`)
        );

        // Subscribed while W2, the third of three wallets, is selected
        const startOnW2 = () => {
            const { settingsStore } = createCollaborators();
            settingsStore.settings = {
                ...settingsStore.settings,
                nodes: [W0, W1, W2],
                selectedNode: 2
            };
            const collaborators = payCollaborators();
            collaborators.transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_preimage: 'aa'.repeat(32),
                payment_fee: 3
            });
            return startService(
                [{ permissions: ['pay_invoice'], maxAmountSats: 100000 }],
                { ...collaborators, settingsStore }
            );
        };

        // Deleting an inactive wallet changes only the settings: no
        // reconnect and no resubscribe
        const replaceWallets = (
            settingsStore: any,
            nodes: object[],
            selectedNode: number
        ) => {
            settingsStore.settings = {
                ...settingsStore.settings,
                nodes,
                selectedNode
            };
        };

        it('pays after a wallet listed above the selected one is deleted', async () => {
            const {
                settingsStore,
                transactionsStore,
                connections: [connection]
            } = await startOnW2();
            replaceWallets(settingsStore, [W1, W2], 1);

            const response = await clientFor(connection).payInvoice({
                invoice
            });

            expect(response.error).toBeUndefined();
            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
        });

        it('does not pay when another wallet is selected without a reconnect', async () => {
            const {
                settingsStore,
                transactionsStore,
                connections: [connection]
            } = await startOnW2();
            replaceWallets(settingsStore, [W0, W1, W2], 0);

            const response = await clientFor(connection).payInvoice({
                invoice
            });

            expect(response).toEqual(SWITCHED);
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
        });

        it('does not pay when another wallet takes the selected index', async () => {
            const {
                settingsStore,
                transactionsStore,
                connections: [connection]
            } = await startOnW2();
            replaceWallets(settingsStore, [W0, W1, W3], 2);

            const response = await clientFor(connection).payInvoice({
                invoice
            });

            expect(response).toEqual(SWITCHED);
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
        });
    });

    // The connections list reloads the connections on every focus, without
    // resubscribing. The reload keeps the object the handlers are bound to
    it('pays and debits the stored connection after the connections are reloaded', async () => {
        const collaborators = payCollaborators();
        collaborators.transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_preimage: 'aa'.repeat(32),
            payment_fee: 3
        });
        const {
            store,
            transactionsStore,
            connections: [subscribed]
        } = await startService(
            [{ permissions: ['pay_invoice'], maxAmountSats: 100000 }],
            collaborators
        );
        await store.loadConnections();
        const [reloaded] = store.connections;
        expect(reloaded).toBe(subscribed);

        const response = await clientFor(subscribed).payInvoice({ invoice });

        expect(response.error).toBeUndefined();
        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(1);
        expect(reloaded.totalSpendSats).toBe(5003);
        expect(reloaded.activity).toHaveLength(1);
        await jest.advanceTimersByTimeAsync(1000);
        expect(persistedConnections()[0].totalSpendSats).toBe(5003);
    });

    describe('other requests after the connections are reloaded', () => {
        const BUDGET_SATS = 100000;
        const PAID_SATS = 5003;

        beforeEach(() => {
            jest.spyOn(
                NostrConnectUtils,
                'decodeInvoiceTagsForMakeInvoice'
            ).mockResolvedValue({
                paymentHash: hex64('d'),
                descriptionHash: '',
                expiryTime: 4_000_000_000
            });
        });

        // Subscribes, reloads the connections (as the connections list
        // does on focus), then pays through the subscribed handler
        const payAfterReload = async (
            permissions: string[],
            overrides: Record<string, any> = {}
        ) => {
            const collaborators = payCollaborators();
            collaborators.transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_preimage: 'aa'.repeat(32),
                payment_fee: 3
            });
            const harness = await startService(
                [{ permissions, maxAmountSats: BUDGET_SATS }],
                {
                    ...collaborators,
                    invoicesStore: {
                        invoices: [],
                        createUnifiedInvoice: jest.fn().mockResolvedValue({
                            paymentRequest: 'lnbc1made-after-reload',
                            rHash: hex64('d')
                        }),
                        getInvoices: jest.fn().mockResolvedValue([])
                    },
                    ...overrides
                }
            );
            const [subscribed] = harness.connections;
            await harness.store.loadConnections();
            const [reloaded] = harness.store.connections;
            expect(reloaded).toBe(subscribed);

            const paid = await clientFor(subscribed).payInvoice({ invoice });
            expect(paid.error).toBeUndefined();
            expect(reloaded.totalSpendSats).toBe(PAID_SATS);

            return { ...harness, subscribed, reloaded };
        };

        it('keeps the pay debit when make_invoice records its activity', async () => {
            const { store, subscribed, reloaded } = await payAfterReload([
                'pay_invoice',
                'make_invoice'
            ]);

            const made = await clientFor(subscribed).makeInvoice({
                amount: 1000_000
            });

            expect(made.error).toBeUndefined();
            expect(store.connections[0] === reloaded).toBe(true);
            expect(reloaded.totalSpendSats).toBe(PAID_SATS);
            expect(reloaded.activity.map((a) => a.type)).toEqual([
                'pay_invoice',
                'make_invoice'
            ]);

            await jest.advanceTimersByTimeAsync(1000);
            const [persisted] = persistedConnections();
            expect(persisted.totalSpendSats).toBe(PAID_SATS);
            expect(persisted.activity).toHaveLength(2);

            // as after an app restart
            await store.loadConnections();
            expect(store.connections[0].totalSpendSats).toBe(PAID_SATS);
        });

        it('records make_invoice on the stored connection when a reload lands while the invoice is created', async () => {
            const { store, subscribed, invoicesStore } = await payAfterReload([
                'pay_invoice',
                'make_invoice'
            ]);
            await jest.advanceTimersByTimeAsync(1000);
            const created = holdNextCall(invoicesStore.createUnifiedInvoice);

            const making = clientFor(subscribed).makeInvoice({
                amount: 1000_000
            });
            await created.entered;
            const [beforeReload] = store.connections;
            await store.loadConnections();
            const [reloadedAgain] = store.connections;
            expect(reloadedAgain).toBe(beforeReload);
            created.release({
                paymentRequest: 'lnbc1made-after-reload',
                rHash: hex64('d')
            });
            const made = await making;

            expect(made.error).toBeUndefined();
            expect(store.connections[0] === reloadedAgain).toBe(true);
            expect(reloadedAgain.totalSpendSats).toBe(PAID_SATS);
            expect(reloadedAgain.activity.map((a) => a.type)).toEqual([
                'pay_invoice',
                'make_invoice'
            ]);
        });

        it('debits the stored connection when a reload lands while the payment is sent', async () => {
            const { store, subscribed, transactionsStore } =
                await payAfterReload(['pay_invoice']);
            await jest.advanceTimersByTimeAsync(1000);
            const sent = holdNextCall(transactionsStore.sendPaymentSilently);
            (
                NostrConnectUtils.decodeInvoiceTags as jest.Mock
            ).mockResolvedValue({
                paymentRequest: 'lnbc1second-payment',
                paymentHash: hex64('e'),
                descriptionHash: '',
                description: '',
                amount: 5000,
                expiryTime: 0,
                createdAt: 0,
                isExpired: false,
                network: 'bitcoin'
            });

            const paying = clientFor(subscribed).payInvoice({
                invoice: 'lnbc1second-payment'
            });
            await sent.entered;
            await store.loadConnections();
            const [reloadedAgain] = store.connections;
            sent.release({});
            const paid = await paying;

            expect(paid.error).toBeUndefined();
            expect(store.connections[0] === reloadedAgain).toBe(true);
            expect(reloadedAgain.totalSpendSats).toBe(2 * PAID_SATS);
            expect(reloadedAgain.activity).toHaveLength(2);
        });

        // Pays a second invoice and reloads the connections while the
        // request waits on `hold`. `editStored` then changes the stored
        // connection, as updateConnection does, and may return the edit to
        // wait for once the request has settled. `reload` replaces the
        // plain reload.
        const reloadWhilePaying = async (
            hold: (harness: any) => jest.Mock,
            editStored: (
                stored: NWCConnection,
                store: NostrWalletConnectStore
            ) => Promise<unknown> | void = () => undefined,
            reload: (store: NostrWalletConnectStore) => Promise<unknown> = (
                store
            ) => store.loadConnections()
        ) => {
            const harness = await payAfterReload(['pay_invoice']);
            const { store, subscribed } = harness;
            await jest.advanceTimersByTimeAsync(1000);
            (
                NostrConnectUtils.decodeInvoiceTags as jest.Mock
            ).mockResolvedValue({
                paymentRequest: 'lnbc1second-payment',
                paymentHash: hex64('e'),
                descriptionHash: '',
                description: '',
                amount: 5000,
                expiryTime: 0,
                createdAt: 0,
                isExpired: false,
                network: 'bitcoin'
            });
            const held = hold(harness);
            const waiting = createHold<any>();
            held.mockImplementationOnce(async (...args: any[]) => {
                await waiting.wait();
                return held.getMockImplementation()!(...args);
            });
            const sendsBefore =
                harness.transactionsStore.sendPaymentSilently.mock.calls.length;

            const paying = clientFor(subscribed).payInvoice({
                invoice: 'lnbc1second-payment'
            });
            await settle(waiting.entered);
            await reload(store);
            const [reloadedAgain] = store.connections;
            const editing = runInAction(() => editStored(reloadedAgain, store));
            waiting.release(undefined);
            const paid = await settle(paying);
            await settle(Promise.resolve(editing));
            const sends =
                harness.transactionsStore.sendPaymentSilently.mock.calls
                    .length - sendsBefore;

            return { ...harness, paid, reloadedAgain, sends };
        };

        it('pays when a reload lands while the invoice is decoded', async () => {
            const { store, paid, reloadedAgain, sends } =
                await reloadWhilePaying(
                    () => BackendUtils.decodePaymentRequest as jest.Mock
                );

            expect(paid.error).toBeUndefined();
            expect(sends).toBe(1);
            expect(store.connections[0]).toBe(reloadedAgain);
            expect(reloadedAgain.totalSpendSats).toBe(2 * PAID_SATS);
        });

        it('pays when a reload lands while the balance is read', async () => {
            const { store, paid, reloadedAgain, sends } =
                await reloadWhilePaying(
                    ({ balanceStore }) => balanceStore.getLightningBalance
                );

            expect(paid.error).toBeUndefined();
            expect(sends).toBe(1);
            expect(store.connections[0]).toBe(reloadedAgain);
            expect(reloadedAgain.totalSpendSats).toBe(2 * PAID_SATS);
        });

        it('does not pay past the budget a reload spent while the node payments are listed', async () => {
            const { paid, reloadedAgain, sends } = await reloadWhilePaying(
                ({ paymentsStore }) => paymentsStore.getPayments,
                (stored) => {
                    stored.totalSpendSats = BUDGET_SATS;
                }
            );

            expect(paid.error).toEqual({
                code: Nip47ErrorCode.INSUFFICIENT_BALANCE,
                message:
                    'views.Settings.NostrWalletConnect.error.paymentExceedsBudget'
            });
            expect(sends).toBe(0);
            expect(reloadedAgain.totalSpendSats).toBe(BUDGET_SATS);
        });

        it('does not pay when the reloaded connection no longer has pay_invoice', async () => {
            const { paid, reloadedAgain, sends } = await reloadWhilePaying(
                ({ balanceStore }) => balanceStore.getLightningBalance,
                (stored) => {
                    stored.permissions = ['get_balance'];
                }
            );

            expect(paid).toEqual(PAY_RESTRICTED);
            expect(sends).toBe(0);
            expect(reloadedAgain.totalSpendSats).toBe(PAID_SATS);
        });

        // Moving to another relay gives the connection a new client
        // pubkey, so the paired client can no longer pay
        it('does not pay when the reloaded connection moves to another relay', async () => {
            const { paid, reloadedAgain, sends } = await reloadWhilePaying(
                ({ balanceStore }) => balanceStore.getLightningBalance,
                (stored, store) =>
                    store.updateConnection(stored.id, { relayUrl: NEW_RELAY })
            );

            expect(paid).toEqual(UNAUTHORIZED);
            expect(sends).toBe(0);
            expect(reloadedAgain.relayUrl).toBe(NEW_RELAY);
            expect(reloadedAgain.totalSpendSats).toBe(PAID_SATS);
        });

        // A load that fails empties the list, and the next load builds
        // the objects again from storage. The request then holds an
        // object the store no longer has, and is checked against the
        // stored one by id and client pubkey
        it('does not pay when the connections are built again from a record with another client pubkey', async () => {
            silence('error');
            const { paid, reloadedAgain, subscribed, sends } =
                await reloadWhilePaying(
                    ({ balanceStore }) => balanceStore.getLightningBalance,
                    undefined,
                    async (store) => {
                        // loadConnections writes a scheduled save before it
                        // reads, and that save reads the stored records
                        // too, so write it first: the rejected read below
                        // is then the load's own
                        await (store as any).flushScheduledSave();
                        storedItems.set(
                            NWC_CONNECTIONS_KEY,
                            JSON.stringify(
                                persistedConnections().map((stored) => ({
                                    ...stored,
                                    pubkey: hex64('f')
                                }))
                            )
                        );
                        (Storage.getItem as jest.Mock).mockRejectedValueOnce(
                            new Error('storage read failed')
                        );
                        await store.loadConnections();
                        expect(store.connections.length).toBe(0);
                        await store.loadConnections();
                    }
                );

            expect(reloadedAgain === subscribed).toBe(false);
            expect(reloadedAgain.pubkey).toBe(hex64('f'));
            expect(paid).toEqual(UNAUTHORIZED);
            expect(sends).toBe(0);
        });

        it('does not pay when the reloaded connection belongs to another node', async () => {
            const { paid, sends } = await reloadWhilePaying(
                ({ balanceStore }) => balanceStore.getLightningBalance,
                (stored) => {
                    stored.nodePubkey = 'another-node';
                }
            );

            expect(paid.error).toBeDefined();
            expect(sends).toBe(0);
        });

        it('reports the budget left after the pay debit from get_balance', async () => {
            const { subscribed } = await payAfterReload([
                'pay_invoice',
                'get_balance'
            ]);

            const balance = await clientFor(subscribed).getBalance();

            expect(balance).toEqual({
                result: { balance: (BUDGET_SATS - PAID_SATS) * 1000 },
                error: undefined
            });
        });

        it('finds the payment made after the reload with lookup_invoice', async () => {
            const { subscribed } = await payAfterReload([
                'pay_invoice',
                'lookup_invoice'
            ]);

            const found = await clientFor(subscribed).lookupInvoice({
                payment_hash: hex64('c')
            });

            expect(found.error).toBeUndefined();
            expect(found.result?.payment_hash).toBe(hex64('c'));
        });

        it('lists the payment made after the reload with list_transactions', async () => {
            const { subscribed } = await payAfterReload([
                'pay_invoice',
                'list_transactions'
            ]);

            const listed = await clientFor(subscribed).listTransactions({});

            expect(listed.error).toBeUndefined();
            expect(listed.result?.transactions).toHaveLength(1);
            expect(listed.result?.transactions[0].payment_hash).toBe(
                hex64('c')
            );
        });

        it('applies an edit to the stored connection when a reload lands while it waits for a request', async () => {
            const { store, subscribed, invoicesStore } = await payAfterReload([
                'pay_invoice',
                'make_invoice'
            ]);
            await jest.advanceTimersByTimeAsync(1000);
            const created = holdNextCall(invoicesStore.createUnifiedInvoice);
            const making = clientFor(subscribed).makeInvoice({
                amount: 1000_000
            });
            await created.entered;

            const updating = store.updateConnection(subscribed.id, {
                name: 'Renamed'
            });
            await flushMicrotasks();
            await store.loadConnections();
            const [reloadedAgain] = store.connections;
            created.release({
                paymentRequest: 'lnbc1made-after-reload',
                rHash: hex64('d')
            });
            await making;
            const updated = await updating;

            expect(updated.success).toBe(true);
            expect(store.connections[0] === reloadedAgain).toBe(true);
            expect(reloadedAgain.name).toBe('Renamed');
            expect(reloadedAgain.totalSpendSats).toBe(PAID_SATS);
            expect(reloadedAgain.activity).toHaveLength(2);

            await jest.advanceTimersByTimeAsync(1000);
            const [persisted] = persistedConnections();
            expect(persisted.name).toBe('Renamed');
            expect(persisted.totalSpendSats).toBe(PAID_SATS);
        });

        it('keeps the pay debit when list_transactions settles an earlier payment', async () => {
            const earlier = 'lnbc1settled-while-offline';
            const collaborators = payCollaborators();
            collaborators.transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_preimage: 'aa'.repeat(32),
                payment_fee: 3
            });
            const { store, connections, paymentsStore } = await startService(
                [
                    {
                        permissions: ['pay_invoice', 'list_transactions'],
                        maxAmountSats: BUDGET_SATS,
                        activity: [
                            {
                                id: earlier,
                                type: 'pay_invoice',
                                payment_source: 'lightning',
                                status: 'failed',
                                satAmount: 1000,
                                paymentHash: hex64('f'),
                                error: 'views.SendingLightning.paymentTimedOut',
                                createdAt: new Date(Date.now() - 60_000)
                            }
                        ]
                    }
                ],
                collaborators
            );
            const [subscribed] = connections;
            await store.loadConnections();
            const [reloaded] = store.connections;
            await clientFor(subscribed).payInvoice({ invoice });
            expect(reloaded.totalSpendSats).toBe(PAID_SATS);
            // the node now lists the earlier payment as settled
            paymentsStore.payments = [
                new Payment({
                    payment_request: earlier,
                    payment_hash: hex64('f'),
                    status: 'SUCCEEDED',
                    value_sat: 1000,
                    fee_sat: '0',
                    payment_preimage: hex64('9')
                })
            ];

            const listed = await clientFor(subscribed).listTransactions({});

            expect(listed.error).toBeUndefined();
            expect(store.connections[0] === reloaded).toBe(true);
            expect(reloaded.totalSpendSats).toBe(PAID_SATS + 1000);
            expect(
                reloaded.activity.find((a) => a.id === earlier)?.status
            ).toBe('success');
        });
    });

    it('does not melt ecash when the wallet is switched before the request starts', async () => {
        const payLnInvoiceFromEcash = jest.fn();
        const { store, settingsStore } = createStore({
            cashuStore: {
                selectedMintUrl: 'https://mint.example',
                isProperlyConfigured: () => true,
                getPayReq: jest.fn(),
                payLnInvoiceFromEcash
            }
        });
        store.cashuEnabled = true;
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });
        const isCurrent = settingsStore.getConnectionGuard();
        settingsStore.connectionSeq++;

        const response = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            isCurrent
        );

        expect(response).toEqual(SWITCHED);
        expect(payLnInvoiceFromEcash).not.toHaveBeenCalled();
    });

    it('does not melt ecash when the wallet is switched while the invoice is decoded', async () => {
        jest.spyOn(
            NostrConnectUtils,
            'getPayInvoiceAmountSats'
        ).mockResolvedValue(5000);
        const payLnInvoiceFromEcash = jest.fn();
        const { store, settingsStore, cashuStore } = createStore({
            cashuStore: {
                selectedMintUrl: 'https://mint.example',
                isProperlyConfigured: () => true,
                spendableBalanceSats: 100_000,
                getPayReq: jest.fn(),
                payLnInvoiceFromEcash
            }
        });
        cashuStore.getPayReq.mockImplementation(async () => {
            settingsStore.connectionSeq++;
            return {
                paymentRequest: invoice,
                payReq: new Invoice({
                    payment_request: invoice,
                    num_satoshis: '5000'
                } as any),
                meltQuotes: [],
                plannerSkips: [],
                mintBalance: 100_000,
                amount: 5000
            };
        });
        store.cashuEnabled = true;
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            settingsStore.getConnectionGuard()
        );

        expect(cashuStore.getPayReq).toHaveBeenCalledWith(invoice);
        expect(response).toEqual(SWITCHED);
        expect(payLnInvoiceFromEcash).not.toHaveBeenCalled();
    });

    describe('and a connection delete or update', () => {
        // Starts one payment and holds it at the node, then queues a second
        // request on the same connection behind it
        const queueBehindPayment = async () => {
            const harness = await startService(
                [{ permissions: ['pay_invoice'], maxAmountSats: 100000 }],
                payCollaborators()
            );
            const [connection] = harness.connections;
            const client = clientFor(connection);
            const firstPayment = holdNextCall<any>(
                harness.transactionsStore.sendPaymentSilently
            );
            const first = client.payInvoice({ invoice });
            await firstPayment.entered;
            const queued = client.payInvoice({ invoice: 'lnbc1queued' });
            await flushMicrotasks();
            return { ...harness, connection, firstPayment, first, queued };
        };

        it('does not run a queued request when the connection is deleted', async () => {
            const {
                store,
                transactionsStore,
                connection,
                firstPayment,
                first,
                queued
            } = await queueBehindPayment();

            const deletion = store.deleteConnection(connection.id);
            await flushMicrotasks();
            firstPayment.release({});
            await first;

            expect(await queued).toEqual(UNAUTHORIZED);
            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
            await settle(deletion);
            expect(store.connections).toHaveLength(0);
        });

        it('does not run a queued request while its pay permission is removed', async () => {
            const {
                store,
                transactionsStore,
                connection,
                firstPayment,
                first,
                queued
            } = await queueBehindPayment();

            const update = store.updateConnection(connection.id, {
                permissions: ['get_balance']
            });
            await flushMicrotasks();
            firstPayment.release({});
            await first;

            expect(await queued).toEqual(RATE_LIMITED);
            expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(
                1
            );
            expect((await settle(update)).success).toBe(true);
            expect(connection.hasPermission('pay_invoice')).toBe(false);
        });

        it('does not pay when an update removes pay_invoice while the balance is read', async () => {
            const harness = await startService(
                [{ permissions: ['pay_invoice'], maxAmountSats: 100000 }],
                payCollaborators()
            );
            const { store, balanceStore, transactionsStore } = harness;
            const [connection] = harness.connections;
            const balanceRead = holdNextCall<any>(
                balanceStore.getLightningBalance
            );

            const paying = clientFor(connection).payInvoice({ invoice });
            await settle(balanceRead.entered);
            const update = store.updateConnection(connection.id, {
                permissions: ['get_balance']
            });
            await flushMicrotasks();
            balanceRead.release({ lightningBalance: 100000 });

            expect((await settle(paying)).error).toBeDefined();
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect((await settle(update)).success).toBe(true);
            expect(connection.hasPermission('pay_invoice')).toBe(false);
        });

        it('does not pay for a stored connection without pay_invoice', async () => {
            const { store, settingsStore, transactionsStore } = createStore(
                payCollaborators()
            );
            const connection = addConnection(store, {
                permissions: ['get_balance'],
                maxAmountSats: 100000
            });

            const response = await (store as any).handleLightningPayInvoice(
                connection,
                { invoice },
                settingsStore.getConnectionGuard()
            );

            expect(response).toEqual(PAY_RESTRICTED);
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
        });

        it('does not pay when the connection is deleted while the balance is read', async () => {
            const { store, settingsStore, balanceStore, transactionsStore } =
                createStore(payCollaborators());
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });
            let deletion: Promise<unknown> = Promise.resolve();
            balanceStore.getLightningBalance.mockImplementation(async () => {
                deletion = store.deleteConnection(connection.id);
                return { lightningBalance: 100000 };
            });

            const response = await (store as any).handleLightningPayInvoice(
                connection,
                { invoice },
                settingsStore.getConnectionGuard()
            );

            expect(response).toEqual(UNAUTHORIZED);
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            await settle(deletion);
        });

        it('does not pay when the connection was removed from the store', async () => {
            const { store, settingsStore, transactionsStore } = createStore(
                payCollaborators()
            );
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });
            (BackendUtils.decodePaymentRequest as jest.Mock).mockImplementation(
                async () => {
                    store.connections = [];
                    return {};
                }
            );

            const response = await (store as any).handleLightningPayInvoice(
                connection,
                { invoice },
                settingsStore.getConnectionGuard()
            );

            expect(response).toEqual(UNAUTHORIZED);
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(connection.activity).toEqual([]);
        });

        it('does not melt ecash for a connection that is being deleted', async () => {
            const payLnInvoiceFromEcash = jest.fn();
            const { store, settingsStore } = createStore({
                cashuStore: {
                    selectedMintUrl: 'https://mint.example',
                    isProperlyConfigured: () => true,
                    getPayReq: jest.fn(),
                    payLnInvoiceFromEcash
                }
            });
            store.cashuEnabled = true;
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });
            const isCurrent = settingsStore.getConnectionGuard();
            const keyWrite = holdNextWrite(NWC_CLIENT_KEYS);
            const deletion = store.deleteConnection(connection.id);

            const response = await (store as any).handleCashuPayInvoice(
                connection,
                { invoice },
                isCurrent
            );

            expect(response).toEqual(UNAUTHORIZED);
            expect(payLnInvoiceFromEcash).not.toHaveBeenCalled();
            keyWrite.release();
            await settle(deletion);
        });
    });
});

describe('NostrWalletConnectStore handleLightningPayInvoice fee cap', () => {
    beforeEach(() => {
        (BackendUtils.decodePaymentRequest as jest.Mock).mockResolvedValue({
            timestamp: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600'
        });
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockImplementation(
            async (invoice: string) => ({
                paymentRequest: invoice,
                paymentHash: '',
                descriptionHash: '',
                description: '',
                amount: 5000,
                expiryTime: 0,
                createdAt: 0,
                isExpired: false,
                network: 'bitcoin'
            })
        );
        jest.spyOn(
            NostrConnectUtils,
            'resolvePayInvoiceAmount'
        ).mockResolvedValue({ amountSats: 5000, zeroAmountInvoice: false });
    });

    afterEach(() => jest.restoreAllMocks());

    function buildHandlerStore() {
        return createStore({
            transactionsStore: {
                sendPaymentSilently: jest.fn().mockResolvedValue({}),
                getPaymentOutcome: jest.fn().mockReturnValue({})
            },
            balanceStore: {
                getLightningBalance: jest
                    .fn()
                    .mockResolvedValue({ lightningBalance: 100000 })
            },
            paymentsStore: {
                payments: [],
                getPayments: jest.fn().mockResolvedValue([])
            }
        });
    }

    const sentFeeLimits = (transactionsStore: any) =>
        (transactionsStore.sendPaymentSilently as jest.Mock).mock.calls.map(
            (call) => call[0].fee_limit_sat
        );

    it('limits the fee cap to the budget left after the amount', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5400
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice: 'lnbc1fee-cap-a'
            },
            () => true
        );

        expect(sentFeeLimits(transactionsStore)).toEqual([400]);
    });

    it('keeps the full fee cap when the connection has no budget', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice']
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice: 'lnbc1fee-cap-a'
            },
            () => true
        );

        expect(sentFeeLimits(transactionsStore)).toEqual([1000]);
    });

    it('holds the fee cap of an in-flight payment against later payments', async () => {
        jest.spyOn(
            NostrConnectUtils,
            'resolveLightningPaymentInTransit'
        ).mockReturnValue({ inTransit: true } as any);
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 11000
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice: 'lnbc1fee-cap-a'
            },
            () => true
        );
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.activity[0].feeLimitSats).toBe(1000);
        expect(connection.pendingSpendSats).toBe(6000);

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice: 'lnbc1fee-cap-b'
            },
            () => true
        );
        expect(connection.pendingSpendSats).toBe(11000);

        const third = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-c' },
            () => true
        );

        // sent: 5000 + 1000 and 5000 + 0, within the 11000 sat budget
        expect(sentFeeLimits(transactionsStore)).toEqual([1000, 0]);
        expect(third.error?.code).toBe(Nip47ErrorCode.INSUFFICIENT_BALANCE);
    });

    it('says the budget limited the fee cap when the payment fails', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'No route found.'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5400
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        const expected =
            'No route found. stores.NostrWalletConnectStore.error.feeLimitReducedByBudget';
        expect(response.error).toEqual({
            code: Nip47ErrorCode.FAILED_TO_PAY_INVOICE,
            message: expected
        });
        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].error).toBe(expected);
    });

    it('leaves the error unchanged when the full fee cap was sent', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'No route found.'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 6000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(sentFeeLimits(transactionsStore)).toEqual([1000]);
        expect(response.error?.message).toBe('No route found.');
    });

    it('sends the full fee cap and holds the fee reserve when the backend ignores fee limits', async () => {
        (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(
            false
        );
        jest.spyOn(
            NostrConnectUtils,
            'resolveLightningPaymentInTransit'
        ).mockReturnValue({ inTransit: true } as any);
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5400
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice: 'lnbc1fee-cap-a'
            },
            () => true
        );

        // reserve: max(1% of 5000, 10) = 50
        expect(sentFeeLimits(transactionsStore)).toEqual([1000]);
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.activity[0].feeLimitSats).toBe(50);
        expect(connection.pendingSpendSats).toBe(5050);
        expect(connection.remainingBudget).toBe(350);
    });

    it('refuses before paying when the budget covers the amount but not the fee reserve on a backend that ignores fee limits', async () => {
        (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(
            false
        );
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5049
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error).toEqual({
            code: Nip47ErrorCode.INSUFFICIENT_BALANCE,
            message:
                'stores.NostrWalletConnectStore.error.paymentAndFeeReserveExceedBudget'
        });
        expect(connection.activity).toHaveLength(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    it('uses a 10 sat fee reserve for small payments on a backend that ignores fee limits', async () => {
        (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(
            false
        );
        jest.spyOn(
            NostrConnectUtils,
            'resolvePayInvoiceAmount'
        ).mockResolvedValue({ amountSats: 100, zeroAmountInvoice: false });
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 109
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error?.code).toBe(Nip47ErrorCode.INSUFFICIENT_BALANCE);
    });

    it('pays when the budget covers the fee reserve and debits the fee paid on a backend that ignores fee limits', async () => {
        (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(
            false
        );
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_preimage: 'ab'.repeat(32),
            payment_fee: '7',
            isIncomplete: false
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5050
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledTimes(1);
        expect(response.error).toBeUndefined();
        expect(connection.totalSpendSats).toBe(5007);
        expect(connection.pendingSpendSats).toBe(0);
    });

    // LNbits' LndHub extension reports an outgoing fee as negative msat
    // (#5254); the fee still comes out of the budget
    it('debits the fee of an LNbits payment that reports it as negative', async () => {
        (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(
            false
        );
        const { store, transactionsStore } = buildHandlerStore();
        const lnbitsPayInvoice = new Payment({
            payment_error: '',
            payment_preimage: 'ab'.repeat(32),
            payment_route: {},
            fee_msat: -5000,
            fee: -5
        });
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_preimage: lnbitsPayInvoice.getPreimage,
            payment_fee: lnbitsPayInvoice.getFee,
            isIncomplete: false
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5050
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(connection.totalSpendSats).toBe(5005);
        expect(connection.pendingSpendSats).toBe(0);
    });

    it('requires no fee reserve when the backend enforces the fee limit', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5000
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(sentFeeLimits(transactionsStore)).toEqual([0]);
    });

    it('leaves the error unchanged when the backend ignores fee limits', async () => {
        (BackendUtils.supportsCustomFeeLimit as jest.Mock).mockReturnValue(
            false
        );
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'No route found.'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5400
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(response.error?.message).toBe('No route found.');
        expect(connection.activity[0].error).toBe('No route found.');
    });

    it('leaves a non-route error unchanged when the fee cap was reduced', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'error.failureReasonInsufficientBalance'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5400
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(sentFeeLimits(transactionsStore)).toEqual([400]);
        expect(response.error).toEqual({
            code: Nip47ErrorCode.FAILED_TO_PAY_INVOICE,
            message: 'error.failureReasonInsufficientBalance'
        });
        expect(connection.activity[0].error).toBe(
            'error.failureReasonInsufficientBalance'
        );
    });

    it('leaves an invoice-state error unchanged when the fee cap was reduced', async () => {
        const { store, transactionsStore } = buildHandlerStore();
        transactionsStore.getPaymentOutcome.mockReturnValue({
            error: true,
            payment_error: 'invoice expired'
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5400
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1fee-cap-a' },
            () => true
        );

        expect(response.error?.message).toBe('invoice expired');
        expect(connection.activity).toHaveLength(0);
    });
});

describe('NostrWalletConnectStore pay_invoice hold before the send', () => {
    const invoice = 'lnbc1holdbeforesend';
    const paymentHash = hex64('c');

    const storedActivity = () => persistedConnections()[0].activity;

    const settledPayment = () =>
        new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 5000,
            fee_sat: '10',
            payment_preimage: hex64('d')
        });

    const failedActivity = () => ({
        id: invoice,
        type: 'pay_invoice',
        payment_source: 'lightning',
        status: 'failed',
        error: 'error.failureReasonNoRoute',
        satAmount: 5000,
        paymentHash,
        createdAt: new Date(Date.now() - 60_000)
    });

    beforeEach(() => {
        (BackendUtils.decodePaymentRequest as jest.Mock).mockResolvedValue({
            timestamp: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600'
        });
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: invoice,
            paymentHash,
            descriptionHash: '',
            description: '',
            amount: 5000,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(
            NostrConnectUtils,
            'resolvePayInvoiceAmount'
        ).mockResolvedValue({ amountSats: 5000, zeroAmountInvoice: false });
        jest.spyOn(
            NostrConnectUtils,
            'getPayInvoiceAmountSats'
        ).mockResolvedValue(5000);
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPayment'
        ).mockImplementation(() => undefined);
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPaymentFailed'
        ).mockImplementation(() => undefined);
    });

    describe('over Lightning', () => {
        async function buildStore(activity: any[] = []) {
            const harness = createStore({
                transactionsStore: {
                    sendPaymentSilently: jest.fn().mockResolvedValue({}),
                    getPaymentOutcome: jest.fn().mockReturnValue({})
                }
            });
            const connection = addConnection(harness.store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 6000,
                activity
            });
            await harness.store.saveConnections();
            const pay = (isCurrent = () => true) =>
                (harness.store as any).handleLightningPayInvoice(
                    connection,
                    { invoice },
                    isCurrent
                );
            return { ...harness, connection, pay };
        }

        it('stores the hold before the payment is sent', async () => {
            const { transactionsStore, pay } = await buildStore();
            let atSend: any[] = [];
            transactionsStore.sendPaymentSilently.mockImplementation(
                async () => {
                    atSend = storedActivity();
                    return {};
                }
            );
            transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_preimage: hex64('d'),
                payment_fee: 10
            });

            const response = await pay();

            expect(atSend).toHaveLength(1);
            expect(atSend[0]).toMatchObject({
                id: invoice,
                status: 'pending',
                satAmount: 5000,
                feeLimitSats: 1000,
                paymentHash
            });
            expect(response.result?.preimage).toBe(hex64('d'));
            expect(storedActivity()).toHaveLength(1);
            expect(storedActivity()[0].status).toBe('success');
            expect(persistedConnections()[0].totalSpendSats).toBe(5010);
        });

        it('debits a payment once that settled after the app was stopped', async () => {
            const { transactionsStore, pay } = await buildStore();
            const send = holdNextCall(transactionsStore.sendPaymentSilently);
            void pay();
            await send.entered;

            // a new process, with only what was stored
            const { store } = createStore({
                paymentsStore: {
                    payments: [settledPayment()],
                    getPayments: jest.fn().mockResolvedValue([settledPayment()])
                }
            });
            await store.loadConnections();
            const [connection] = store.connections;
            expect(connection.canSpend(5000)).toBe(false);

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );
            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('success');
            expect(connection.totalSpendSats).toBe(5010);
            expect(connection.pendingSpendSats).toBe(0);
        });

        it('does not send when the hold cannot be stored', async () => {
            silence('error');
            const { connection, transactionsStore, pay } = await buildStore([
                failedActivity()
            ]);
            failWrites(NWC_CONNECTIONS_KEY, { once: true });

            const response = await pay();

            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(response.error?.code).toBe(Nip47ErrorCode.INTERNAL_ERROR);
            expect(connection.pendingSpendSats).toBe(0);
            // the earlier attempt's row is back
            expect(connection.activity).toHaveLength(1);
            expect(connection.activity[0]).toMatchObject({
                status: 'failed',
                error: 'error.failureReasonNoRoute'
            });
        });

        it('does not send when the wallet is switched while the hold is stored', async () => {
            const { settingsStore, transactionsStore, pay } =
                await buildStore();
            const write = holdNextWrite(NWC_CONNECTIONS_KEY);
            const paying = pay(settingsStore.getConnectionGuard());
            await write.entered;
            settingsStore.connectionSeq++;
            write.release();

            const response = await paying;

            expect(response.error?.message).toBe(
                'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
            );
            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(storedActivity()).toEqual([]);
        });

        it('stores the failure in place of the hold', async () => {
            const { connection, transactionsStore, pay } = await buildStore();
            transactionsStore.getPaymentOutcome.mockReturnValue({
                error: true,
                payment_error: 'error.failureReasonNoRoute',
                status: 'FAILED'
            });

            const response = await pay();

            expect(response.error?.code).toBe(
                Nip47ErrorCode.FAILED_TO_PAY_INVOICE
            );
            expect(connection.pendingSpendSats).toBe(0);
            expect(storedActivity()).toHaveLength(1);
            expect(storedActivity()[0].status).toBe('failed');
        });

        it('removes the hold when the node refuses the send for another payment', async () => {
            const { transactionsStore, pay } = await buildStore();
            transactionsStore.getPaymentOutcome.mockReturnValue({
                error: true,
                payment_error: 'invoice is already paid'
            });

            const response = await pay();

            expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
            expect(storedActivity()).toEqual([]);
        });

        it('keeps the hold while sending when the node still lists the earlier failed attempt', async () => {
            const { store, connection, transactionsStore, paymentsStore, pay } =
                await buildStore([failedActivity()]);
            paymentsStore.payments = [
                new Payment({
                    payment_request: invoice,
                    payment_hash: paymentHash,
                    status: 'FAILED',
                    value_sat: 5000
                })
            ];
            const send = holdNextCall(transactionsStore.sendPaymentSilently);
            transactionsStore.getPaymentOutcome.mockReturnValue({
                payment_preimage: hex64('d'),
                payment_fee: 10
            });
            const paying = pay();
            await send.entered;

            await (store as any).handleListTransactions(connection, {});

            expect(connection.activity[0].status).toBe('pending');
            expect(connection.pendingSpendSats).toBeGreaterThanOrEqual(5000);

            send.release({});
            await paying;
            expect(connection.activity[0].status).toBe('success');
            expect(connection.totalSpendSats).toBe(5010);
        });
    });

    describe('over Cashu', () => {
        async function buildStore() {
            const cashuStore: any = {
                selectedMintUrl: 'https://mint.example',
                spendableBalanceSats: 100_000,
                getPayReq: jest.fn().mockResolvedValue({
                    paymentRequest: invoice,
                    payReq: new Invoice({
                        payment_request: invoice,
                        num_satoshis: '5000'
                    } as any),
                    meltQuote: { quote: 'q-1', amount: 5000, fee_reserve: 50 },
                    feeEstimate: 50,
                    meltQuotes: [],
                    multiMint: false
                }),
                payLnInvoiceFromEcash: jest.fn(),
                isProperlyConfigured: () => true,
                cdkInitialized: true,
                payments: [],
                pendingMelts: []
            };
            const harness = createStore({ cashuStore });
            harness.store.cashuEnabled = true;
            const connection = addConnection(harness.store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 6000
            });
            await harness.store.saveConnections();
            const pay = () =>
                (harness.store as any).handleCashuPayInvoice(
                    connection,
                    { invoice },
                    () => true
                );
            return { ...harness, connection, pay };
        }

        const settledMelt = () =>
            new CashuPayment({
                bolt11: invoice,
                amount: 5000,
                fee: 7,
                status: 'SUCCEEDED',
                payment_preimage: hex64('b')
            } as any);

        it('stores the hold before the melt and keeps it until the melt returns', async () => {
            const { store, connection, cashuStore, pay } = await buildStore();
            const melt = holdNextCall<CashuPayment>(
                cashuStore.payLnInvoiceFromEcash
            );
            const paying = pay();
            await melt.entered;

            expect(storedActivity()[0]).toMatchObject({
                status: 'pending',
                payment_source: 'cashu',
                satAmount: 5000,
                feeLimitSats: 50
            });
            // CashuStore does not track the melt yet
            await (store as any).handleListTransactions(connection, {});
            expect(connection.pendingSpendSats).toBe(5050);

            melt.release(settledMelt());
            await paying;
            expect(connection.pendingSpendSats).toBe(0);
            expect(connection.totalSpendSats).toBe(5007);
        });

        it.each([
            ['debits a melt that settled', [settledMelt()], 'success', 5007],
            ['releases a melt that was never made', [], 'failed', 0]
        ])(
            '%s after the app was stopped',
            async (_name, payments, status, spent) => {
                const { cashuStore, pay } = await buildStore();
                const melt = holdNextCall(cashuStore.payLnInvoiceFromEcash);
                void pay();
                await melt.entered;

                const { store } = createStore({
                    cashuStore: { ...cashuStore, payments }
                });
                await store.loadConnections();
                const [connection] = store.connections;
                await (store as any).reconcilePendingPayInvoiceActivities(
                    connection
                );

                expect(connection.activity[0].status).toBe(status);
                expect(connection.totalSpendSats).toBe(spent);
                expect(connection.pendingSpendSats).toBe(0);
            }
        );

        it('replaces the hold with the failure when the melt fails', async () => {
            const { connection, cashuStore, pay } = await buildStore();
            cashuStore.payLnInvoiceFromEcash.mockResolvedValue(undefined);
            cashuStore.paymentErrorMsg = 'mint refused';

            const response = await pay();

            expect(response.error?.message).toBe('mint refused');
            expect(connection.pendingSpendSats).toBe(0);
            expect(storedActivity()).toHaveLength(1);
            expect(storedActivity()[0].status).toBe('failed');
        });
    });
});

describe('NostrWalletConnectStore handleLightningPayInvoice payments refresh failure', () => {
    beforeEach(() => {
        (BackendUtils.decodePaymentRequest as jest.Mock).mockResolvedValue({
            timestamp: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600'
        });
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockImplementation(
            async (invoice: string) => ({
                paymentRequest: invoice,
                paymentHash: '',
                descriptionHash: '',
                description: '',
                amount: 5000,
                expiryTime: 0,
                createdAt: 0,
                isExpired: false,
                network: 'bitcoin'
            })
        );
        jest.spyOn(
            NostrConnectUtils,
            'resolvePayInvoiceAmount'
        ).mockResolvedValue({ amountSats: 5000, zeroAmountInvoice: false });
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    function buildStore(outcome: any) {
        return createStore({
            transactionsStore: {
                sendPaymentSilently: jest.fn().mockResolvedValue({}),
                getPaymentOutcome: jest.fn().mockReturnValue(outcome)
            },
            balanceStore: {
                getLightningBalance: jest
                    .fn()
                    .mockResolvedValue({ lightningBalance: 100000 })
            },
            paymentsStore: {
                payments: [],
                // the lookup before the send succeeds; the refresh after it
                // fails
                getPayments: jest
                    .fn()
                    .mockResolvedValueOnce([])
                    .mockRejectedValue(new Error('node unreachable'))
            }
        });
    }

    it('debits the budget for a paid invoice when the payments refresh fails', async () => {
        const { store } = buildStore({
            payment_preimage: 'aa'.repeat(32),
            payment_fee: 3
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 10000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1refresh-fail-paid' },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result.preimage).toBe('aa'.repeat(32));
        expect(connection.totalSpendSats).toBe(5003);
        expect(connection.activity[0].status).toBe('success');
    });

    it('holds the budget for a timed-out payment when the payments refresh fails', async () => {
        const { store } = buildStore({
            error: true,
            payment_error: 'views.SendingLightning.paymentTimedOut'
        });
        jest.spyOn(
            NostrConnectUtils,
            'isPaymentTimedOutMessage'
        ).mockReturnValue(true);
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 10000
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            { invoice: 'lnbc1refresh-fail-timeout' },
            () => true
        );

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBeGreaterThanOrEqual(5000);
    });
});

describe('NostrWalletConnectStore handleLightningPayInvoice zero-amount invoices', () => {
    const invoice = 'lnbc1zero-amount';
    const paymentHash = hex64('e');

    // exercise the real amount resolver: only the decoded invoice varies
    const mockInvoiceAmount = (sats: number, num_msat?: string) => {
        (BackendUtils.decodePaymentRequest as jest.Mock).mockResolvedValue({
            timestamp: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600',
            ...(sats > 0 && { num_satoshis: String(sats) }),
            ...(num_msat && { num_msat })
        });
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: invoice,
            paymentHash,
            descriptionHash: '',
            description: '',
            amount: sats,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
    };

    beforeEach(() => mockInvoiceAmount(0));

    afterEach(() => jest.restoreAllMocks());

    function buildHandlerStore(nodePayments: Payment[] = []) {
        return createStore({
            transactionsStore: {
                reset: jest.fn(),
                sendPayment: jest.fn(),
                sendPaymentSilently: jest.fn().mockResolvedValue({}),
                getPaymentOutcome: jest.fn().mockReturnValue({
                    payment_hash: paymentHash,
                    payment_preimage: hex64('f'),
                    payment_fee: 0,
                    status: 'SUCCEEDED',
                    isIncomplete: false
                })
            },
            balanceStore: {
                getLightningBalance: jest
                    .fn()
                    .mockResolvedValue({ lightningBalance: 100000 })
            },
            paymentsStore: {
                payments: nodePayments,
                getPayments: jest.fn().mockResolvedValue(nodePayments)
            }
        });
    }

    it('pays a zero-amount invoice with the requested amount and debits it', async () => {
        mockInvoiceAmount(0);
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 7000,
            fee_sat: '3',
            payment_preimage: hex64('f')
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            settled
        ]);
        // not listed before the send, settled after it
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [settled]
                : []
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice, amount: 7_000_000 },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).toHaveBeenCalledWith(
            expect.objectContaining({
                payment_request: invoice,
                amount: '7000'
            })
        );
        expect(response.error).toBeUndefined();
        expect(connection.activity[0].satAmount).toBe(7000);
        expect(connection.totalSpendSats).toBe(7003);
    });

    it('rejects a zero-amount invoice when no amount was requested', async () => {
        mockInvoiceAmount(0);
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
    });

    it.each([0, -1000, 1500, Number.NaN, Number.POSITIVE_INFINITY])(
        'rejects an unusable requested amount (%p msat)',
        async (amount) => {
            mockInvoiceAmount(0);
            const { store, transactionsStore } = buildHandlerStore();
            const connection = addConnection(store, {
                permissions: ['pay_invoice'],
                maxAmountSats: 100000
            });

            const response = await (store as any).handleLightningPayInvoice(
                connection,
                { invoice, amount },
                () => true
            );

            expect(
                transactionsStore.sendPaymentSilently
            ).not.toHaveBeenCalled();
            expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        }
    );

    it('enforces the connection budget on the requested amount', async () => {
        mockInvoiceAmount(0);
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 5000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice, amount: 7_000_000 },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe(Nip47ErrorCode.INSUFFICIENT_BALANCE);
    });

    it('checks the node balance against the requested amount', async () => {
        mockInvoiceAmount(0);
        const { store, transactionsStore } = buildHandlerStore();
        (store as any).balanceStore.getLightningBalance = jest
            .fn()
            .mockResolvedValue({ lightningBalance: 1000 });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice, amount: 7_000_000 },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error?.code).toBe(Nip47ErrorCode.INSUFFICIENT_BALANCE);
    });

    it('ignores the requested amount when the invoice has one', async () => {
        mockInvoiceAmount(5000);
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice,
                amount: 90_000_000
            },
            () => true
        );

        const call = (transactionsStore.sendPaymentSilently as jest.Mock).mock
            .calls[0][0];
        expect(call.payment_request).toBe(invoice);
        expect(call.amount).toBeUndefined();
    });

    it('treats a sub-sat invoice as having an amount', async () => {
        mockInvoiceAmount(0, '500');
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice,
                amount: 7_000_000
            },
            () => true
        );

        const call = (transactionsStore.sendPaymentSilently as jest.Mock).mock
            .calls[0][0];
        expect(call.amount).toBeUndefined();
    });

    it('debits a fractional amount and fee rounded up', async () => {
        // 1999 msat invoice paid with a 500 msat fee: 2499 msat spent
        mockInvoiceAmount(1, '1999');
        const settled = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_msat: '1999',
            fee_msat: '500',
            payment_preimage: hex64('f')
        });
        const { store, transactionsStore, paymentsStore } = buildHandlerStore([
            settled
        ]);
        // listed once this request has sent: a payment the lookup before
        // the send finds was made elsewhere and is refused
        paymentsStore.getPayments = jest.fn(async () =>
            transactionsStore.sendPaymentSilently.mock.calls.length > 0
                ? [settled]
                : []
        );
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(connection.activity[0].satAmount).toBe(2);
        expect(connection.totalSpendSats).toBe(3);
    });

    it('refuses a fractional amount the budget can only cover rounded down', async () => {
        mockInvoiceAmount(1, '1999');
        const { store, transactionsStore } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 1
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error?.code).toBe(Nip47ErrorCode.INSUFFICIENT_BALANCE);
    });

    it('records the requested amount when the payment is still in transit', async () => {
        mockInvoiceAmount(0);
        jest.spyOn(
            NostrConnectUtils,
            'resolveLightningPaymentInTransit'
        ).mockReturnValue({ inTransit: true } as any);
        const { store } = buildHandlerStore();
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice, amount: 7_000_000 },
            () => true
        );

        expect(response.error).toBeUndefined();
        expect(response.result?.preimage).toBe('');
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.activity[0].satAmount).toBe(7000);
        // the amount plus the 1000 sat fee cap it was sent with
        expect(connection.pendingSpendSats).toBe(8000);
    });

    it('refuses a zero-amount invoice the wallet already paid', async () => {
        mockInvoiceAmount(0);
        const alreadyPaid = new Payment({
            payment_request: invoice,
            payment_hash: paymentHash,
            status: 'SUCCEEDED',
            value_sat: 3000,
            fee_sat: '2',
            payment_preimage: hex64('f')
        });
        const { store, transactionsStore } = buildHandlerStore([alreadyPaid]);
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000
        });

        const response = await (store as any).handleLightningPayInvoice(
            connection,
            { invoice, amount: 7_000_000 },
            () => true
        );

        expect(transactionsStore.sendPaymentSilently).not.toHaveBeenCalled();
        expect(response.error?.code).toBe(Nip47ErrorCode.INVALID_INVOICE);
        expect(connection.activity).toHaveLength(0);
        expect(connection.totalSpendSats).toBe(0);
    });

    // An invoice paid elsewhere is only adopted after an own failed attempt,
    // which may be the payment the node lists
    it('debits a fractional amount rounded up when it adopts a payment after an own failed attempt', async () => {
        mockInvoiceAmount(0);
        // CLN lists the exact amount: 2999 msat paid with a 2000 msat fee
        const alreadyPaid = new Payment({
            bolt11: invoice,
            payment_hash: paymentHash,
            status: 'complete',
            amount_msat: '2999msat',
            amount_sent_msat: '4999msat',
            payment_preimage: hex64('f')
        });
        const { store, transactionsStore } = buildHandlerStore([alreadyPaid]);
        transactionsStore.getPaymentOutcome.mockReturnValue({
            payment_hash: paymentHash,
            payment_preimage: null,
            payment_fee: 0,
            error: true,
            payment_error: 'invoice is already paid',
            status: 'FAILED',
            isIncomplete: true
        });
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 100000,
            activity: [
                {
                    id: invoice,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'failed',
                    error: 'Connection reset',
                    satAmount: 7000,
                    paymentHash,
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });

        await (store as any).handleLightningPayInvoice(
            connection,
            {
                invoice,
                amount: 7_000_000
            },
            () => true
        );

        expect(connection.activity[0].satAmount).toBe(3);
        expect(connection.totalSpendSats).toBe(5);
    });
});

describe('NostrWalletConnectStore sign_message', () => {
    function buildStore(signMessage: jest.Mock) {
        return createStore({ messageSignStore: { signMessage } }).store;
    }

    it('rejects a missing or empty message without signing', async () => {
        const signMessage = jest.fn();
        const store = buildStore(signMessage);

        const missing = await (store as any).handleSignMessage({});
        const empty = await (store as any).handleSignMessage({
            message: ''
        });

        expect(signMessage).not.toHaveBeenCalled();
        expect(missing).toEqual({
            result: undefined,
            error: {
                code: 'OTHER',
                message:
                    'stores.NostrWalletConnectStore.error.invalidSignMessage'
            }
        });
        expect(empty.error.code).toBe('OTHER');
    });

    it('signs a valid message with the node identity key', async () => {
        const signMessage = jest.fn().mockResolvedValue('zbase-signature');
        const store = buildStore(signMessage);

        const response = await (store as any).handleSignMessage({
            message: 'lnurl-auth-challenge'
        });

        expect(signMessage).toHaveBeenCalledWith(
            'lnurl-auth-challenge',
            'lightning'
        );
        expect(response).toEqual({
            result: {
                message: 'lnurl-auth-challenge',
                signature: 'zbase-signature'
            },
            error: undefined
        });
    });

    it('refuses the LNURL-auth canonical phrase without signing', async () => {
        const signMessage = jest.fn();
        const store = buildStore(signMessage);

        const response = await (store as any).handleSignMessage({
            message: `  ${LNURLAUTH_CANONICAL_PHRASE.toLowerCase()}\n`
        });

        expect(signMessage).not.toHaveBeenCalled();
        expect(response).toEqual({
            result: undefined,
            error: {
                code: 'RESTRICTED',
                message: 'views.Settings.SignMessage.reservedMessage'
            }
        });
    });

    it.each([
        ['ZEUS Pay', `${ZEUS_PAY_AUTH_TAG}${'cd'.repeat(64)}`],
        ['Olympus', `${OLYMPUS_AUTH_TAG}${'cd'.repeat(64)}`],
        ['bare legacy', 'cd'.repeat(64)]
    ])(
        'refuses a %s auth challenge without signing',
        async (_kind: string, message: string) => {
            const signMessage = jest.fn();
            const store = buildStore(signMessage);

            const response = await (store as any).handleSignMessage({
                message
            });

            expect(signMessage).not.toHaveBeenCalled();
            expect(response).toEqual({
                result: undefined,
                error: {
                    code: 'RESTRICTED',
                    message: 'views.Settings.SignMessage.serviceAuthChallenge'
                }
            });
        }
    );

    it('omits sign_message from get_info when the backend cannot sign', async () => {
        (BackendUtils.supportsMessageSigning as jest.Mock).mockReturnValue(
            false
        );
        const store = buildStore(jest.fn());
        const connection = {
            permissions: ['get_info', 'sign_message'],
            displayName: 'Test App'
        };

        const response = await (store as any).handleGetInfo(connection);

        expect(response.result.methods).toEqual(['get_info']);
    });
});

const cashuPaymentPlanFor = (invoice: string, overrides: any = {}) => ({
    paymentRequest: invoice,
    payReq: new Invoice({
        payment_request: invoice,
        num_satoshis: '100'
    } as any),
    meltQuote: { quote: 'quote-1', amount: 100, fee_reserve: 2 },
    meltQuotes: [],
    plannerSkips: [],
    feeEstimate: 2,
    mintBalance: 100_000,
    amount: 100,
    ...overrides
});

describe('NostrWalletConnectStore cashu pay_invoice preimage', () => {
    const invoice = 'lnbc1cashupreimagetest';
    const preimage = 'a'.repeat(64);
    const paidMelt = {
        isFailed: false,
        getPreimage: preimage,
        getPaymentRequest: invoice,
        getFee: 1
    };

    const planFor = (overrides: any = {}) =>
        cashuPaymentPlanFor(invoice, overrides);

    // Drives handleCashuPayInvoice past its guards to the response shape.
    // The melt has already succeeded by that point, so only the fields the
    // response is built from need to be real.
    const payWith = async (
        cashuInvoice: any,
        payments: any[] = [],
        cashuOverrides: any = {},
        plan: any = planFor()
    ) => {
        const { store } = createStore({
            cashuStore: {
                selectedMintUrl: 'https://mint.example',
                spendableBalanceSats: 100_000,
                paymentError: false,
                paymentErrorMsg: '',
                getPayReq: jest.fn().mockResolvedValue(plan),
                payLnInvoiceFromEcash: jest
                    .fn()
                    .mockResolvedValue(cashuInvoice),
                isProperlyConfigured: () => true,
                payments,
                ...cashuOverrides
            }
        });
        // isCashuConfigured is a computed, so satisfy its inputs rather
        // than trying to redefine it
        store.cashuEnabled = true;
        const connection = addConnection(store, {
            permissions: ['pay_invoice']
        });
        const response = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            () => true
        );
        return {
            response,
            connection,
            plan,
            cashuStore: (store as any).cashuStore
        };
    };

    beforeEach(() => {
        jest.spyOn(
            NostrConnectUtils,
            'getPayInvoiceAmountSats'
        ).mockResolvedValue(100);
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: invoice,
            paymentHash: hex64('5'),
            descriptionHash: '',
            description: '',
            amount: 100,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPayment'
        ).mockImplementation(() => undefined);
    });

    it('returns the melt preimage and debits the amount plus fee', async () => {
        const { response, connection } = await payWith(paidMelt);

        expect(response.result.preimage).toBe(preimage);
        expect(connection.totalSpendSats).toBe(101);
        expect(connection.activity[0]).toMatchObject({
            id: invoice,
            status: 'success',
            payment_source: 'cashu',
            isBudgetDebited: true
        });
    });

    // A melt confirmed only from its quote carries no fee, and the mint may
    // have spent up to the fee reserve
    it('debits the fee reserve when the melt fee is unknown', async () => {
        const { response, connection } = await payWith({
            isFailed: false,
            getPreimage: preimage,
            getPaymentRequest: invoice,
            getFee: '',
            fee_unknown: true,
            meltResponse: { quote: { quote: 'quote-1', fee_reserve: 3 } }
        });

        expect(connection.totalSpendSats).toBe(103);
        expect(response.result.fees_paid).toBe(3000);
    });

    it('pays the plan getPayReq returned for the requested invoice', async () => {
        const { cashuStore, plan } = await payWith(paidMelt);

        expect(cashuStore.getPayReq).toHaveBeenCalledWith(invoice);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledWith({
            amount: '100',
            plan
        });
        expect(cashuStore.payLnInvoiceFromEcash.mock.calls[0][0].plan).toBe(
            plan
        );
    });

    it('pays its own plan when the store or another getPayReq call holds a different invoice', async () => {
        const other = 'lnbc1otherinvoice';
        const ownPlan = planFor();
        const otherPlan = planFor({
            paymentRequest: other,
            payReq: new Invoice({
                payment_request: other,
                num_satoshis: '7'
            } as any),
            amount: 7
        });
        // a send screen quotes another invoice while this one is quoted
        const getPayReq = jest.fn();
        getPayReq.mockImplementation(async (bolt11: string) => {
            if (bolt11 !== invoice) return otherPlan;
            await getPayReq(other);
            return ownPlan;
        });

        const { response, cashuStore } = await payWith(
            paidMelt,
            [],
            {
                getPayReq,
                // fields the store had before plans; nothing reads them now
                paymentRequest: other,
                payReq: otherPlan.payReq,
                getPayReqError: 'decoy error'
            },
            ownPlan
        );

        expect(getPayReq).toHaveBeenCalledWith(other);
        expect(response.error).toBeUndefined();
        expect(response.result.preimage).toBe(preimage);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
        expect(cashuStore.payLnInvoiceFromEcash.mock.calls[0][0].plan).toBe(
            ownPlan
        );
    });

    it('rejects the invoice with the error of its plan', async () => {
        // the plan decoded the invoice, but the mint could not quote it
        const { response, connection, cashuStore } = await payWith(
            paidMelt,
            [],
            {},
            planFor({ error: 'mint refused the quote' })
        );

        expect(response.result).toBeUndefined();
        expect(response.error).toEqual({
            code: Nip47ErrorCode.INVALID_INVOICE,
            message: 'mint refused the quote'
        });
        expect(cashuStore.payLnInvoiceFromEcash).not.toHaveBeenCalled();
        expect(connection.totalSpendSats).toBe(0);
    });

    it('ignores a payment error left on the store by another payment', async () => {
        const { response, connection } = await payWith(
            {
                isFailed: false,
                getPreimage: preimage,
                getPaymentRequest: invoice,
                getFee: 1
            },
            [],
            { paymentError: true, paymentErrorMsg: 'Payment failed' }
        );

        expect(response.error).toBeUndefined();
        expect(response.result.preimage).toBe(preimage);
        expect(connection.totalSpendSats).toBe(101);
    });

    it('rejects a plan that holds no decoded invoice', async () => {
        const { response, cashuStore } = await payWith(
            paidMelt,
            [],
            {},
            planFor({ payReq: undefined })
        );

        expect(response.error).toEqual({
            code: Nip47ErrorCode.INVALID_INVOICE,
            message:
                'stores.NostrWalletConnectStore.error.failedToDecodeInvoice'
        });
        expect(cashuStore.payLnInvoiceFromEcash).not.toHaveBeenCalled();
    });

    it('rejects an invoice the plan shows as already paid', async () => {
        const { response, cashuStore } = await payWith(
            paidMelt,
            [],
            {},
            planFor({
                payReq: new Invoice({
                    payment_request: invoice,
                    num_satoshis: '100',
                    settled: true
                } as any)
            })
        );

        expect(response.error).toEqual({
            code: Nip47ErrorCode.INVALID_INVOICE,
            message: 'stores.NostrWalletConnectStore.error.invoiceAlreadyPaid'
        });
        expect(cashuStore.payLnInvoiceFromEcash).not.toHaveBeenCalled();
    });

    it('rejects an invoice the plan shows as expired', async () => {
        const { response, cashuStore } = await payWith(
            paidMelt,
            [],
            {},
            planFor({
                payReq: {
                    isPaid: false,
                    isExpired: true,
                    getPaymentRequest: invoice
                }
            })
        );

        expect(response.error).toEqual({
            code: Nip47ErrorCode.INVALID_INVOICE,
            message: 'stores.NostrWalletConnectStore.error.invoiceExpired'
        });
        expect(cashuStore.payLnInvoiceFromEcash).not.toHaveBeenCalled();
    });

    it('never returns the invoice as the preimage', async () => {
        // Regression: this used to fall back to getPaymentRequest, handing
        // NIP-47 clients a bolt11 string as proof of payment.
        const { response } = await payWith({
            isFailed: false,
            getPreimage: '',
            getPaymentRequest: invoice,
            getFee: 1
        });

        expect(response.result.preimage).not.toBe(invoice);
        expect(response.result.preimage).toBe('');
    });

    it('falls back to the payments-list preimage, as the lightning leg does', async () => {
        const { response } = await payWith(
            {
                isFailed: false,
                getPreimage: '',
                getPaymentRequest: invoice,
                getFee: 1
            },
            [
                new CashuPayment({
                    payment_request: invoice,
                    payment_preimage: preimage,
                    fee: 1
                })
            ]
        );

        expect(response.result.preimage).toBe(preimage);
    });
});

describe('NostrWalletConnectStore cashu pay_invoice in-flight melt', () => {
    const invoice = 'lnbc1cashuinflight';
    const preimage = 'b'.repeat(64);

    const inFlightPayment = () =>
        new CashuPayment({
            bolt11: invoice,
            amount: 100,
            fee: 0,
            status: 'IN_FLIGHT',
            payment_preimage: '',
            meltResponse: {
                quote: { quote: 'quote-1', amount: 100, fee_reserve: 3 }
            }
        });

    // CashuStore records the melt the mint took but has not settled and
    // reports it as a paymentError, with the payment in inFlightPayment
    // meltQuote goes on the plan getPayReq returns, the rest on the store
    const payInFlight = async (overrides: Record<string, unknown> = {}) => {
        const { meltQuote, ...storeOverrides } = overrides;
        const recorded = inFlightPayment();
        const plan = {
            paymentRequest: invoice,
            payReq: new Invoice({
                payment_request: invoice,
                num_satoshis: '100'
            } as any),
            meltQuote,
            meltQuotes: [],
            multiMint: false,
            plannerSkips: [],
            mintBalance: 0,
            amount: 0
        };
        const cashuStore: any = {
            selectedMintUrl: 'https://mint.example',
            spendableBalanceSats: 100_000,
            paymentError: true,
            paymentErrorMsg: 'stores.CashuStore.paymentInFlight',
            inFlightPayment: recorded,
            getPayReq: jest.fn().mockResolvedValue(plan),
            payLnInvoiceFromEcash: jest.fn().mockResolvedValue(undefined),
            isProperlyConfigured: () => true,
            cdkInitialized: true,
            payments: [recorded],
            pendingMelts: [{ quote: 'quote-1' }],
            ...storeOverrides
        };
        const { store, paymentsStore } = createStore({ cashuStore });
        store.cashuEnabled = true;
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 1000
        });
        const response = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            () => true
        );
        return { store, connection, cashuStore, paymentsStore, response };
    };

    beforeEach(() => {
        jest.spyOn(
            NostrConnectUtils,
            'getPayInvoiceAmountSats'
        ).mockResolvedValue(100);
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: invoice,
            paymentHash: hex64('6'),
            descriptionHash: '',
            description: '',
            amount: 100,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPayment'
        ).mockImplementation(() => undefined);
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPaymentFailed'
        ).mockImplementation(() => undefined);
    });

    it('holds the amount plus fee reserve and does not record a failure', async () => {
        const { connection, response } = await payInFlight();

        expect(response.error).toBeUndefined();
        expect(response.result).toEqual({ preimage: '', fees_paid: 0 });
        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0]).toMatchObject({
            id: invoice,
            status: 'pending',
            payment_source: 'cashu',
            satAmount: 100,
            feeLimitSats: 3
        });
        expect(connection.activity[0].isBudgetDebited).toBeFalsy();
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.pendingSpendSats).toBe(103);
        expect(
            connection.isUnresolvedPayInvoiceActivity(connection.activity[0])
        ).toBe(true);
    });

    it('keeps the hold while the melt is still in flight', async () => {
        const { store, connection } = await payInFlight();

        const changed = await (
            store as any
        ).reconcilePendingPayInvoiceActivities(connection);

        expect(changed).toBe(false);
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);
    });

    it('debits the amount and the fee once reconcile marks the melt paid', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0]).toMatchObject({
            status: 'success',
            isBudgetDebited: true,
            fees_paid: 2
        });
        expect(connection.totalSpendSats).toBe(102);
        expect(connection.pendingSpendSats).toBe(0);
        expect(
            connection.isUnresolvedPayInvoiceActivity(connection.activity[0])
        ).toBe(false);
    });

    // The connections list reloads the connections on every focus. The
    // reload keeps the in-memory objects, so a reload while the node
    // payments are fetched for a lightning row does not drop the cashu debit.
    it('debits the stored connection when a reload lands while the node payments are fetched', async () => {
        const { store, connection, cashuStore, paymentsStore } =
            await payInFlight();
        connection.activity.push({
            id: 'lnbc1lightning-timed-out',
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'failed',
            satAmount: 10,
            error: 'views.SendingLightning.paymentTimedOut',
            createdAt: new Date(Date.now() - 60_000)
        } as any);
        await store.saveConnections();
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];
        const fetched = holdNextCall<Payment[]>(paymentsStore.getPayments);

        const reconcile = (store as any).reconcilePendingPayInvoiceActivities(
            connection
        );
        await fetched.entered;
        await store.loadConnections();
        const [reloaded] = store.connections;
        expect(reloaded).toBe(connection);
        fetched.release([]);
        await reconcile;

        expect(store.connections[0]).toBe(reloaded);
        expect(reloaded.activity[0]).toMatchObject({
            status: 'success',
            isBudgetDebited: true
        });
        expect(reloaded.totalSpendSats).toBe(102);
    });

    // reconcilePendingMelts settles from the quote, which carries no fee
    it('debits the fee reserve when the settled melt fee is unknown', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                status: 'SUCCEEDED',
                fee: 0,
                fee_unknown: true,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.totalSpendSats).toBe(103);
        expect(connection.pendingSpendSats).toBe(0);
    });

    it('releases the hold without a debit once reconcile drops the melt', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].isBudgetDebited).toBeFalsy();
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.pendingSpendSats).toBe(0);
    });

    // The budget counts sats with ceil, as the lightning reconcile does
    it('rounds a fractional hold amount up when the melt is paid', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        connection.activity[0].satAmount = 100.4;
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(103);
    });

    it('rounds a fractional payment amount up when the hold has no amount', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        connection.activity[0].satAmount = 0;
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                amount: 100.4,
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].isBudgetDebited).toBe(true);
        expect(connection.totalSpendSats).toBe(103);
    });

    describe('a hold with no melt quote', () => {
        const withoutQuote = async () => {
            const context = await payInFlight();
            context.connection.activity[0].payment = new CashuPayment({
                bolt11: invoice,
                amount: 100,
                status: 'IN_FLIGHT'
            });
            context.cashuStore.payments = [];
            return context;
        };

        it('is kept while a melt for its invoice is tracked', async () => {
            const { store, connection, cashuStore } = await withoutQuote();
            cashuStore.pendingMelts = [{ quote: 'quote-1', request: invoice }];

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('pending');
            expect(connection.pendingSpendSats).toBe(103);
        });

        it('is released once no melt for its invoice is tracked', async () => {
            const { store, connection, cashuStore } = await withoutQuote();
            cashuStore.pendingMelts = [
                { quote: 'quote-2', request: 'lnbc1another' },
                { quote: 'quote-3' }
            ];

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('failed');
            expect(connection.activity[0].isBudgetDebited).toBeFalsy();
            expect(connection.pendingSpendSats).toBe(0);
        });

        // The activity id is the lowercased decode; CashuStore keeps the
        // invoice as the client sent it
        it('is kept while a melt for its invoice in uppercase is tracked', async () => {
            const { store, connection, cashuStore } = await withoutQuote();
            cashuStore.pendingMelts = [
                { quote: 'quote-1', request: invoice.toUpperCase() }
            ];

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('pending');
            expect(connection.pendingSpendSats).toBe(103);
        });

        // No payment_hash, as for a payment reconcilePendingMelts recorded
        // again after a restart
        it('is debited once a melt recorded with its invoice in uppercase settles', async () => {
            const { store, connection, cashuStore } = await withoutQuote();
            cashuStore.pendingMelts = [];
            cashuStore.payments = [
                new CashuPayment({
                    bolt11: invoice.toUpperCase(),
                    amount: 100,
                    fee: 1,
                    status: 'SUCCEEDED',
                    payment_preimage: 'b'.repeat(64),
                    meltResponse: {
                        quote: { quote: 'quote-1', amount: 100, fee_reserve: 3 }
                    }
                })
            ];

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('success');
            expect(connection.activity[0].isBudgetDebited).toBe(true);
            expect(connection.totalSpendSats).toBe(101);
            expect(connection.pendingSpendSats).toBe(0);
        });
    });

    describe('another attempt at the invoice', () => {
        const otherAttempt = (fields: Record<string, unknown> = {}) =>
            new CashuPayment({
                ...inFlightPayment(),
                status: 'FAILED',
                meltResponse: {
                    quote: { quote: 'quote-0', amount: 100, fee_reserve: 3 }
                },
                ...fields
            });

        it('listed first does not settle the hold of the retry', async () => {
            const { store, connection, cashuStore } = await payInFlight();
            cashuStore.payments = [otherAttempt(), inFlightPayment()];

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('pending');
            expect(connection.pendingSpendSats).toBe(103);
        });

        it('is not matched by invoice while the melt of the hold is tracked', async () => {
            const { store, connection, cashuStore } = await payInFlight();
            cashuStore.payments = [otherAttempt()];

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('pending');
            expect(connection.pendingSpendSats).toBe(103);
        });

        it('is not matched by payment hash while the melt of the hold is tracked', async () => {
            const { store, connection, cashuStore } = await payInFlight();
            cashuStore.payments = [
                otherAttempt({ bolt11: undefined, payment_hash: hex64('6') })
            ];

            await (store as any).reconcilePendingPayInvoiceActivities(
                connection
            );

            expect(connection.activity[0].status).toBe('pending');
            expect(connection.pendingSpendSats).toBe(103);
        });
    });

    // A melt tracked without its invoice is recorded with no bolt11 when
    // reconcilePendingMelts settles it
    it('debits a settled melt recorded without its invoice, matched by quote', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                bolt11: undefined,
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.totalSpendSats).toBe(102);
    });

    it('debits a settled melt recorded without its invoice, matched by payment hash', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        connection.activity[0].payment = undefined;
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                bolt11: undefined,
                payment_hash: hex64('6'),
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('success');
        expect(connection.totalSpendSats).toBe(102);
    });

    it('releases a hold whose melt is gone while a newer melt of its invoice is tracked', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [];
        cashuStore.pendingMelts = [{ quote: 'quote-2', request: invoice }];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.pendingSpendSats).toBe(0);
    });

    it('keeps the hold while CashuStore has not loaded its payments', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = undefined;
        cashuStore.cdkInitialized = false;

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);
    });

    it('keeps the hold while the melt is still tracked', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);
    });

    // Releasing it would let a melt that settled while the wallet was not
    // loaded escape the budget once CashuStore marks it paid
    it('keeps an aged hold until CashuStore loads, then debits the settled melt', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = undefined;
        cashuStore.cdkInitialized = false;
        connection.activity[0].createdAt = new Date(
            Date.now() -
                NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS -
                1000
        );

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);

        cashuStore.cdkInitialized = true;
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0]).toMatchObject({
            status: 'success',
            isBudgetDebited: true
        });
        expect(connection.totalSpendSats).toBe(102);
        expect(connection.pendingSpendSats).toBe(0);
    });

    it('keeps an aged hold while the melt is still tracked', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [];
        connection.activity[0].createdAt = new Date(
            Date.now() -
                NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS -
                1000
        );

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);
    });

    it('answers a retry as in flight without melting again', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        // What the second melt would report if it were attempted
        cashuStore.payLnInvoiceFromEcash.mockImplementation(async () => {
            cashuStore.inFlightPayment = undefined;
            cashuStore.paymentErrorMsg = 'quote is pending';
            return undefined;
        });

        const retry = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(retry.error).toBeUndefined();
        expect(retry.result).toEqual({ preimage: '', fees_paid: 0 });
        expect(cashuStore.getPayReq).toHaveBeenCalledTimes(1);
        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(1);
        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);
    });

    it('pays a retry again once CashuStore has dropped the melt', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [];
        cashuStore.pendingMelts = [];
        cashuStore.payLnInvoiceFromEcash.mockImplementation(async () => {
            cashuStore.inFlightPayment = undefined;
            cashuStore.paymentErrorMsg = 'melt failed';
            return undefined;
        });

        const retry = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            () => true
        );

        expect(cashuStore.payLnInvoiceFromEcash).toHaveBeenCalledTimes(2);
        expect(retry.error?.code).toBe('FAILED_TO_PAY_INVOICE');
        expect(connection.activity[0].status).toBe('failed');
        expect(connection.pendingSpendSats).toBe(0);
    });

    // inFlightPayment is shared with the send screens
    it('treats an in-flight payment for another invoice as a failure', async () => {
        const other = new CashuPayment({
            bolt11: 'lnbc1someotherinvoice',
            amount: 500,
            fee: 0,
            status: 'IN_FLIGHT',
            payment_preimage: '',
            meltResponse: {
                quote: { quote: 'quote-other', amount: 500, fee_reserve: 9 }
            }
        });
        const { connection, response } = await payInFlight({
            paymentErrorMsg: 'melt failed',
            inFlightPayment: other,
            meltQuote: { quote: 'quote-1' },
            payments: [other],
            pendingMelts: [{ quote: 'quote-other' }]
        });

        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe('FAILED_TO_PAY_INVOICE');
        expect(connection.activity).toHaveLength(1);
        expect(connection.activity[0]).toMatchObject({
            id: invoice,
            status: 'failed',
            payment_source: 'cashu'
        });
        expect(connection.pendingSpendSats).toBe(0);
    });

    // A send screen can reset the shared payment state while
    // payLnInvoiceFromEcash syncs balances before it returns
    it('holds from the recorded payment when inFlightPayment was cleared', async () => {
        const { connection, response } = await payInFlight({
            paymentError: false,
            paymentErrorMsg: '',
            inFlightPayment: undefined,
            meltQuote: { quote: 'quote-1' }
        });

        expect(response.error).toBeUndefined();
        expect(response.result).toEqual({ preimage: '', fees_paid: 0 });
        expect(connection.activity[0]).toMatchObject({
            id: invoice,
            status: 'pending',
            payment_source: 'cashu',
            feeLimitSats: 3
        });
        expect(connection.pendingSpendSats).toBe(103);
    });

    it('does not hold for an in-flight payment of another melt quote', async () => {
        const { connection, response } = await payInFlight({
            paymentErrorMsg: 'melt failed',
            inFlightPayment: undefined,
            meltQuote: { quote: 'quote-2' }
        });

        expect(response.error?.code).toBe('FAILED_TO_PAY_INVOICE');
        expect(connection.activity[0].status).toBe('failed');
        expect(connection.pendingSpendSats).toBe(0);
    });

    // Wallet startup sets payments before pendingMelts and initializes
    // CDK last
    it('keeps the hold while CDK is not initialized', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.cdkInitialized = false;
        cashuStore.payments = [];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);
    });

    // CashuStore.reset() on a wallet switch clears payments and leaves
    // cdkInitialized set
    it('keeps the hold while the payments are not loaded', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.cdkInitialized = true;
        cashuStore.payments = undefined;
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('pending');
        expect(connection.pendingSpendSats).toBe(103);
    });

    it('releases the hold without a debit when the payment is marked failed', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [
            new CashuPayment({ ...inFlightPayment(), status: 'FAILED' })
        ];
        cashuStore.pendingMelts = [];

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(connection.activity[0].status).toBe('failed');
        expect(connection.activity[0].isBudgetDebited).toBeFalsy();
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.pendingSpendSats).toBe(0);
    });

    it('does not fetch the node payments when only cashu holds are pending', async () => {
        const { store, connection } = await payInFlight();
        const fetchNodePayments = jest.spyOn(
            store as any,
            'getPaymentsForPendingPayInvoiceRefresh'
        );

        await (store as any).reconcilePendingPayInvoiceActivities(connection);

        expect(fetchNodePayments).not.toHaveBeenCalled();
    });

    it('settles the hold when the activity is refreshed for lookup_invoice', async () => {
        const { store, connection, cashuStore } = await payInFlight();
        cashuStore.payments = [
            new CashuPayment({
                ...inFlightPayment(),
                status: 'SUCCEEDED',
                fee: 2,
                payment_preimage: preimage
            })
        ];
        cashuStore.pendingMelts = [];

        const { changed, current } = await (
            store as any
        ).refreshActivityForLookup(connection, connection.activity[0]);

        expect(changed).toBe(true);
        expect(current).toBe(connection.activity[0]);
        expect(connection.activity[0].status).toBe('success');
        expect(connection.totalSpendSats).toBe(102);
    });
});

describe('NostrWalletConnectStore wallet deletion', () => {
    const OTHER_WALLET = {
        id: 'conn-other',
        name: 'Other Wallet App',
        pubkey: hex64('c'),
        nodePubkey: 'other-node-pubkey'
    };

    it('deleteCurrentWalletConnections stops serving and deletes only the current wallet connections', async () => {
        const otherWallet = connectionData(OTHER_WALLET);
        const {
            store,
            connections: [first, second]
        } = await startService([{}, {}]);
        storedItems.set(
            NWC_CONNECTIONS_KEY,
            JSON.stringify([...persistedConnections(), otherWallet])
        );
        storedItems.set(
            NWC_CLIENT_KEYS,
            JSON.stringify({
                ...storedClientKeys(),
                [otherWallet.pubkey]: hex64('9')
            })
        );
        const client = clientFor(first);

        await store.deleteCurrentWalletConnections();

        expect(store.isInitialized).toBe(false);
        expect(store.connections).toEqual([]);
        expect(isSubscribed(first)).toBe(false);
        expect(isSubscribed(second)).toBe(false);
        expect(persistedConnections().map((c) => c.id)).toEqual([
            OTHER_WALLET.id
        ]);
        expect(storedClientKeys()).toEqual({
            [otherWallet.pubkey]: hex64('9')
        });
        expect(storedItems.has(NWC_SERVICE_KEYS)).toBe(true);
        expect(await client.getInfo()).toEqual(UNAUTHORIZED);
    });

    it('deleteCurrentWalletConnections deletes stored connections the service has not loaded', async () => {
        const current = connectionData();
        const otherWallet = connectionData(OTHER_WALLET);
        storedItems.set(
            NWC_CONNECTIONS_KEY,
            JSON.stringify([current, otherWallet])
        );
        storedItems.set(
            NWC_CLIENT_KEYS,
            JSON.stringify({
                [current.pubkey]: hex64('3'),
                [otherWallet.pubkey]: hex64('9')
            })
        );
        // Wallet deleted before initializeService loaded its connections
        const { store } = createStore();
        expect(store.connections).toEqual([]);

        await store.deleteCurrentWalletConnections();

        expect(persistedConnections().map((c) => c.id)).toEqual([
            OTHER_WALLET.id
        ]);
        expect(storedClientKeys()).toEqual({
            [otherWallet.pubkey]: hex64('9')
        });
    });

    it('deleteCurrentWalletConnections leaves a re-added node with no connections', async () => {
        const { store } = await startService();

        await store.deleteCurrentWalletConnections();
        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.connections).toEqual([]);
        expect(store.isInitialized).toBe(false);
    });

    describe('deleteWalletConfigConnections', () => {
        const WALLET_A = {
            implementation: 'lnd',
            host: 'a.example.com',
            port: '8080'
        };
        const WALLET_B = { ...WALLET_A, host: 'b.example.com' };
        const B_CONNECTION = {
            id: 'conn-b',
            name: 'Wallet B App',
            pubkey: hex64('b'),
            nodePubkey: 'node-b-pubkey'
        };
        const B_KEY = hex64('8');

        // Pairs a client to wallet B while it is the current wallet, the
        // way the app stores it, then switches to wallet A
        const pairWithWalletBThenSwitchToA = async () => {
            storedItems.set(
                NWC_CONNECTIONS_KEY,
                JSON.stringify([
                    connectionData({ id: 'conn-a', pubkey: hex64('a') }),
                    connectionData(B_CONNECTION)
                ])
            );
            storedItems.set(
                NWC_CLIENT_KEYS,
                JSON.stringify({
                    [hex64('a')]: hex64('3'),
                    [B_CONNECTION.pubkey]: B_KEY
                })
            );
            const walletB = createStore({
                settingsStore: { ...WALLET_B, settings: {} },
                nodeInfoStore: {
                    nodeInfo: { nodeId: B_CONNECTION.nodePubkey },
                    getNodeInfo: jest.fn()
                }
            });
            await walletB.store.loadConnections();
            await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

            return createStore({
                settingsStore: { ...WALLET_A, settings: {} }
            });
        };

        it('loadConnections stamps the current wallet config on its connections only', async () => {
            await pairWithWalletBThenSwitchToA();

            const [a, b] = persistedConnections();
            expect(b.walletConfigId).toBe(
                NostrConnectUtils.getWalletConfigId(WALLET_B)
            );
            expect(a.walletConfigId).toBeUndefined();
        });

        it("deletes an inactive wallet's connections and client keys so a re-added node has none", async () => {
            const { store } = await pairWithWalletBThenSwitchToA();
            await store.loadConnections();

            await store.deleteWalletConfigConnections(WALLET_B, [WALLET_A]);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-a']);
            expect(storedClientKeys()).toEqual({ [hex64('a')]: hex64('3') });
            expect(store.connections.map((c) => c.id)).toEqual(['conn-a']);

            // The same node added back as a new config
            const readded = createStore({
                settingsStore: { ...WALLET_B, settings: {} },
                nodeInfoStore: {
                    nodeInfo: { nodeId: B_CONNECTION.nodePubkey },
                    getNodeInfo: jest.fn()
                }
            });
            await readded.store.loadConnections();
            expect(readded.store.connections).toEqual([]);
        });

        it('createConnection stamps the current wallet config', async () => {
            const { store } = await startService([{}], {
                settingsStore: { ...WALLET_A, settings: {} }
            });

            await store.createConnection({
                name: 'New App',
                relayUrl: OLD_RELAY
            });

            const created = persistedConnections().find(
                (c) => c.name === 'New App'
            );
            expect(created.walletConfigId).toBe(
                NostrConnectUtils.getWalletConfigId(WALLET_A)
            );
        });

        it('createConnection stores the expiry option it was given', async () => {
            const { store } = await startService([{}], {
                settingsStore: { ...WALLET_A, settings: {} }
            });

            await store.createConnection({
                name: 'Monthly App',
                relayUrl: OLD_RELAY,
                expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                expiryPreset: 'month'
            });

            const created = persistedConnections().find(
                (c) => c.name === 'Monthly App'
            );
            expect(created.expiryPreset).toBe('month');
        });

        it('regenerating restarts the stored expiry option from now and keeps it', async () => {
            const { store } = await startService([{}], {
                settingsStore: { ...WALLET_A, settings: {} }
            });
            const DAY = 24 * 60 * 60 * 1000;
            const createdAt = new Date(Date.now() - 30 * DAY);

            // 1 week picked 30 days after creation: 37 days after createdAt
            await store.createConnection({
                id: 'regen-1',
                name: 'Weekly App',
                relayUrl: OLD_RELAY,
                createdAt,
                expiresAt: new Date(createdAt.getTime() + 37 * DAY),
                expiryPreset: 'week'
            });

            const regenerated = persistedConnections().find(
                (c) => c.id === 'regen-1'
            );
            expect(regenerated.expiryPreset).toBe('week');
            const msLeft =
                new Date(regenerated.expiresAt).getTime() - Date.now();
            expect(Math.abs(msLeft - 7 * DAY)).toBeLessThan(60 * 1000);
        });

        it('regenerating an older connection stores the expiry option it was found to have', async () => {
            const { store } = await startService([{}], {
                settingsStore: { ...WALLET_A, settings: {} }
            });
            const createdAt = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

            // saved before expiryPreset was stored, with a 30 day span
            await store.createConnection({
                id: 'regen-2',
                name: 'Older App',
                relayUrl: OLD_RELAY,
                createdAt,
                expiresAt: new Date(
                    createdAt.getTime() + 30 * 24 * 60 * 60 * 1000
                )
            });

            const regenerated = persistedConnections().find(
                (c) => c.id === 'regen-2'
            );
            expect(regenerated.expiryPreset).toBe('month');
        });

        it("does not let a save already in flight write back a deleted wallet's connections", async () => {
            const { store } = await pairWithWalletBThenSwitchToA();
            await store.loadConnections();
            // Wallet A's save has read the stored records, wallet B's
            // included, and is about to write them
            const write = holdNextWrite(NWC_CONNECTIONS_KEY);
            const save = store.saveConnections();
            await settle(write.entered);

            const deletion = store.deleteWalletConfigConnections(WALLET_B, [
                WALLET_A
            ]);
            // Give the deletion time to run before the save's write lands
            await jest.advanceTimersByTimeAsync(1000);
            write.release();
            await settle(save);
            await settle(deletion);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-a']);
            expect(storedClientKeys()).toEqual({ [hex64('a')]: hex64('3') });
        });

        it("deletes an inactive wallet's connections after its host or port is edited", async () => {
            const { store } = await pairWithWalletBThenSwitchToA();
            const editedB = { ...WALLET_B, port: '9090' };

            await store.rekeyWalletConfigConnections(WALLET_B, editedB, [
                WALLET_A
            ]);
            await store.deleteWalletConfigConnections(editedB, [WALLET_A]);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-a']);
            expect(storedClientKeys()[B_CONNECTION.pubkey]).toBeUndefined();

            // The original node added back as a new config
            const readded = createStore({
                settingsStore: { ...WALLET_B, settings: {} },
                nodeInfoStore: {
                    nodeInfo: { nodeId: B_CONNECTION.nodePubkey },
                    getNodeInfo: jest.fn()
                }
            });
            await readded.store.loadConnections();
            expect(readded.store.connections).toEqual([]);
        });

        it('does not move the connections of a config edited while a duplicate remains', async () => {
            const { store } = await pairWithWalletBThenSwitchToA();

            await store.rekeyWalletConfigConnections(
                WALLET_B,
                { ...WALLET_B, port: '9090' },
                [WALLET_A, WALLET_B]
            );

            expect(
                persistedConnections().find((c) => c.id === 'conn-b')
                    .walletConfigId
            ).toBe(NostrConnectUtils.getWalletConfigId(WALLET_B));
        });

        it('moves the loaded connections of the current wallet to its new id', async () => {
            await pairWithWalletBThenSwitchToA();
            const walletA = createStore({
                settingsStore: { ...WALLET_A, settings: {} }
            });
            await walletA.store.loadConnections();
            await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
            const editedA = { ...WALLET_A, port: '9090' };

            await walletA.store.rekeyWalletConfigConnections(
                WALLET_A,
                editedA,
                [WALLET_B]
            );
            // A later save writes the in-memory records
            await walletA.store.saveConnections();

            const newId = NostrConnectUtils.getWalletConfigId(editedA);
            expect(walletA.store.connections[0].walletConfigId).toBe(newId);
            expect(
                persistedConnections().find((c) => c.id === 'conn-a')
                    .walletConfigId
            ).toBe(newId);
        });

        it('keeps the connections while a duplicate of the config remains', async () => {
            const { store } = await pairWithWalletBThenSwitchToA();

            await store.deleteWalletConfigConnections(WALLET_B, [
                WALLET_A,
                { ...WALLET_B, nickname: 'Copy' } as any
            ]);

            expect(persistedConnections().map((c) => c.id)).toEqual([
                'conn-a',
                'conn-b'
            ]);
            expect(storedClientKeys()[B_CONNECTION.pubkey]).toBe(B_KEY);
        });

        it("deletes an inactive LNbits wallet's connections while another wallet on the same server and login remains", async () => {
            const lnbitsWallet = (password: string) => ({
                implementation: 'lndhub',
                lndhubUrl: 'https://lnbits.example.com/lndhub/ext/',
                username: 'admin',
                password
            });
            const WALLET_X = lnbitsWallet('a'.repeat(32));
            const WALLET_Y = lnbitsWallet('b'.repeat(32));
            // Pair a client while wallet X is current
            const walletX = createStore({
                settingsStore: {
                    ...WALLET_X,
                    settings: { nodes: [WALLET_X, WALLET_Y] }
                },
                nodeInfoStore: { nodeInfo: {}, getNodeInfo: jest.fn() }
            });
            storedItems.set(
                NWC_CONNECTIONS_KEY,
                JSON.stringify([
                    connectionData({ id: 'conn-a', pubkey: hex64('a') }),
                    connectionData({
                        ...B_CONNECTION,
                        implementation: 'lndhub',
                        nodePubkey: (
                            walletX.store as any
                        ).getCurrentWalletPubkey()
                    })
                ])
            );
            storedItems.set(
                NWC_CLIENT_KEYS,
                JSON.stringify({
                    [hex64('a')]: hex64('3'),
                    [B_CONNECTION.pubkey]: B_KEY
                })
            );
            await walletX.store.loadConnections();
            await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
            const { store } = createStore({
                settingsStore: { ...WALLET_A, settings: {} }
            });

            await store.deleteWalletConfigConnections(WALLET_X, [
                WALLET_A,
                WALLET_Y
            ]);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-a']);
            expect(storedClientKeys()).toEqual({ [hex64('a')]: hex64('3') });
        });

        it("keeps the current wallet's connections when a deleted config for the same node last loaded them", async () => {
            // Wallets A and B reach the same node through different hosts,
            // and B was the last to load the connection
            storedItems.set(
                NWC_CONNECTIONS_KEY,
                JSON.stringify([
                    connectionData({
                        ...B_CONNECTION,
                        nodePubkey: NODE_PUBKEY,
                        walletConfigId:
                            NostrConnectUtils.getWalletConfigId(WALLET_B)
                    })
                ])
            );
            storedItems.set(
                NWC_CLIENT_KEYS,
                JSON.stringify({ [B_CONNECTION.pubkey]: B_KEY })
            );
            const { store } = createStore({
                settingsStore: { ...WALLET_A, settings: {} }
            });
            // A's restamp is scheduled but not yet saved
            await store.loadConnections();

            await store.deleteWalletConfigConnections(WALLET_B, [WALLET_A]);
            await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-b']);
            expect(storedClientKeys()[B_CONNECTION.pubkey]).toBe(B_KEY);
            expect(store.connections.map((c) => c.id)).toEqual(['conn-b']);
        });

        // A wallet switch does not clear the loaded connections, so the
        // next load finds their objects in memory and keeps them
        it.each([
            ['no wallet config id', { implementation: 'lnd' }],
            ['the id of another config for the same node', WALLET_B]
        ])(
            'stamps a connection kept in memory whose stored record has %s, and saves it',
            async (_case, loadedWith) => {
                storedItems.set(
                    NWC_CONNECTIONS_KEY,
                    JSON.stringify([
                        connectionData({
                            ...B_CONNECTION,
                            nodePubkey: NODE_PUBKEY,
                            walletConfigId:
                                NostrConnectUtils.getWalletConfigId(loadedWith)
                        })
                    ])
                );
                const settingsStore: any = { ...loadedWith, settings: {} };
                const { store } = createStore({ settingsStore });
                await store.loadConnections();
                await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
                const [kept] = store.connections;
                const idA = NostrConnectUtils.getWalletConfigId(WALLET_A);
                expect(kept.walletConfigId).not.toBe(idA);

                // Wallet A, which reaches the same node, becomes current
                Object.assign(settingsStore, WALLET_A);
                await store.loadConnections();

                expect(store.connections[0] === kept).toBe(true);
                expect(kept.walletConfigId).toBe(idA);
                await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
                expect(persistedConnections()[0].walletConfigId).toBe(idA);
            }
        );

        it('leaves connections that were never loaded with a wallet config id', async () => {
            storedItems.set(
                NWC_CONNECTIONS_KEY,
                JSON.stringify([connectionData(B_CONNECTION)])
            );
            const { store } = createStore({
                settingsStore: { ...WALLET_A, settings: {} }
            });

            await store.deleteWalletConfigConnections(WALLET_B, [WALLET_A]);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-b']);
        });
    });

    it('deleteAllConnectionData removes every stored connection and key', async () => {
        const { store, connections } = await startService();
        storedItems.set(
            NWC_CONNECTIONS_KEY,
            JSON.stringify([
                ...persistedConnections(),
                connectionData(OTHER_WALLET)
            ])
        );

        await store.deleteAllConnectionData();

        expect(store.connections).toEqual([]);
        expect(isSubscribed(connections[0])).toBe(false);
        expect(storedItems.has(NWC_CONNECTIONS_KEY)).toBe(false);
        expect(storedItems.has(NWC_CLIENT_KEYS)).toBe(false);
        expect(storedItems.has(NWC_SERVICE_KEYS)).toBe(false);
    });
});

describe('NostrWalletConnectStore iOS End Session', () => {
    // What NWCAudioKeepAlive.m emits when NWCStopIntent (End Session in the
    // Live Activity) posts its Darwin notification
    const WIDGET_STOP = { reason: 'widget_stop', uptimeSeconds: 42 };
    const SERVICE_NOT_READY = {
        result: undefined,
        error: {
            code: 'INTERNAL_ERROR',
            message: 'stores.NostrWalletConnectStore.error.serviceNotReady'
        }
    };
    // get_balance reports what is left of the 5000 sat budget
    const BUDGET_LEFT_MSATS = (5000 - 42) * 1000;
    const originalOS = Platform.OS;
    let suspended: (payload: {
        reason: string;
        uptimeSeconds: number;
    }) => Promise<void>;

    beforeEach(() => {
        Platform.OS = 'ios';
        const audio = IOSAudioKeepAliveUtils as jest.Mocked<
            typeof IOSAudioKeepAliveUtils
        >;
        jest.spyOn(audio, 'isAvailable').mockReturnValue(true);
        audio.start.mockResolvedValue({ isActive: true } as any);
        audio.stop.mockResolvedValue({
            uptimeSeconds: 42,
            disconnectCount: 0
        } as any);
        audio.onInterrupted.mockReturnValue(jest.fn());
        audio.onInterruptionEnded.mockReturnValue(jest.fn());
        audio.onRouteChanged.mockReturnValue(jest.fn());
        audio.onStatusUpdate.mockReturnValue(jest.fn());
        audio.onSuspended.mockImplementation((handler: any) => {
            suspended = handler;
            return jest.fn();
        });
    });

    afterEach(() => {
        Platform.OS = originalOS;
    });

    // A store serving one connection with the background keep-alive on, as
    // after ZEUS went to the background
    async function startInBackground() {
        const harness = await startService([
            {
                permissions: ['get_info', 'get_balance', 'pay_invoice'],
                maxAmountSats: 5000,
                totalSpendSats: 42,
                budgetRenewal: BudgetRenewalType.Never
            }
        ]);
        expect(await harness.store.startIOSAudioKeepAlive()).toBe(true);
        expect(harness.store.iosAudioKeepAliveActive).toBe(true);
        return harness;
    }

    it('stops answering requests when End Session is tapped', async () => {
        const {
            store,
            balanceStore,
            connections: [connection]
        } = await startInBackground();
        // Captured before the stop: a request the SDK received before the
        // unsubscribe can still reach this handler
        const client = clientFor(connection);

        await suspended(WIDGET_STOP);
        await flushMicrotasks();

        expect(isSubscribed(connection)).toBe(false);
        expect(liveSubscriptions(connection)).toBe(0);
        expect(store.isServiceReady()).toBe(false);
        expect(store.iosAudioKeepAliveActive).toBe(false);
        expect(IOSAudioKeepAliveUtils.stop).toHaveBeenCalledTimes(1);

        expect(await client.getBalance()).toEqual(SERVICE_NOT_READY);
        expect(balanceStore.getLightningBalance).not.toHaveBeenCalled();
    });

    it('keeps the connection, its permissions and its budget', async () => {
        const {
            store,
            connections: [connection]
        } = await startInBackground();
        const before = persistedConnections();

        await suspended(WIDGET_STOP);
        await flushMicrotasks();

        expect(store.connections).toHaveLength(1);
        expect(store.connections[0].id).toBe(connection.id);
        expect(store.connections[0].permissions).toEqual([
            'get_info',
            'get_balance',
            'pay_invoice'
        ]);
        expect(store.connections[0].maxAmountSats).toBe(5000);
        expect(store.connections[0].totalSpendSats).toBe(42);
        expect(persistedConnections()).toEqual(before);
        expect(storedItems.has(NWC_SERVICE_KEYS)).toBe(true);
    });

    it('does not pay a request that was queued when End Session was tapped', async () => {
        const {
            store,
            connections: [connection]
        } = await startInBackground();
        const client = clientFor(connection);
        jest.spyOn(
            store as any,
            'getSettledPayInvoiceResponse'
        ).mockResolvedValue(undefined);
        const pay = jest
            .spyOn(store as any, 'handleLightningPayInvoice')
            .mockResolvedValue({ result: { preimage: 'x' } });
        // An earlier payment still holds the queue
        const earlier = createHold();
        (store as any).paymentQueue = earlier.wait();

        const response = client.payInvoice({ invoice: 'lnbc1queued' } as any);
        await flushMicrotasks();
        await suspended(WIDGET_STOP);
        await flushMicrotasks();
        earlier.release();

        expect(await response).toEqual(SERVICE_NOT_READY);
        expect(pay).not.toHaveBeenCalled();
    });

    it('serves requests again the next time ZEUS is opened', async () => {
        const {
            store,
            connections: [connection]
        } = await startInBackground();
        await suspended(WIDGET_STOP);
        await flushMicrotasks();

        // Wallet calls initializeService when the app is active again
        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.isServiceReady()).toBe(true);
        expect(isSubscribed(connection)).toBe(true);
        expect(await clientFor(connection).getBalance()).toEqual({
            result: { balance: BUDGET_LEFT_MSATS },
            error: undefined
        });
    });

    it('keeps serving when the audio is suspended for another reason', async () => {
        const {
            store,
            connections: [connection]
        } = await startInBackground();

        await suspended({ reason: 'player_restart_failed', uptimeSeconds: 1 });
        await flushMicrotasks();

        expect(isSubscribed(connection)).toBe(true);
        expect(store.isServiceReady()).toBe(true);
        expect(store.iosAudioKeepAliveActive).toBe(true);
        expect(await clientFor(connection).getBalance()).toEqual({
            result: { balance: BUDGET_LEFT_MSATS },
            error: undefined
        });
    });
});

describe('NostrWalletConnectStore Android Stop Service', () => {
    const RELAY = 'wss://relay.example';
    // Payloads NostrConnectService sends for the notification action and
    // for stopService() (Persistent Mode switched off)
    const STOP_PRESSED = { fromNotification: true };
    const PERSISTENT_MODE_OFF = { fromNotification: false };
    const originalOS = Platform.OS;
    let unsubscribe: jest.Mock;

    beforeEach(() => {
        Platform.OS = 'android';
        unsubscribe = jest.fn();
        NativeModules.NostrConnectModule = {
            initialize: jest.fn().mockResolvedValue(0),
            updateTranslationCache: jest.fn(),
            stopNostrConnectService: jest.fn().mockResolvedValue(true),
            unbindNostrConnectService: jest.fn().mockResolvedValue(true)
        };
    });

    afterEach(() => {
        Platform.OS = originalOS;
        delete NativeModules.NostrConnectModule;
        DeviceEventEmitter.removeAllListeners('NostrConnectServiceStopped');
    });

    // A store serving one connection with Persistent Mode on
    async function buildRunningStore(initialize = true) {
        const store = new NostrWalletConnectStore(
            { connecting: false } as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any,
            {} as any
        );
        store.persistentNWCServiceEnabled = true;
        (store as any).isInitialized = true;
        (store as any).walletServiceKeys = {
            privateKey: SERVICE_PRIV,
            publicKey: SERVICE_PUB
        };
        (store as any).nwcWalletServices.set(RELAY, { connected: true });
        (store as any).publishedRelays.add(RELAY);
        (store as any).activeSubscriptions.set('conn-1', unsubscribe);
        if (initialize) {
            await (store as any).initializeAndroidPersistentService();
        }
        return store;
    }

    it('stops answering requests and unbinds when Stop Service is pressed', async () => {
        const store = await buildRunningStore();

        DeviceEventEmitter.emit('NostrConnectServiceStopped', STOP_PRESSED);
        await flushMicrotasks();

        expect(unsubscribe).toHaveBeenCalledTimes(1);
        expect((store as any).activeSubscriptions.size).toBe(0);
        expect(store.isServiceReady()).toBe(false);
        expect((store as any).isInitialized).toBe(false);
        expect(
            NativeModules.NostrConnectModule.unbindNostrConnectService
        ).toHaveBeenCalledTimes(1);
    });

    it('handles Stop Service pressed before initialize resolves', async () => {
        const store = await buildRunningStore(false);
        NativeModules.NostrConnectModule.initialize.mockImplementation(
            async () => {
                DeviceEventEmitter.emit(
                    'NostrConnectServiceStopped',
                    STOP_PRESSED
                );
                return 0;
            }
        );

        await (store as any).initializeAndroidPersistentService();
        await flushMicrotasks();

        expect(
            NativeModules.NostrConnectModule.unbindNostrConnectService
        ).toHaveBeenCalledTimes(1);
        expect((store as any).activeSubscriptions.size).toBe(0);
    });

    it('still unbinds when the reset fails', async () => {
        const store = await buildRunningStore();
        jest.spyOn(store, 'reset').mockRejectedValue(new Error('x'));

        DeviceEventEmitter.emit('NostrConnectServiceStopped', STOP_PRESSED);
        await flushMicrotasks();

        expect(
            NativeModules.NostrConnectModule.unbindNostrConnectService
        ).toHaveBeenCalledTimes(1);
    });

    it('still handles Stop Service after a node switch reset', async () => {
        const store = await buildRunningStore();
        await store.reset(true);

        DeviceEventEmitter.emit('NostrConnectServiceStopped', STOP_PRESSED);
        await flushMicrotasks();

        expect(
            NativeModules.NostrConnectModule.unbindNostrConnectService
        ).toHaveBeenCalledTimes(1);
    });

    it('only unbinds when Persistent Mode is switched off', async () => {
        const store = await buildRunningStore();
        NativeModules.NostrConnectModule.stopNostrConnectService.mockImplementation(
            async () => {
                DeviceEventEmitter.emit(
                    'NostrConnectServiceStopped',
                    PERSISTENT_MODE_OFF
                );
                return true;
            }
        );

        await store.setPersistentNWCServiceEnabled(false);
        await flushMicrotasks();

        expect(unsubscribe).not.toHaveBeenCalled();
        expect(store.isServiceReady()).toBe(true);
        expect(
            NativeModules.NostrConnectModule.unbindNostrConnectService
        ).toHaveBeenCalledTimes(1);
    });

    it('does not reset when Persistent Mode is back on by the time the stop arrives', async () => {
        const store = await buildRunningStore();
        expect(store.persistentNWCServiceEnabled).toBe(true);

        DeviceEventEmitter.emit(
            'NostrConnectServiceStopped',
            PERSISTENT_MODE_OFF
        );
        await flushMicrotasks();

        expect(unsubscribe).not.toHaveBeenCalled();
        expect(store.isServiceReady()).toBe(true);
        expect(
            NativeModules.NostrConnectModule.unbindNostrConnectService
        ).toHaveBeenCalledTimes(1);
    });

    it('stays stopped, and starts on the next open, when Stop Service is pressed during initializeService', async () => {
        (AsyncStorage.getItem as jest.Mock).mockImplementation(
            async (key: string) =>
                key === NWC_PERSISTENT_SERVICE_ENABLED ? 'true' : null
        );
        seedStoredService([{ permissions: ['get_info'] }]);
        const { store } = createStore();
        const loadMaxBudget = store.loadMaxBudget.bind(store);
        // The notification is up once startService() has run
        const budgetSpy = jest
            .spyOn(store, 'loadMaxBudget')
            .mockImplementationOnce(async () => {
                DeviceEventEmitter.emit(
                    'NostrConnectServiceStopped',
                    STOP_PRESSED
                );
                await flushMicrotasks();
                await loadMaxBudget();
            });

        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(budgetSpy).toHaveBeenCalledTimes(1);
        expect(store.isInitialized).toBe(false);
        expect(store.isServiceReady()).toBe(false);
        expect(store.error).toBe(false);
        expect(isSubscribed(store.connections[0])).toBe(false);

        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.isInitialized).toBe(true);
        expect(isSubscribed(store.connections[0])).toBe(true);
    });

    it('shows no error when Stop Service is pressed while startService checks the node', async () => {
        (AsyncStorage.getItem as jest.Mock).mockImplementation(
            async (key: string) =>
                key === NWC_PERSISTENT_SERVICE_ENABLED ? 'true' : null
        );
        seedStoredService([{ permissions: ['get_info'] }]);
        const { store, balanceStore } = createStore();
        balanceStore.getLightningBalance.mockImplementationOnce(async () => {
            DeviceEventEmitter.emit('NostrConnectServiceStopped', STOP_PRESSED);
            await flushMicrotasks();
            return { lightningBalance: WALLET_BALANCE_SATS };
        });

        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.isInitialized).toBe(false);
        expect(store.error).toBe(false);
        expect(store.errorMessage).toBe('');
        expect(isSubscribed(store.connections[0])).toBe(false);
    });
});

describe('NostrWalletConnectStore wallet switch during initializeService', () => {
    // Stores one wallet's service keys, connection and client key, the way
    // initializeService reads them after a wallet switch
    function seedWallet(id: string, pubkey: string, relayUrl: string) {
        storedItems.set(
            NWC_SERVICE_KEYS,
            JSON.stringify({ privateKey: SERVICE_PRIV, publicKey: SERVICE_PUB })
        );
        storedItems.set(
            NWC_CONNECTIONS_KEY,
            JSON.stringify([
                connectionData({
                    id,
                    name: id,
                    pubkey,
                    relayUrl,
                    permissions: ['get_info', 'get_balance']
                })
            ])
        );
        storedItems.set(
            NWC_CLIENT_KEYS,
            JSON.stringify({ [pubkey]: hex64('3') })
        );
    }

    it('does not let the old run set error after its publish retries run out', async () => {
        silence('error');
        // alice's relay is unreachable, so each publish attempt fails.
        // Kept here because reset closes it, and relayFor then returns a
        // new fake
        const aliceRelay = relayFor(OLD_RELAY);
        aliceRelay.failPublish = true;
        seedWallet('alice1', hex64('a'), OLD_RELAY);
        const { store } = createStore();

        const aliceRun = store.initializeService();
        // Into the second retry backoff (attempts at 0 ms, 1 s and 3 s)
        await jest.advanceTimersByTimeAsync(1500);
        expect(aliceRelay.publishWalletServiceInfoEvent).toHaveBeenCalledTimes(
            2
        );

        // Switch to bob, whose relay is reachable
        seedWallet('bob1', hex64('b'), NEW_RELAY);
        await store.reset(true);
        const bobRun = store.initializeService();

        // alice's third attempt fails at 3 s, before bob's delayed subscribe
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
        await Promise.all([aliceRun, bobRun]);

        expect(aliceRelay.publishWalletServiceInfoEvent).toHaveBeenCalledTimes(
            3
        );
        expect(aliceRelay.close).toHaveBeenCalledTimes(1);
        expect(store.error).toBe(false);
        expect(store.errorMessage).toBe('');
        expect(store.isInitialized).toBe(true);
        expect(store.isServiceReady()).toBe(true);
        expect(store.connections.map((c) => c.id)).toEqual(['bob1']);
        expect(isSubscribed(store.connections[0])).toBe(true);
    });

    it('does not let the old run set error when it fails after the switch', async () => {
        silence('error');
        seedWallet('alice1', hex64('a'), OLD_RELAY);
        const { store } = createStore();
        const loadMaxBudget = store.loadMaxBudget.bind(store);
        jest.spyOn(store, 'loadMaxBudget').mockImplementationOnce(async () => {
            // Switch to bob while alice's run loads the balance, and let
            // bob's run finish first
            seedWallet('bob1', hex64('b'), NEW_RELAY);
            await store.reset(true);
            await store.initializeService();
            // alice's budget check then throws
            jest.spyOn(
                store as any,
                'checkAndResetAllBudgets'
            ).mockRejectedValueOnce(new Error('budget check failed'));
            await loadMaxBudget();
        });

        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(store.error).toBe(false);
        expect(store.errorMessage).toBe('');
        expect(store.isInitialized).toBe(true);
        expect(store.isServiceReady()).toBe(true);
        expect(store.connections.map((c) => c.id)).toEqual(['bob1']);
        expect(isSubscribed(store.connections[0])).toBe(true);
    });
});

describe('NostrWalletConnectStore request event age and expiration', () => {
    const NOW = 1_800_000_000;

    // SDK-shaped service: subscribe opens a pool subscription whose
    // onevent decrypts the request and dispatches it to the handler
    function createSdkLikeService() {
        const service: any = {
            delivered: [] as ((event: any) => Promise<void>)[],
            pool: {
                subscribe: jest.fn(
                    (_relays: string[], _filter: any, params: any) => {
                        service.delivered.push(params.onevent);
                        return { close: jest.fn() };
                    }
                )
            },
            decrypt: jest.fn(async (_keypair: any, content: string) => content),
            publishWalletServiceInfoEvent: jest.fn(),
            close: jest.fn(),
            subscribe: jest.fn(
                async (
                    _keypair: any,
                    handler: NWCWalletServiceRequestHandler
                ) => {
                    service.pool.subscribe(
                        [OLD_RELAY],
                        { kinds: [23194] },
                        {
                            onevent: async (event: any) => {
                                const request = JSON.parse(
                                    await service.decrypt(
                                        _keypair,
                                        event.content
                                    )
                                );
                                if (request.method === 'pay_invoice') {
                                    await handler.payInvoice?.(request.params);
                                } else if (request.method === 'get_info') {
                                    await handler.getInfo?.();
                                }
                            }
                        }
                    );
                    return () => {};
                }
            )
        };
        return service;
    }

    async function subscribe() {
        const sdkService = createSdkLikeService();
        (NWCWalletService as unknown as jest.Mock).mockImplementation(
            () => sdkService
        );
        const { store } = createStore();
        addConnection(store, { permissions: ['pay_invoice', 'get_info'] });
        (store as any).walletServiceKeys = { privateKey: hex64('f') };
        await (store as any).initializeNWCWalletServices();
        const service = (store as any).nwcWalletServices.get(OLD_RELAY);
        const handler = {
            payInvoice: jest.fn().mockResolvedValue({}),
            getInfo: jest.fn().mockResolvedValue({})
        };
        await service.subscribe({ clientPubkey: hex64('a') }, handler);
        const deliver = (event: any) =>
            sdkService.delivered[0]({
                id: hex64('e'),
                pubkey: hex64('a'),
                tags: [],
                ...event
            });
        return { handler, deliver };
    }

    const payInvoice = JSON.stringify({
        method: 'pay_invoice',
        params: { invoice: 'lnbc1late' }
    });
    const getInfo = JSON.stringify({ method: 'get_info', params: {} });

    beforeEach(() => {
        jest.spyOn(Date, 'now').mockReturnValue(NOW * 1000);
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    it('pays a pay_invoice request signed a minute ago', async () => {
        const { handler, deliver } = await subscribe();

        await deliver({ created_at: NOW - 60, content: payInvoice });

        expect(handler.payInvoice).toHaveBeenCalledTimes(1);
    });

    it('ignores a pay_invoice request delivered two hours after it was signed', async () => {
        const { handler, deliver } = await subscribe();

        await deliver({ created_at: NOW - 2 * 60 * 60, content: payInvoice });

        expect(handler.payInvoice).not.toHaveBeenCalled();
    });

    it('ignores a pay_invoice request dated far in the future', async () => {
        const { handler, deliver } = await subscribe();

        await deliver({ created_at: NOW + 60 * 60, content: payInvoice });

        expect(handler.payInvoice).not.toHaveBeenCalled();
    });

    it('ignores a request whose expiration tag has passed', async () => {
        const { handler, deliver } = await subscribe();

        await deliver({
            created_at: NOW - 30,
            tags: [['expiration', String(NOW - 1)]],
            content: payInvoice
        });
        await deliver({
            created_at: NOW - 30,
            tags: [['expiration', String(NOW - 1)]],
            content: getInfo
        });

        expect(handler.payInvoice).not.toHaveBeenCalled();
        expect(handler.getInfo).not.toHaveBeenCalled();
    });

    it('pays a request whose expiration tag has not passed', async () => {
        const { handler, deliver } = await subscribe();

        await deliver({
            created_at: NOW - 30,
            tags: [['expiration', String(NOW + 30)]],
            content: payInvoice
        });

        expect(handler.payInvoice).toHaveBeenCalledTimes(1);
    });

    it('still answers an old request that does not pay', async () => {
        const { handler, deliver } = await subscribe();

        await deliver({ created_at: NOW - 2 * 60 * 60, content: getInfo });

        expect(handler.getInfo).toHaveBeenCalledTimes(1);
    });

    it('warns when the service has no pool to check events on', async () => {
        (NWCWalletService as unknown as jest.Mock).mockImplementation(() => ({
            publishWalletServiceInfoEvent: jest.fn(),
            close: jest.fn()
        }));
        const { store } = createStore();
        addConnection(store);

        await (store as any).initializeNWCWalletServices();

        expect((store as any).nwcWalletServices.has(OLD_RELAY)).toBe(true);
        expect(console.warn).toHaveBeenCalledWith(
            expect.stringContaining('no pool.subscribe')
        );
    });
});

// Runs the store's check inside the real @getalby/sdk NWCWalletService, so
// an SDK update that stops routing request events through pool.subscribe,
// or changes decrypt, fails here instead of turning the check off. Only the
// pool's network calls are stubbed.
describe('NostrWalletConnectStore request event checks with the real SDK', () => {
    const sdk = jest.requireActual('@getalby/sdk');
    const walletSecret = generateSecretKey();
    const clientSecret = generateSecretKey();
    const walletPubkey = getPublicKey(walletSecret);
    const clientPubkey = getPublicKey(clientSecret);

    async function subscribe() {
        const subscriptions: any[] = [];
        // the store wraps pool.subscribe, so keep the stub it wraps
        const poolSubscribe = jest.fn(
            (_relays: string[], _filter: any, params: any) => {
                subscriptions.push(params);
                return { close: jest.fn() };
            }
        );
        (NWCWalletService as unknown as jest.Mock).mockImplementation(
            (options: any) => {
                const service = new sdk.NWCWalletService(options);
                expect(typeof service.pool?.subscribe).toBe('function');
                service.pool.ensureRelay = jest.fn().mockResolvedValue({});
                service.pool.publish = jest.fn(() => [Promise.resolve('ok')]);
                service.pool.subscribe = poolSubscribe;
                return service;
            }
        );
        (NWCWalletServiceKeyPair as unknown as jest.Mock).mockImplementation(
            (secret: string, pubkey: string) =>
                new sdk.NWCWalletServiceKeyPair(secret, pubkey)
        );
        const { store } = createStore();
        addConnection(store, { pubkey: clientPubkey });
        (store as any).walletServiceKeys = {
            privateKey: bytesToHex(walletSecret),
            publicKey: walletPubkey
        };
        await (store as any).initializeNWCWalletServices();
        const service = (store as any).nwcWalletServices.get(OLD_RELAY);
        const handler = {
            recordEvent: jest.fn((eventId: string) =>
                (store as any).recordNwcRequestEvent(
                    store.connections[0],
                    eventId
                )
            ),
            payInvoice: jest.fn().mockResolvedValue({
                result: { preimage: hex64('b') },
                error: undefined
            }),
            getInfo: jest.fn().mockResolvedValue({
                result: { methods: ['get_info'] },
                error: undefined
            })
        };
        await service.subscribe(
            new sdk.NWCWalletServiceKeyPair(
                bytesToHex(walletSecret),
                clientPubkey
            ),
            handler
        );
        expect(service.pool.subscribe).not.toBe(poolSubscribe);
        expect(poolSubscribe).toHaveBeenCalledWith(
            [OLD_RELAY],
            expect.objectContaining({ kinds: [23194] }),
            expect.anything()
        );
        expect(subscriptions).toHaveLength(1);
        return { handler, onevent: subscriptions[0].onevent };
    }

    function requestEvent(
        method: string,
        params: Record<string, unknown>,
        ageSeconds: number,
        encryption: 'nip04' | 'nip44_v2' = 'nip04'
    ) {
        const plaintext = JSON.stringify({ method, params });
        const content =
            encryption === 'nip04'
                ? nip04.encrypt(clientSecret, walletPubkey, plaintext)
                : nip44.encrypt(
                      plaintext,
                      nip44.getConversationKey(clientSecret, walletPubkey)
                  );
        return finalizeEvent(
            {
                kind: 23194,
                created_at: Math.floor(Date.now() / 1000) - ageSeconds,
                tags: [
                    ['p', walletPubkey],
                    ['encryption', encryption]
                ],
                content
            },
            clientSecret
        );
    }

    beforeEach(() => {
        jest.useRealTimers();
        jest.spyOn(console, 'warn').mockImplementation(() => {});
    });

    it('pays a pay_invoice request signed a minute ago', async () => {
        const { handler, onevent } = await subscribe();

        await onevent(
            requestEvent('pay_invoice', { invoice: 'lnbc1recent' }, 60)
        );

        expect(handler.payInvoice).toHaveBeenCalledWith({
            invoice: 'lnbc1recent'
        });
    });

    it.each(['nip04', 'nip44_v2'] as const)(
        'ignores a %s pay_invoice request signed two hours ago',
        async (encryption) => {
            const { handler, onevent } = await subscribe();

            await onevent(
                requestEvent(
                    'pay_invoice',
                    { invoice: 'lnbc1late' },
                    2 * 60 * 60,
                    encryption
                )
            );

            expect(handler.payInvoice).not.toHaveBeenCalled();
        }
    );

    it.each(['nip04', 'nip44_v2'] as const)(
        'answers a %s get_info request signed two hours ago',
        async (encryption) => {
            const { handler, onevent } = await subscribe();

            await onevent(
                requestEvent('get_info', {}, 2 * 60 * 60, encryption)
            );

            expect(handler.getInfo).toHaveBeenCalledTimes(1);
        }
    );

    describe('request mark', () => {
        const nowSeconds = () => Math.floor(Date.now() / 1000);
        const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
        const seedMark = (mark: number) => seedMarks({ 'conn-1': mark });
        const eventWrites = () =>
            (Storage.setItem as jest.Mock).mock.calls.filter(
                ([key]) => key === NWC_PROCESSED_EVENTS_KEY
            );
        // Fails reads of the saved value until the returned call
        const failReads = () => {
            const read = (
                Storage.getItem as jest.Mock
            ).getMockImplementation()!;
            let failing = true;
            (Storage.getItem as jest.Mock).mockImplementation(
                async (key: string) => {
                    if (failing && key === NWC_PROCESSED_EVENTS_KEY) {
                        throw new Error('keychain read failed');
                    }
                    return read(key);
                }
            );
            jest.spyOn(console, 'error').mockImplementation(() => undefined);
            return () => {
                failing = false;
            };
        };

        it('ignores a request older than the window behind the newest one accepted', async () => {
            const { handler, onevent } = await subscribe();

            await onevent(requestEvent('get_info', {}, 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(1);

            // an old event delivered again, e.g. once its id is forgotten
            await onevent(requestEvent('get_info', {}, 30 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(1);

            // within the window it still runs
            await onevent(requestEvent('get_info', {}, 5 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(2);
        });

        it('takes any age while there is no mark, then holds later requests to it', async () => {
            const { handler, onevent } = await subscribe();

            await onevent(requestEvent('get_info', {}, 2 * 60 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(1);

            await onevent(requestEvent('get_info', {}, 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(2);

            await onevent(requestEvent('get_info', {}, 2 * 60 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(2);
        });

        it('keeps the mark across a restart', async () => {
            seedMark(nowSeconds() - 60);
            const { handler, onevent } = await subscribe();

            await onevent(requestEvent('get_info', {}, 30 * 60));
            expect(handler.getInfo).not.toHaveBeenCalled();

            await onevent(requestEvent('get_info', {}, 30));
            expect(handler.getInfo).toHaveBeenCalledTimes(1);
        });

        it('does not move the mark past now for a request dated in the future', async () => {
            const { handler, onevent } = await subscribe();

            await onevent(requestEvent('get_info', {}, -60 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(1);
            await flush();
            expect(storedMarks()['conn-1']).toBeLessThanOrEqual(nowSeconds());

            await onevent(requestEvent('get_info', {}, 5 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(2);

            await onevent(requestEvent('get_info', {}, 15 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(2);
        });

        it('does not lock requests out when the saved mark is ahead of the clock', async () => {
            seedMark(nowSeconds() + 24 * 60 * 60);
            const { handler, onevent } = await subscribe();

            await onevent(requestEvent('get_info', {}, 60));

            expect(handler.getInfo).toHaveBeenCalledTimes(1);
        });

        it('holds a pay request to the window as before, without a mark', async () => {
            const { handler, onevent } = await subscribe();

            await onevent(
                requestEvent('pay_invoice', { invoice: 'lnbc1late' }, 30 * 60)
            );
            await onevent(requestEvent('get_info', {}, 60));
            await onevent(
                requestEvent('pay_invoice', { invoice: 'lnbc1late' }, 30 * 60)
            );

            expect(handler.payInvoice).not.toHaveBeenCalled();
            expect(handler.getInfo).toHaveBeenCalledTimes(1);
        });

        it('saves the mark in the same write as the request id', async () => {
            const { onevent } = await subscribe();
            const event = requestEvent('get_info', {}, 30);

            await onevent(event);
            await flush();

            expect(eventWrites()).toHaveLength(1);
            expect(JSON.parse(eventWrites()[0][1])).toEqual({
                'conn-1': [event.id.slice(0, 16)],
                marks: { 'conn-1': event.created_at }
            });
        });

        it('keeps a newer mark in memory when an older one is read later', async () => {
            const recoverReads = failReads();
            const { handler, onevent } = await subscribe();

            // skipped, as its id cannot be checked, but it moves the mark
            await onevent(requestEvent('get_info', {}, 60));
            expect(handler.getInfo).not.toHaveBeenCalled();

            recoverReads();
            seedMark(nowSeconds() - 60 * 60);
            await onevent(requestEvent('get_info', {}, 30 * 60));

            expect(handler.getInfo).not.toHaveBeenCalled();
        });

        it('does not drop the stored marks of other connections after a read failed', async () => {
            const other = nowSeconds() - 10;
            seedMarks({ 'conn-1': nowSeconds() - 60, other });
            const recoverReads = failReads();
            const { onevent } = await subscribe();

            await onevent(requestEvent('get_info', {}, 30));
            await flush();
            expect(eventWrites()).toHaveLength(0);

            recoverReads();
            await onevent(requestEvent('get_info', {}, 0));
            await flush();
            expect(storedMarks().other).toBe(other);
            expect(storedMarks()['conn-1']).toBeGreaterThanOrEqual(
                nowSeconds() - 1
            );
        });

        it('ignores a request more than the window older than the newest one, though it arrives later', async () => {
            // a relay sends stored events newest first, so a request more
            // than the window older than a newer one that is waiting is
            // dropped although it never ran
            const { handler, onevent } = await subscribe();

            await onevent(requestEvent('get_info', {}, 5 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(1);
            await onevent(requestEvent('get_info', {}, 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(2);

            await onevent(requestEvent('get_info', {}, 20 * 60));
            expect(handler.getInfo).toHaveBeenCalledTimes(2);
        });
    });
});

describe('NostrWalletConnectStore request mark and subscriptions', () => {
    const window = NostrConnectUtils.REQUEST_REPLAY_WINDOW_SECONDS;
    const nowSeconds = () => Math.floor(Date.now() / 1000);
    const seedMark = (mark: number) => seedMarks({ 'conn-1': mark });

    it('subscribes without a filter when the connection has no mark', async () => {
        const {
            connections: [connection]
        } = await startService();

        expect(
            relays.get(connection.relayUrl)!.filters.get(connection.pubkey)
        ).toBeUndefined();
    });

    it('asks the relay only for requests newer than the window behind the mark', async () => {
        const mark = nowSeconds() - 100;
        seedMark(mark);

        const {
            connections: [connection]
        } = await startService();

        expect(
            relays.get(connection.relayUrl)!.filters.get(connection.pubkey)
        ).toEqual({ since: mark - window });
    });

    it('does not ask for requests after now when the mark is ahead of the clock', async () => {
        const started = nowSeconds();
        seedMark(started + 24 * 60 * 60);

        const {
            connections: [connection]
        } = await startService();

        const filter = relays
            .get(connection.relayUrl)!
            .filters.get(connection.pubkey) as { since: number };
        expect(filter.since).toBeGreaterThanOrEqual(started - window);
        expect(filter.since).toBeLessThanOrEqual(nowSeconds() - window);
    });

    it('forgets the marks of a connection that no longer exists', async () => {
        const mark = nowSeconds() - 100;
        seedMarks({ 'conn-1': mark, deleted: mark });

        await startService();
        await jest.advanceTimersByTimeAsync(0);

        expect(storedMarks()).toEqual({ 'conn-1': mark });
    });

    it("keeps another wallet's marks when the connections are loaded", async () => {
        const mark = nowSeconds() - 100;
        seedMarks({ 'conn-1': mark, 'conn-2': mark });

        const { store } = await startService([
            {},
            { nodePubkey: 'another-node-pubkey' }
        ]);
        await store.loadConnections();
        await jest.advanceTimersByTimeAsync(0);

        expect(store.connections.map((c) => c.id)).toEqual(['conn-1']);
        expect((store as any).requestMarks.get('conn-2')).toBe(mark);
    });

    it('drops the mark of a deleted connection from memory', async () => {
        seedMark(nowSeconds() - 100);
        const {
            store,
            connections: [connection]
        } = await startService();
        await (store as any).loadProcessedEventIds();
        expect((store as any).requestMarks.has(connection.id)).toBe(true);

        const deletion = store.deleteConnection(connection.id);
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);
        await deletion;

        expect((store as any).requestMarks.has(connection.id)).toBe(false);
    });

    it('removes the marks with the rest of the connection data', async () => {
        seedMark(nowSeconds() - 100);
        const { store } = await startService();

        await store.deleteAllConnectionData();

        expect(storedItems.has(NWC_PROCESSED_EVENTS_KEY)).toBe(false);
    });

    it('keeps the value removed when a write is running during the delete', async () => {
        const {
            store,
            connections: [connection]
        } = await startService();
        const write = holdNextWrite(NWC_PROCESSED_EVENTS_KEY);
        const claim = clientFor(connection).recordEvent('a'.repeat(64));
        await write.entered;

        const deletion = store.deleteAllConnectionData();
        await jest.advanceTimersByTimeAsync(RELAY_RELEASE_GRACE_MS);
        write.release();
        await claim;
        await deletion;

        expect(storedItems.has(NWC_PROCESSED_EVENTS_KEY)).toBe(false);
    });

    it('does not write the marks back after the connection data was deleted', async () => {
        seedMark(nowSeconds() - 100);
        const { store } = await startService();
        await (store as any).loadProcessedEventIds();

        await store.deleteAllConnectionData();
        await (store as any).saveProcessedEventIds();

        expect(storedMarks()).toEqual({});
    });
});

describe('NostrWalletConnectStore scheduled save', () => {
    // one connection that has been used before, as it sits in storage
    async function buildStore() {
        const harness = createStore();
        addConnection(harness.store, {
            permissions: ['get_info', 'pay_invoice'],
            lastUsed: new Date('2024-01-01T00:00:00Z'),
            maxAmountSats: 10_000
        });
        await harness.store.saveConnections();
        return harness;
    }

    function debit(store: NostrWalletConnectStore, amountSats: number) {
        const connection = store.connections[0];
        connection.trackSpending(amountSats);
        (store as any).findAndUpdateConnection(connection);
    }

    const storedConnection = () =>
        JSON.parse(storedItems.get(NWC_CONNECTIONS_KEY)!)[0];

    beforeEach(() => {
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: 'lnbc1scheduledsave',
            paymentHash: hex64('d'),
            descriptionHash: '',
            description: '',
            amount: 10_000,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPayment'
        ).mockImplementation(() => undefined);
    });

    it('writes a scheduled change 1 s after it was made', async () => {
        const { store } = await buildStore();
        debit(store, 10_000);

        await jest.advanceTimersByTimeAsync(999);
        expect(storedConnection().totalSpendSats).toBe(0);
        await jest.advanceTimersByTimeAsync(1);
        expect(storedConnection().totalSpendSats).toBe(10_000);
    });

    it('stores a debit while requests keep arriving less than 1 s apart', async () => {
        const { store } = await buildStore();
        debit(store, 10_000);

        for (let i = 0; i < 10; i++) {
            await jest.advanceTimersByTimeAsync(300);
            await (store as any).markConnectionUsed('conn-1');
        }

        expect(storedConnection().totalSpendSats).toBe(10_000);
    });

    it('writes a settled payment to storage before finalizePayment returns', async () => {
        const { store } = await buildStore();

        await (store as any).finalizePayment({
            rawInvoice: 'lnbc1scheduledsave',
            type: 'pay_invoice',
            payment_source: 'lightning',
            decoded: null,
            connection: store.connections[0],
            amountSats: 10_000
        });

        expect(storedConnection().totalSpendSats).toBe(10_000);
        expect(storedConnection().activity[0].status).toBe('success');
    });

    it('writes a pending hold to storage before recordPendingPayment returns', async () => {
        const { store } = await buildStore();

        await (store as any).recordPendingPayment({
            rawInvoice: 'lnbc1scheduledsave',
            connection: store.connections[0],
            amountSats: 10_000,
            payment_source: 'lightning'
        });

        expect(storedConnection().activity[0].status).toBe('pending');
        expect(storedConnection().activity[0].satAmount).toBe(10_000);
    });

    it('does not lose a debit to a reload while the save is scheduled', async () => {
        const { store } = await buildStore();
        debit(store, 10_000);

        await store.loadConnections();

        expect(store.connections[0].totalSpendSats).toBe(10_000);
        expect(storedConnection().totalSpendSats).toBe(10_000);
    });

    it('saves on background without the persistent service', async () => {
        const addEventListener = jest
            .spyOn(AppState, 'addEventListener')
            .mockReturnValue({ remove: jest.fn() } as any);
        const { store } = await buildStore();
        store.persistentNWCServiceEnabled = false;
        (store as any).setupAppStateMonitoring();
        debit(store, 10_000);

        await (addEventListener.mock.calls[0][1] as any)('background');
        await jest.advanceTimersByTimeAsync(0);

        expect(storedConnection().totalSpendSats).toBe(10_000);
    });

    // The timer does not fire on Android in the background, and the
    // background flush finds nothing scheduled while the lookup is pending
    it('stores a debit found by the reconcile on active when the app goes to background during it', async () => {
        const addEventListener = jest
            .spyOn(AppState, 'addEventListener')
            .mockReturnValue({ remove: jest.fn() } as any);
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        let settleLookup: (payment: any) => void = () => undefined;
        (BackendUtils.lookupPayment as jest.Mock).mockReturnValue(
            new Promise((resolve) => {
                settleLookup = resolve;
            })
        );
        const { store } = createStore();
        addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats: 10_000,
            activity: [
                {
                    id: 'lnbc1scheduledsave',
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    satAmount: 10_000,
                    paymentHash: hex64('d'),
                    createdAt: new Date(Date.now() - 60_000)
                }
            ]
        });
        await store.saveConnections();
        store.persistentNWCServiceEnabled = false;
        (store as any).setupAppStateMonitoring();
        const onAppState = addEventListener.mock.calls[0][1] as any;

        await onAppState('active');
        await onAppState('background');
        settleLookup({
            payment_hash: hex64('d'),
            status: 'SUCCEEDED',
            value_sat: 10_000,
            fee_sat: '0',
            payment_preimage: hex64('9')
        });
        await jest.advanceTimersByTimeAsync(0);

        expect(store.connections[0].totalSpendSats).toBe(10_000);
        expect(storedConnection().totalSpendSats).toBe(10_000);
        expect(storedConnection().activity[0].status).toBe('success');
    });

    // A second wallet's connection, stored next to conn-1. A write that
    // saved the first wallet's connections as the second wallet's would
    // drop it from storage.
    function storeSecondWalletConnection() {
        storedItems.set(
            NWC_CONNECTIONS_KEY,
            JSON.stringify([
                ...persistedConnections(),
                connectionData({
                    id: 'conn-b',
                    pubkey: hex64('b'),
                    nodePubkey: 'node-b'
                })
            ])
        );
    }

    // one entry per stored record, so a duplicate id shows up
    const storedSpend = () =>
        persistedConnections().map((c) => [c.id, c.totalSpendSats]);

    // reset(true) leaves the first wallet's connections in memory until the
    // next wallet's loadConnections
    describe('across a wallet switch', () => {
        it("keeps the next wallet's connections when its load writes a change made after the reset", async () => {
            const { store, nodeInfoStore } = await buildStore();
            storeSecondWalletConnection();
            await store.reset(true);
            debit(store, 10_000);
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };

            await store.loadConnections();

            expect(store.connections.map((c) => c.id)).toEqual(['conn-b']);
            expect(storedSpend()).toEqual([
                ['conn-1', 10_000],
                ['conn-b', 0]
            ]);
        });

        it("keeps the next wallet's connections when a payment settles after the switch", async () => {
            const { store, nodeInfoStore } = await buildStore();
            storeSecondWalletConnection();
            const connection = store.connections[0];
            await store.reset(true);
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };

            await (store as any).finalizePayment({
                rawInvoice: 'lnbc1scheduledsave',
                type: 'pay_invoice',
                payment_source: 'lightning',
                decoded: null,
                connection,
                amountSats: 10_000
            });

            expect(storedSpend()).toEqual([
                ['conn-1', 10_000],
                ['conn-b', 0]
            ]);
            await store.loadConnections();
            expect(store.connections.map((c) => c.id)).toEqual(['conn-b']);
        });

        it("keeps the next wallet's connections when the timer fires after the switch", async () => {
            const { store, nodeInfoStore } = await buildStore();
            storeSecondWalletConnection();
            await store.reset(true);
            debit(store, 10_000);
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };

            await jest.advanceTimersByTimeAsync(1000);

            expect(storedSpend()).toEqual([
                ['conn-1', 10_000],
                ['conn-b', 0]
            ]);
        });
    });

    // A load that cannot read storage empties the connections in memory.
    // A save from that state must not store the empty list as the current
    // wallet's connections.
    describe('after a load that could not read storage', () => {
        const failLoad = async (store: NostrWalletConnectStore) => {
            (Storage.getItem as jest.Mock).mockRejectedValueOnce(
                new Error('storage read failed')
            );
            await store.loadConnections();
            expect(store.connections).toHaveLength(0);
        };

        beforeEach(() => silence('error'));

        it('keeps the stored connections when a save follows', async () => {
            const { store } = await buildStore();
            await failLoad(store);

            await store.saveConnections();

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-1']);
        });

        it('keeps the stored connections when a scheduled save is flushed on background', async () => {
            const addEventListener = jest
                .spyOn(AppState, 'addEventListener')
                .mockReturnValue({ remove: jest.fn() } as any);
            const { store } = await buildStore();
            store.persistentNWCServiceEnabled = false;
            (store as any).setupAppStateMonitoring();
            await failLoad(store);
            (store as any).scheduleSave();

            await (addEventListener.mock.calls[0][1] as any)('background');
            await jest.advanceTimersByTimeAsync(0);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-1']);
        });

        it('keeps the stored connections when the timer fires', async () => {
            const { store } = await buildStore();
            await failLoad(store);
            (store as any).scheduleSave();

            await jest.advanceTimersByTimeAsync(1000);

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-1']);
        });

        it('keeps the stored connections when the stored JSON does not parse', async () => {
            const { store } = await buildStore();
            const stored = storedItems.get(NWC_CONNECTIONS_KEY)!;
            storedItems.set(NWC_CONNECTIONS_KEY, '{');
            await store.loadConnections();
            storedItems.set(NWC_CONNECTIONS_KEY, stored);

            await store.saveConnections();

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-1']);
        });

        // a connection created after the failed load, as it is in storage
        const storeNewConnection = async (store: NostrWalletConnectStore) => {
            addConnection(store, { id: 'conn-new', pubkey: hex64('c') });
            await store.saveConnections();
            expect(persistedConnections().map((c) => c.id)).toEqual([
                'conn-1',
                'conn-new'
            ]);
        };

        it('removes a connection deleted after the failed load from storage', async () => {
            const { store } = await buildStore();
            await failLoad(store);
            await storeNewConnection(store);

            await store.deleteConnection('conn-new');

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-1']);
        });

        it("removes a deleted connection on the next save when the delete's write fails", async () => {
            const { store } = await buildStore();
            await failLoad(store);
            await storeNewConnection(store);
            failWrites(NWC_CONNECTIONS_KEY, { once: true });

            await expect(store.deleteConnection('conn-new')).rejects.toThrow(
                'storage write failed'
            );
            expect(persistedConnections().map((c) => c.id)).toEqual([
                'conn-1',
                'conn-new'
            ]);
            await store.saveConnections();

            expect(persistedConnections().map((c) => c.id)).toEqual(['conn-1']);
        });

        it('keeps a connection created again with the id of a deleted one', async () => {
            const { store } = await buildStore();
            await failLoad(store);
            await storeNewConnection(store);
            failWrites(NWC_CONNECTIONS_KEY, { once: true });
            await expect(store.deleteConnection('conn-new')).rejects.toThrow(
                'storage write failed'
            );

            // regenerate deletes the connection and creates it with its id
            addConnection(store, { id: 'conn-new', pubkey: hex64('d') });
            await store.saveConnections();

            expect(persistedConnections().map((c) => [c.id, c.pubkey])).toEqual(
                [
                    ['conn-1', hex64('a')],
                    ['conn-new', hex64('d')]
                ]
            );
        });

        it('removes the last connection from storage once a load has succeeded', async () => {
            const { store } = await buildStore();
            await failLoad(store);
            await store.loadConnections();
            expect(store.connections.map((c) => c.id)).toEqual(['conn-1']);

            runInAction(() => {
                store.connections = [];
            });
            await store.saveConnections();

            expect(persistedConnections()).toHaveLength(0);
        });
    });

    describe('when a write fails', () => {
        const finalize = (store: NostrWalletConnectStore) =>
            (store as any).finalizePayment({
                rawInvoice: 'lnbc1scheduledsave',
                type: 'pay_invoice',
                payment_source: 'lightning',
                decoded: null,
                connection: store.connections[0],
                amountSats: 10_000
            });

        beforeEach(() => silence('error'));

        it('writes a settled payment again on the timer', async () => {
            const { store } = await buildStore();
            failWrites(NWC_CONNECTIONS_KEY, { once: true });

            await finalize(store);
            expect(storedConnection().totalSpendSats).toBe(0);

            await jest.advanceTimersByTimeAsync(1000);
            expect(storedConnection().totalSpendSats).toBe(10_000);
        });

        it('writes a pending hold again on the timer', async () => {
            const { store } = await buildStore();
            failWrites(NWC_CONNECTIONS_KEY, { once: true });

            await (store as any).recordPendingPayment({
                rawInvoice: 'lnbc1scheduledsave',
                connection: store.connections[0],
                amountSats: 10_000,
                payment_source: 'lightning'
            });
            expect(storedConnection().activity).toEqual([]);

            await jest.advanceTimersByTimeAsync(1000);
            expect(storedConnection().activity[0].status).toBe('pending');
        });

        it('writes a settled payment again before a reload', async () => {
            const { store } = await buildStore();
            failWrites(NWC_CONNECTIONS_KEY, { once: true });
            await finalize(store);

            await store.loadConnections();

            expect(store.connections[0].totalSpendSats).toBe(10_000);
            expect(storedConnection().totalSpendSats).toBe(10_000);
        });

        it('writes a debit again when the timer write fails', async () => {
            const { store } = await buildStore();
            failWrites(NWC_CONNECTIONS_KEY, { once: true });
            debit(store, 10_000);

            await jest.advanceTimersByTimeAsync(1000);
            expect(storedConnection().totalSpendSats).toBe(0);

            await jest.advanceTimersByTimeAsync(1000);
            expect(storedConnection().totalSpendSats).toBe(10_000);
        });

        it('writes a change made while a retry is pending again when the retry fails', async () => {
            const { store } = await buildStore();
            failWrites(NWC_CONNECTIONS_KEY);
            debit(store, 1_000);
            await jest.advanceTimersByTimeAsync(1000);
            debit(store, 2_000);
            await jest.advanceTimersByTimeAsync(1000);

            writeFailures.delete(NWC_CONNECTIONS_KEY);
            await jest.advanceTimersByTimeAsync(1000);

            expect(storedConnection().totalSpendSats).toBe(3_000);
        });

        it('writes again once, not more, when the retry fails too', async () => {
            const { store } = await buildStore();
            const writesBefore = connectionWrites();
            failWrites(NWC_CONNECTIONS_KEY);

            await finalize(store);
            await jest.advanceTimersByTimeAsync(5_000);

            expect(connectionWrites() - writesBefore).toBe(2);
        });

        it("keeps the next wallet's connections when a failed flush in a reset is written again after the switch", async () => {
            const { store, nodeInfoStore } = await buildStore();
            storeSecondWalletConnection();
            debit(store, 10_000);
            failWrites(NWC_CONNECTIONS_KEY, { once: true });

            await store.reset(true);
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };
            await jest.advanceTimersByTimeAsync(1000);
            await store.loadConnections();

            expect(store.connections.map((c) => c.id)).toEqual(['conn-b']);
            expect(storedSpend()).toEqual([
                ['conn-1', 10_000],
                ['conn-b', 0]
            ]);
        });

        it("keeps the next wallet's connections when a reset starts during a flush that then fails", async () => {
            const { store, nodeInfoStore } = await buildStore();
            storeSecondWalletConnection();
            const write = holdNextWrite(NWC_CONNECTIONS_KEY);
            const paying = finalize(store);
            await write.entered;

            await settle(store.reset(true));
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };
            write.fail(new Error('storage write failed'));
            await paying;
            await jest.advanceTimersByTimeAsync(1000);

            expect(storedSpend()).toEqual([
                ['conn-1', 10_000],
                ['conn-b', 0]
            ]);
        });

        it("keeps the next wallet's connections when a reset starts during a timer write that then fails", async () => {
            const { store, nodeInfoStore } = await buildStore();
            storeSecondWalletConnection();
            const write = holdNextWrite(NWC_CONNECTIONS_KEY);
            debit(store, 10_000);
            await jest.advanceTimersByTimeAsync(1000);
            await write.entered;

            await settle(store.reset(true));
            nodeInfoStore.nodeInfo = { nodeId: 'node-b' };
            write.fail(new Error('storage write failed'));
            await jest.advanceTimersByTimeAsync(1000);

            expect(storedSpend()).toEqual([
                ['conn-1', 10_000],
                ['conn-b', 0]
            ]);
        });
    });
});

describe('NostrWalletConnectStore extending an expired connection', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const past = () => new Date(Date.now() - DAY);
    const future = () => new Date(Date.now() + 7 * DAY);

    it('subscribes it again when its relay is the only one no active connection uses', async () => {
        const {
            store,
            connections: [, expired]
        } = await startService([
            { relayUrl: OLD_RELAY },
            { relayUrl: NEW_RELAY, expiresAt: past() }
        ]);
        expect(isSubscribed(expired)).toBe(false);

        const result = await settle(
            store.updateConnection(expired.id, { expiresAt: future() })
        );

        expect(result.success).toBe(true);
        expect(isSubscribed(expired)).toBe(true);
        expect(store.error).toBe(false);
    });

    it('starts the service when every connection had expired', async () => {
        seedStoredService([{ expiresAt: past() }]);
        const { store } = createStore();
        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
        const [expired] = store.connections;
        expect(isSubscribed(expired)).toBe(false);
        const save = jest.spyOn(store, 'saveConnections');
        const start = jest.spyOn(store, 'initializeService');

        const result = await settle(
            store.updateConnection(expired.id, { expiresAt: future() })
        );
        // The update's own save is debounced, so it is written before the
        // start, which can take a while
        expect(save.mock.invocationCallOrder[0]).toBeLessThan(
            start.mock.invocationCallOrder[0]
        );
        // the service subscribes after its start delay, as at launch
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(result.success).toBe(true);
        // started in full: budgets and listeners, not only a subscription
        expect(store.isInitialized).toBe(true);
        const [revived] = store.connections;
        expect(revived.isExpiredNow()).toBe(false);
        expect(isSubscribed(revived)).toBe(true);
        expect(store.error).toBe(false);
    });

    it('does not start the service for an update that leaves it expired', async () => {
        seedStoredService([{ expiresAt: past() }]);
        const { store } = createStore();
        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
        const [expired] = store.connections;
        const start = jest.spyOn(store, 'initializeService');

        const result = await settle(
            store.updateConnection(expired.id, { name: 'Renamed' })
        );
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(result.success).toBe(true);
        expect(start).not.toHaveBeenCalled();
        expect(store.isInitialized).toBe(false);
        expect(isSubscribed(expired)).toBe(false);
    });

    it('does not start the service for an update to a connection that had not expired', async () => {
        seedStoredService([{}]);
        const { store } = createStore();
        await store.loadConnections();
        const [active] = store.connections;
        const start = jest.spyOn(store, 'initializeService');

        await settle(
            store.updateConnection(active.id, { expiresAt: future() })
        );

        expect(start).not.toHaveBeenCalled();
        expect(store.isInitialized).toBe(false);
    });

    it('starts the service when a relay change also extends the only connection', async () => {
        seedStoredService([{ expiresAt: past() }]);
        const { store } = createStore();
        await store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
        const [expired] = store.connections;

        const result = await settle(
            store.updateConnection(expired.id, {
                relayUrl: NEW_RELAY,
                expiresAt: future()
            })
        );
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(result.success).toBe(true);
        expect(store.isInitialized).toBe(true);
        const [revived] = store.connections;
        expect(revived.relayUrl).toBe(NEW_RELAY);
        expect(isSubscribed(revived)).toBe(true);
    });

    it('sets up the iOS background monitoring, as for a new connection', async () => {
        const originalOS = Platform.OS;
        Platform.OS = 'ios';
        try {
            const {
                store,
                connections: [, expired]
            } = await startService([
                { relayUrl: OLD_RELAY },
                { relayUrl: OLD_RELAY, expiresAt: past() }
            ]);
            const monitor = jest.spyOn(
                store as any,
                'setupIOSAppStateMonitoring'
            );

            await settle(
                store.updateConnection(expired.id, { expiresAt: future() })
            );

            expect(monitor).toHaveBeenCalled();
        } finally {
            Platform.OS = originalOS;
        }
    });
});
describe('NostrWalletConnectStore extending an expired connection while the service starts', () => {
    const DAY = 24 * 60 * 60 * 1000;

    it('subscribes it when the start already subscribed the others', async () => {
        seedStoredService([
            { relayUrl: OLD_RELAY },
            { relayUrl: OLD_RELAY, expiresAt: new Date(Date.now() - DAY) }
        ]);
        let releaseBalance: () => void = () => {};
        const gate = new Promise<void>((r) => (releaseBalance = r));
        let calls = 0;
        const { store, balanceStore } = createStore();
        // the health check's call answers; loadMaxBudget's waits
        balanceStore.getLightningBalance.mockImplementation(async () => {
            calls++;
            if (calls > 1) await gate;
            return { lightningBalance: WALLET_BALANCE_SATS };
        });
        const init = store.initializeService();
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);
        expect(store.isInitialized).toBe(false);
        const a = store.connections.find((c) => c.id === 'conn-1')!;
        const b = store.connections.find((c) => c.id === 'conn-2')!;
        expect(isSubscribed(a)).toBe(true);
        expect(isSubscribed(b)).toBe(false);

        const update = store.updateConnection(b.id, {
            expiresAt: new Date(Date.now() + 7 * DAY)
        });
        await jest.advanceTimersByTimeAsync(1000);
        releaseBalance();
        const result = await settle(update);
        await settle(init);
        await jest.advanceTimersByTimeAsync(SERVICE_START_MS);

        expect(result.success).toBe(true);
        expect(store.isInitialized).toBe(true);
        expect(isSubscribed(b)).toBe(true);
    });
});

describe('NostrWalletConnectStore cashu pay_invoice budget', () => {
    const invoice = 'lnbc1cashubudgettest';

    // 100 sat invoice against a 103 sat budget by default
    const payWithFeeReserve = async (
        feeEstimate: number,
        maxAmountSats = 103
    ) => {
        const plan = cashuPaymentPlanFor(invoice, {
            meltQuote: {
                quote: 'quote-1',
                amount: 100,
                fee_reserve: feeEstimate
            },
            feeEstimate
        });
        const payLnInvoiceFromEcash = jest.fn().mockResolvedValue({
            isFailed: false,
            getPreimage: 'c'.repeat(64),
            getPaymentRequest: invoice,
            getFee: 0
        });
        const { store } = createStore({
            cashuStore: {
                selectedMintUrl: 'https://mint.example',
                spendableBalanceSats: 100_000,
                paymentError: false,
                paymentErrorMsg: '',
                getPayReq: jest.fn().mockResolvedValue(plan),
                payLnInvoiceFromEcash,
                isProperlyConfigured: () => true,
                payments: []
            }
        });
        store.cashuEnabled = true;
        const connection = addConnection(store, {
            permissions: ['pay_invoice'],
            maxAmountSats
        });
        const response = await (store as any).handleCashuPayInvoice(
            connection,
            { invoice },
            () => true
        );
        return { response, connection, payLnInvoiceFromEcash, plan };
    };

    beforeEach(() => {
        jest.spyOn(
            NostrConnectUtils,
            'getPayInvoiceAmountSats'
        ).mockResolvedValue(100);
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest: invoice,
            paymentHash: hex64('6'),
            descriptionHash: '',
            description: '',
            amount: 100,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
        jest.spyOn(
            NostrConnectUtils,
            'notifyOutgoingNwcPayment'
        ).mockImplementation(() => undefined);
    });

    it('rejects before melting when the amount fits but the fee reserve does not', async () => {
        const localeSpy = jest.spyOn(LocaleUtils, 'localeString');
        const { response, connection, payLnInvoiceFromEcash } =
            await payWithFeeReserve(4);

        expect(payLnInvoiceFromEcash).not.toHaveBeenCalled();
        expect(response.error).toEqual({
            code: Nip47ErrorCode.INSUFFICIENT_BALANCE,
            message:
                'stores.NostrWalletConnectStore.error.paymentAndFeeReserveExceedBudget'
        });
        // the invoice amount and the reserve are reported separately
        expect(localeSpy).toHaveBeenCalledWith(
            'stores.NostrWalletConnectStore.error.paymentAndFeeReserveExceedBudget',
            { amount: '100', feeReserve: '4', remaining: '103' }
        );
        localeSpy.mockRestore();
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.activity).toHaveLength(0);
    });

    it('does not let a negative fee reserve shrink the amount checked against the budget', async () => {
        const { response, connection, payLnInvoiceFromEcash } =
            await payWithFeeReserve(-2, 99);

        expect(payLnInvoiceFromEcash).not.toHaveBeenCalled();
        expect(response.error).toEqual({
            code: Nip47ErrorCode.INSUFFICIENT_BALANCE,
            message:
                'views.Settings.NostrWalletConnect.error.paymentExceedsBudget'
        });
        expect(connection.totalSpendSats).toBe(0);
        expect(connection.activity).toHaveLength(0);
    });

    it('melts when the amount plus the fee reserve fits', async () => {
        const { response, connection, payLnInvoiceFromEcash, plan } =
            await payWithFeeReserve(3);

        expect(payLnInvoiceFromEcash).toHaveBeenCalledWith({
            amount: '100',
            plan
        });
        expect(response.error).toBeUndefined();
        expect(connection.totalSpendSats).toBe(100);
    });
});

describe('NostrWalletConnectStore cross-wallet isolation on wallet switch', () => {
    it('rejects sign_message when reset lands during first-use markConnectionUsed save', async () => {
        const nodeInfoStore = {
            nodeInfo: { nodeId: NODE_PUBKEY },
            getNodeInfo: jest.fn()
        };
        const signMessage = jest.fn(
            async () => `signature-${nodeInfoStore.nodeInfo.nodeId}`
        );
        const {
            store,
            connections: [conn]
        } = await startService(
            [{ permissions: ['sign_message'], lastUsed: undefined }],
            { nodeInfoStore, messageSignStore: { signMessage } }
        );

        const held = holdNextWrite(NWC_CONNECTIONS_KEY);
        const pending = clientFor(conn).signMessage({
            message: 'hello auth-binding'
        });
        await held.entered;

        const resetPromise = store.reset(true);
        nodeInfoStore.nodeInfo = { nodeId: 'wallet-B-pubkey' };
        held.release();

        const response = (await pending) as any;
        await resetPromise;

        expect(signMessage).not.toHaveBeenCalled();
        expect(response.error).toEqual({
            code: 'INTERNAL_ERROR',
            message: 'stores.NostrWalletConnectStore.error.serviceNotReady'
        });
    });

    it('rejects sign_message via MessageSignStore and BackendUtils when reset lands during first-use save', async () => {
        const activeWallet = { current: 'walletA' };
        (BackendUtils as any).signMessage = jest.fn(async (msg: string) => ({
            zbase: `zbase-${activeWallet.current}-${msg}`
        }));
        const messageSignStore = new MessageSignStore();
        const {
            store,
            connections: [conn]
        } = await startService(
            [{ permissions: ['sign_message'], lastUsed: undefined }],
            { messageSignStore }
        );

        const held = holdNextWrite(NWC_CONNECTIONS_KEY);
        const pending = clientFor(conn).signMessage({
            message: 'generic-service-challenge'
        });
        await held.entered;

        const resetPromise = store.reset(true);
        activeWallet.current = 'walletB';
        held.release();

        const response = (await pending) as any;
        await resetPromise;

        expect((BackendUtils as any).signMessage).not.toHaveBeenCalled();
        expect(response.error?.code).toBe('INTERNAL_ERROR');
    });

    it('rejects sign_message when SettingsStore switches wallets before reset(true) fires', async () => {
        const signMessage = jest.fn(async () => 'signature-walletB');
        const {
            settingsStore,
            connections: [conn]
        } = await startService(
            [{ permissions: ['sign_message'], lastUsed: undefined }],
            { messageSignStore: { signMessage } }
        );

        const held = holdNextWrite(NWC_CONNECTIONS_KEY);
        const pending = clientFor(conn).signMessage({
            message: 'pre-reset-switch'
        });
        await held.entered;

        // Simulate SettingsStore.updateNodeProperties flipping the target
        // wallet before setConnectingStatus(true) triggers reset(true)
        settingsStore.connectionSeq++;
        held.release();

        const response = (await pending) as any;

        expect(signMessage).not.toHaveBeenCalled();
        expect(response.error).toEqual({
            code: 'INTERNAL_ERROR',
            message:
                'stores.NostrWalletConnectStore.error.walletIdentityUnavailable'
        });
    });

    it('rejects get_balance when reset lands during first-use markConnectionUsed save', async () => {
        const activeWallet = { current: 'walletA' };
        const balanceStore = {
            getLightningBalance: jest.fn(async () => ({
                lightningBalance:
                    activeWallet.current === 'walletA' ? 100 : 99000
            }))
        };
        const {
            store,
            connections: [conn]
        } = await startService(
            [{ permissions: ['get_balance'], lastUsed: undefined }],
            { balanceStore }
        );

        const held = holdNextWrite(NWC_CONNECTIONS_KEY);
        const pending = clientFor(conn).getBalance();
        await held.entered;

        const resetPromise = store.reset(true);
        activeWallet.current = 'walletB';
        held.release();

        const response = (await pending) as any;
        await resetPromise;

        expect(balanceStore.getLightningBalance).not.toHaveBeenCalled();
        expect(response.error?.code).toBe('INTERNAL_ERROR');
    });

    it('rejects make_invoice when reset lands during first-use markConnectionUsed save', async () => {
        const createUnifiedInvoice = jest.fn(async () => ({
            paymentRequest: 'lnbc100n1walletb',
            rHash: 'hash-b'
        }));
        const {
            store,
            connections: [conn]
        } = await startService(
            [{ permissions: ['make_invoice'], lastUsed: undefined }],
            {
                invoicesStore: {
                    invoices: [],
                    createUnifiedInvoice,
                    getInvoices: jest.fn().mockResolvedValue([])
                }
            }
        );

        const held = holdNextWrite(NWC_CONNECTIONS_KEY);
        const pending = clientFor(conn).makeInvoice({
            amount: 10_000,
            description: 'cross-wallet'
        });
        await held.entered;

        const resetPromise = store.reset(true);
        held.release();

        const response = (await pending) as any;
        await resetPromise;

        expect(createUnifiedInvoice).not.toHaveBeenCalled();
        expect(response.error?.code).toBe('INTERNAL_ERROR');
    });

    it('rejects get_info if a wallet switch lands while getNodeInfo is awaiting the backend', async () => {
        const infoHold = createHold<void>();
        const nodeInfoStore: any = {
            nodeInfo: { nodeId: NODE_PUBKEY },
            getNodeInfo: jest.fn(() => infoHold.wait())
        };
        const {
            store,
            connections: [conn]
        } = await startService(
            [{ permissions: ['get_info'], lastUsed: new Date() }],
            { nodeInfoStore }
        );
        (BackendUtils.supportsNodeInfo as jest.Mock).mockReturnValue(true);

        const pending = clientFor(conn).getInfo();
        await infoHold.entered;

        const resetPromise = store.reset(true);
        nodeInfoStore.nodeInfo = {
            nodeId: 'wallet-B-pubkey',
            identity_pubkey: 'wallet-B-pubkey',
            alias: 'Wallet B'
        };
        infoHold.release();

        const response = (await pending) as any;
        await resetPromise;

        expect(response.result).toBeUndefined();
        expect(response.error?.code).toBe('INTERNAL_ERROR');
    });

    it('rejects list_transactions when reset lands while payment reconciliation is pending', async () => {
        const paymentsHold = createHold<void>();
        const paymentsStore = {
            payments: [],
            getPayments: jest.fn(() => paymentsHold.wait())
        };
        const {
            store,
            connections: [conn]
        } = await startService(
            [
                {
                    permissions: ['list_transactions'],
                    lastUsed: new Date(),
                    activity: [
                        {
                            id: 'lnbc1pending-pay-reset',
                            type: 'pay_invoice',
                            payment_source: 'lightning',
                            status: 'failed',
                            satAmount: 1000,
                            paymentHash: hex64('a'),
                            error: 'views.SendingLightning.paymentTimedOut',
                            createdAt: new Date(Date.now() - 60_000)
                        },
                        {
                            id: 'lnbc1settled-pay-existing',
                            type: 'pay_invoice',
                            payment_source: 'lightning',
                            status: 'success',
                            satAmount: 500,
                            paymentHash: hex64('b'),
                            createdAt: new Date(Date.now() - 120_000)
                        }
                    ]
                }
            ],
            { paymentsStore }
        );
        const scheduleSave = jest.spyOn(store as any, 'scheduleSave');

        const pending = clientFor(conn).listTransactions({});
        await paymentsHold.entered;
        scheduleSave.mockClear();

        const resetPromise = store.reset(true);
        paymentsHold.release();

        const response = (await pending) as any;
        await resetPromise;

        expect(response.result).toBeUndefined();
        expect(response.error).toEqual({
            code: 'INTERNAL_ERROR',
            message: 'stores.NostrWalletConnectStore.error.serviceNotReady'
        });
        expect(scheduleSave).not.toHaveBeenCalled();
    });

    it('rejects list_transactions when reset lands while invoice reconciliation is pending', async () => {
        const lookupHold = createHold<boolean>();
        jest.spyOn(
            NostrConnectUtils,
            'lookupInvoicePaidFromNode'
        ).mockImplementation(() => lookupHold.wait());

        const invoiceHash = hex64('c');
        const pendingInvoice = new Invoice({
            r_hash: Base64Utils.hexToBase64(invoiceHash),
            payment_request: 'lnbc1pending-make-reset',
            creation_date: String(Math.floor(Date.now() / 1000) - 60),
            expiry: '3600',
            value: '1000'
        });
        jest.spyOn(
            NostrWalletConnectStore.prototype as any,
            'refreshLightningInvoiceFromNode'
        ).mockResolvedValue(
            new Invoice({
                r_hash: Base64Utils.hexToBase64(invoiceHash),
                payment_request: 'lnbc1pending-make-reset',
                creation_date: String(Math.floor(Date.now() / 1000) - 60),
                expiry: '3600',
                value: '1000',
                settled: true,
                settle_date: String(Math.floor(Date.now() / 1000)),
                r_preimage: Base64Utils.hexToBase64(hex64('7'))
            })
        );

        const {
            store,
            connections: [conn]
        } = await startService([
            {
                permissions: ['list_transactions'],
                lastUsed: new Date(),
                activity: [
                    {
                        id: 'lnbc1pending-make-reset',
                        type: 'make_invoice',
                        payment_source: 'lightning',
                        status: 'pending',
                        satAmount: 1000,
                        paymentHash: invoiceHash,
                        invoice: pendingInvoice,
                        createdAt: new Date(Date.now() - 60_000)
                    }
                ]
            }
        ]);
        const scheduleSave = jest.spyOn(store as any, 'scheduleSave');

        const pending = clientFor(conn).listTransactions({});
        await lookupHold.entered;
        scheduleSave.mockClear();

        const resetPromise = store.reset(true);
        lookupHold.release(true);

        const response = (await pending) as any;
        await resetPromise;

        expect(response.result).toBeUndefined();
        expect(response.error).toEqual({
            code: 'INTERNAL_ERROR',
            message: 'stores.NostrWalletConnectStore.error.serviceNotReady'
        });
        expect(scheduleSave).not.toHaveBeenCalled();
    });
});
