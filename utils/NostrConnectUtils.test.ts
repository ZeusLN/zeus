jest.mock('../stores/Stores', () => ({
    settingsStore: {
        settings: { display: {} },
        implementation: 'lnd'
    },
    fiatStore: {
        symbolLookup: () => ({ decimalPlaces: 2 }),
        fiatRates: [],
        getSymbol: () => ({
            symbol: '$',
            space: false,
            rtl: false,
            separatorSwap: false,
            decimalPlaces: 2
        })
    },
    unitsStore: { units: 'sats' },
    notesStore: {}
}));

jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key,
    allLocaleStrings: (key: string) =>
        jest.requireActual('./LocaleUtils').allLocaleStrings(key)
}));

jest.mock('./BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsMessageSigning: jest.fn(() => true),
        lookupInvoice: jest.fn()
    }
}));

jest.mock('react-native-notifications', () => ({
    Notifications: {
        postLocalNotification: jest.fn()
    }
}));

import { createHash } from 'crypto';
import * as nostrTools from 'nostr-tools';
import { hexToBytes } from '@noble/hashes/utils.js';
import { Notifications } from 'react-native-notifications';

import BackendUtils from './BackendUtils';
import NostrConnectUtils, {
    DEFAULT_INVOICE_EXPIRY_SECONDS
} from './NostrConnectUtils';
import Payment from '../models/Payment';
import Invoice from '../models/Invoice';
import Base64Utils from './Base64Utils';
import {
    invoiceNotFoundError,
    isInvoiceNotFoundError
} from './PaymentLookupUtils';
import dateTimeUtils from './DateTimeUtils';
import { PermissionType } from '../models/NWCConnection';
import type { ConnectionActivity } from '../models/NWCConnection';
import CashuPayment from '../models/CashuPayment';

// Stable hex values: repeat a hex digit 64 times to fill 32 bytes
const hex64 = (c: string) => c.repeat(64);

const ZERO_PREIMAGE =
    '0000000000000000000000000000000000000000000000000000000000000000';

/** Minimal snapshots used by NWC pay_invoice in-transit resolution */
type PaymentStateSnapshot = {
    status: string | number | null;
    isIncomplete: boolean | null;
    error: boolean;
    mayHaveBeenSent?: boolean;
    payment_error: string | null;
    loading: boolean;
};

const INVOICE_A = 'lnbc1nwc-test-invoice-a';
const INVOICE_B = 'lnbc1nwc-test-invoice-b';
const HASH_A = hex64('c');
const HASH_B = hex64('d');

const paymentFixtures = {
    /** LND-style: HTLC still in flight, no real preimage */
    inFlightHtlc: () =>
        new Payment({
            payment_request: INVOICE_A,
            payment_hash: HASH_A,
            payment_preimage: ZERO_PREIMAGE,
            htlcs: [{ status: 'IN_FLIGHT' }]
        }),

    /** LDK / list API: top-level IN_FLIGHT status without htlcs array */
    inFlightStatus: () =>
        new Payment({
            payment_request: INVOICE_A,
            payment_hash: HASH_A,
            status: 'IN_FLIGHT',
            payment_preimage: ZERO_PREIMAGE
        }),

    /** CLN-style: pending sendpay, incomplete */
    pendingCln: () =>
        new Payment({
            payment_request: INVOICE_A,
            payment_hash: HASH_A,
            status: 'pending',
            payment_preimage: ZERO_PREIMAGE
        }),

    settled: () =>
        new Payment({
            payment_request: INVOICE_A,
            payment_hash: HASH_A,
            status: 'SUCCEEDED',
            payment_preimage: 'abc123preimage'
        }),

    failed: () =>
        new Payment({
            payment_request: INVOICE_A,
            payment_hash: HASH_A,
            status: 'FAILED',
            payment_preimage: ZERO_PREIMAGE,
            failure_reason: 'FAILURE_REASON_INCORRECT_PAYMENT_DETAILS',
            htlcs: [{ status: 'FAILED' }]
        }),

    failedCln: () =>
        new Payment({
            payment_request: INVOICE_A,
            payment_hash: HASH_A,
            status: 'failed',
            payment_preimage: ZERO_PREIMAGE
        }),

    /** LND-style: first HTLC failed, retry still in flight */
    retriedInFlightHtlc: () =>
        new Payment({
            payment_request: INVOICE_A,
            payment_hash: HASH_A,
            status: 'IN_FLIGHT',
            failure_reason: 'FAILURE_REASON_NONE',
            payment_preimage: ZERO_PREIMAGE,
            htlcs: [{ status: 'FAILED' }, { status: 'IN_FLIGHT' }]
        }),

    /** Another invoice — used to verify lookup does not cross-match */
    otherInvoiceInFlight: () =>
        new Payment({
            payment_request: INVOICE_B,
            payment_hash: HASH_B,
            status: 'IN_FLIGHT',
            payment_preimage: ZERO_PREIMAGE
        })
};

const storeState = {
    inFlight: (): PaymentStateSnapshot => ({
        status: 'IN_FLIGHT',
        isIncomplete: true,
        error: false,
        payment_error: null,
        loading: false
    }),
    embeddedLndInFlight: (): PaymentStateSnapshot => ({
        status: 1,
        isIncomplete: true,
        error: false,
        payment_error: null,
        loading: false
    }),
    incompleteNoError: (): PaymentStateSnapshot => ({
        status: 'complete',
        isIncomplete: true,
        error: false,
        payment_error: null,
        loading: false
    }),
    timedOut: (): PaymentStateSnapshot => ({
        status: 'complete',
        isIncomplete: true,
        error: true,
        payment_error: 'views.SendingLightning.paymentTimedOut',
        loading: false
    }),
    stillLoading: (): PaymentStateSnapshot => ({
        status: null,
        isIncomplete: null,
        error: false,
        payment_error: null,
        loading: true
    }),
    settled: (): PaymentStateSnapshot => ({
        status: 'SUCCEEDED',
        isIncomplete: false,
        error: false,
        payment_error: null,
        loading: false
    }),
    failed: (): PaymentStateSnapshot => ({
        status: 'FAILED',
        isIncomplete: true,
        error: true,
        payment_error: 'route not found',
        loading: false
    }),
    // the send request was rejected without the node's answer (e.g. a proxy
    // closed the idle response), so it may have reached the node
    requestRejected: (): PaymentStateSnapshot => ({
        status: null,
        isIncomplete: null,
        error: true,
        mayHaveBeenSent: true,
        payment_error: null,
        loading: false
    }),
    // the node itself refused the send (e.g. LND's "payment is in
    // transition"), so this request sent nothing
    refusedByNode: (): PaymentStateSnapshot => ({
        status: null,
        isIncomplete: null,
        error: true,
        mayHaveBeenSent: false,
        payment_error: null,
        loading: false
    })
};

const PUBKEY = hex64('a');
const RELAY = 'wss://relay.example.com';
const SECRET = hex64('b');

describe('NostrConnectUtils', () => {
    describe('buildWalletConnectConnectionUrl', () => {
        describe('URI structure', () => {
            it('produces the exact nostr+walletconnect:// template literal', () => {
                expect(
                    NostrConnectUtils.buildWalletConnectConnectionUrl(
                        PUBKEY,
                        RELAY,
                        SECRET
                    )
                ).toBe(
                    `nostr+walletconnect://${PUBKEY}?relay=${RELAY}&secret=${SECRET}`
                );
            });

            it('places pubkey immediately after the scheme', () => {
                const url = NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    SECRET
                );
                expect(url.startsWith(`nostr+walletconnect://${PUBKEY}?`)).toBe(
                    true
                );
            });

            it('relay comes before secret in the query string', () => {
                const url = NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    SECRET
                );
                const relayIdx = url.indexOf('relay=');
                const secretIdx = url.indexOf('secret=');
                expect(relayIdx).toBeLessThan(secretIdx);
            });

            it('embeds relay and secret verbatim without percent-encoding', () => {
                const relayWithSpecialChars = 'wss://relay.com/path?x=y&z=1';
                const url = NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    relayWithSpecialChars,
                    SECRET
                );
                expect(url).toContain(`relay=${relayWithSpecialChars}`);
                expect(url).toContain(`secret=${SECRET}`);
            });
        });

        describe('relay URL variations', () => {
            const relayVariants = [
                ['simple host', 'wss://relay.damus.io'],
                ['explicit port', 'wss://relay.example.com:3334/'],
                [
                    'multi-segment path',
                    'wss://nos.lostribe.org/nostr-protocol/wss'
                ],
                [
                    'relay with own query string',
                    'wss://pool.com?subscription=alice&tier=free'
                ],
                ['Unicode path segment', 'wss://relay.com/path/ノード'],
                ['localhost', 'ws://localhost:7447']
            ] as const;

            it.each(relayVariants)(
                '%s — embedded verbatim',
                (_label, relayUrl) => {
                    expect(
                        NostrConnectUtils.buildWalletConnectConnectionUrl(
                            PUBKEY,
                            relayUrl,
                            SECRET
                        )
                    ).toBe(
                        `nostr+walletconnect://${PUBKEY}?relay=${relayUrl}&secret=${SECRET}`
                    );
                }
            );
        });

        describe('lud16 parameter', () => {
            it('appends &lud16=<value> verbatim when provided', () => {
                const lud = 'alice@domain.com';
                const url = NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    SECRET,
                    lud
                );
                expect(url).toBe(
                    `nostr+walletconnect://${PUBKEY}?relay=${RELAY}&secret=${SECRET}&lud16=${lud}`
                );
            });

            it('appends lud16 verbatim even with special characters', () => {
                const lud = 'alice+tag@sats.tips?t=⚡';
                const url = NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    SECRET,
                    lud
                );
                expect(url.endsWith(`&lud16=${lud}`)).toBe(true);
            });

            it.each([
                ['null', null],
                ['undefined', undefined],
                ['empty string', '']
            ])('omits lud16 when %s', (_label, lud16) => {
                const url = NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    SECRET,
                    lud16
                );
                expect(url).toBe(
                    `nostr+walletconnect://${PUBKEY}?relay=${RELAY}&secret=${SECRET}`
                );
                expect(url).not.toContain('lud16');
            });
        });
    });

    describe('getNotifications', () => {
        it('advertises only the notifications that are published', () => {
            expect(NostrConnectUtils.getNotifications()).toEqual([
                'payment_received',
                'payment_sent'
            ]);
        });
    });

    describe('generateConnectionSecret', () => {
        it('returns all three fields: connectionUrl, connectionPrivateKey, connectionPublicKey', () => {
            const out = NostrConnectUtils.generateConnectionSecret(
                PUBKEY,
                RELAY
            );
            expect(out).toHaveProperty('connectionUrl');
            expect(out).toHaveProperty('connectionPrivateKey');
            expect(out).toHaveProperty('connectionPublicKey');
        });

        it('connectionPrivateKey is a 64-character hex string (32 bytes)', () => {
            const { connectionPrivateKey } =
                NostrConnectUtils.generateConnectionSecret(PUBKEY, RELAY);
            expect(connectionPrivateKey).toMatch(/^[0-9a-f]{64}$/);
        });

        it('connectionPublicKey is derived from connectionPrivateKey via nostr-tools', () => {
            const { connectionPrivateKey, connectionPublicKey } =
                NostrConnectUtils.generateConnectionSecret(PUBKEY, RELAY);
            expect(connectionPublicKey).toBe(
                nostrTools.getPublicKey(hexToBytes(connectionPrivateKey))
            );
        });

        it('connectionUrl matches buildWalletConnectConnectionUrl output', () => {
            const out = NostrConnectUtils.generateConnectionSecret(
                PUBKEY,
                RELAY
            );
            expect(out.connectionUrl).toBe(
                NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    out.connectionPrivateKey
                )
            );
        });

        it('connectionUrl does not contain lud16 when not provided', () => {
            const { connectionUrl } =
                NostrConnectUtils.generateConnectionSecret(PUBKEY, RELAY);
            expect(connectionUrl).not.toContain('lud16');
        });

        it.each([
            ['null', null],
            ['undefined', undefined]
        ])('connectionUrl omits lud16 when %s is passed', (_label, lud16) => {
            const out = NostrConnectUtils.generateConnectionSecret(
                PUBKEY,
                RELAY,
                lud16
            );
            expect(out.connectionUrl).not.toContain('lud16');
            expect(out.connectionUrl).toBe(
                NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    out.connectionPrivateKey
                )
            );
        });

        it('connectionUrl includes lud16 verbatim when provided', () => {
            const lud = '⚡invoice@strike.me';
            const out = NostrConnectUtils.generateConnectionSecret(
                PUBKEY,
                RELAY,
                lud
            );
            expect(out.connectionUrl).toBe(
                NostrConnectUtils.buildWalletConnectConnectionUrl(
                    PUBKEY,
                    RELAY,
                    out.connectionPrivateKey,
                    lud
                )
            );
            expect(out.connectionUrl).toContain(`&lud16=${lud}`);
        });

        it('generates a unique private key on every call', () => {
            const a = NostrConnectUtils.generateConnectionSecret(PUBKEY, RELAY);
            const b = NostrConnectUtils.generateConnectionSecret(PUBKEY, RELAY);
            expect(a.connectionPrivateKey).not.toBe(b.connectionPrivateKey);
            expect(a.connectionPublicKey).not.toBe(b.connectionPublicKey);
            expect(a.connectionUrl).not.toBe(b.connectionUrl);
        });
    });

    describe('resolveExpiryPreset', () => {
        const DAY = 24 * 60 * 60 * 1000;
        const createdAt = new Date('2024-01-01T12:00:00Z');
        const after = (ms: number) => new Date(createdAt.getTime() + ms);
        const resolve = NostrConnectUtils.resolveExpiryPreset;

        // e.g. written by a later version with more options
        it('ignores a stored option it does not know and reads the span', () => {
            expect(
                resolve({
                    createdAt,
                    expiresAt: after(7 * DAY),
                    expiryPreset: 'day' as any
                })
            ).toBe('week');
        });

        it('does not take a custom value without a unit as custom', () => {
            expect(
                resolve({
                    createdAt,
                    expiresAt: after(3 * DAY),
                    customExpiryValue: 3
                })
            ).toBeUndefined();
        });

        it('is Never without an expiry, whatever is stored', () => {
            expect(resolve({ createdAt })).toBe('never');
            expect(resolve({ createdAt, expiryPreset: 'week' })).toBe('never');
        });

        it.each(['week', 'month', 'year'] as const)(
            'returns the stored %s preset, even when the span matches no preset',
            (expiryPreset) => {
                expect(
                    resolve({
                        createdAt,
                        expiresAt: after(37 * DAY),
                        expiryPreset
                    })
                ).toBe(expiryPreset);
            }
        );

        // the edit screen showed Never for this
        it('keeps a custom expiry of under a day as custom', () => {
            expect(
                resolve({
                    createdAt,
                    expiresAt: after(60 * 60 * 1000),
                    customExpiryValue: 1,
                    customExpiryUnit: 'Hours'
                })
            ).toBe('custom');
        });

        it('keeps a stored custom 7 days as custom, not the 1 week preset', () => {
            expect(
                resolve({
                    createdAt,
                    expiresAt: after(7 * DAY),
                    expiryPreset: 'custom',
                    customExpiryValue: 7,
                    customExpiryUnit: 'Days'
                })
            ).toBe('custom');
        });

        it('cannot tell a stored custom expiry without its value', () => {
            expect(
                resolve({
                    createdAt,
                    expiresAt: after(7 * DAY),
                    expiryPreset: 'custom'
                })
            ).toBeUndefined();
        });

        it('cannot tell a stored Never that has an expiry', () => {
            expect(
                resolve({
                    createdAt,
                    expiresAt: after(37 * DAY),
                    expiryPreset: 'never'
                })
            ).toBeUndefined();
        });

        describe('on a connection saved before expiryPreset was stored', () => {
            it.each([
                ['week', 7],
                ['month', 30],
                ['year', 365]
            ] as const)(
                'reads a span of exactly %s as that preset',
                (preset, days) => {
                    expect(
                        resolve({ createdAt, expiresAt: after(days * DAY) })
                    ).toBe(preset);
                }
            );

            // the expiry is computed when the preset is picked, before save
            it('reads a span a few minutes short of a preset as that preset', () => {
                expect(
                    resolve({
                        createdAt,
                        expiresAt: after(7 * DAY - 5 * 60 * 1000)
                    })
                ).toBe('week');
            });

            it('cannot tell a span that matches no preset', () => {
                expect(
                    resolve({ createdAt, expiresAt: after(37 * DAY) })
                ).toBeUndefined();
                expect(
                    resolve({
                        createdAt,
                        expiresAt: after(7 * DAY + 2 * 60 * 60 * 1000)
                    })
                ).toBeUndefined();
            });

            it('reads a stored custom value as custom', () => {
                expect(
                    resolve({
                        createdAt,
                        expiresAt: after(60 * 60 * 1000),
                        customExpiryValue: 1,
                        customExpiryUnit: 'Hours'
                    })
                ).toBe('custom');
            });
        });
    });

    describe('refreshExpiryForRegenerate', () => {
        const createdAt = new Date('2024-01-01T00:00:00Z');

        it('restarts a span shorter than a day with no option as one day', () => {
            const before = Date.now();
            const refreshed = NostrConnectUtils.refreshExpiryForRegenerate({
                expiresAt: new Date('2024-01-01T02:00:00Z'),
                createdAt
            });
            const after = Date.now();
            const dayMs = 24 * 60 * 60 * 1000;
            expect(refreshed.expiryPreset).toBeUndefined();
            expect(refreshed.expiresAt!.getTime()).toBeGreaterThanOrEqual(
                before + dayMs
            );
            expect(refreshed.expiresAt!.getTime()).toBeLessThanOrEqual(
                after + dayMs
            );
        });

        it('restarts the span of a custom value stored without a unit', () => {
            const before = Date.now();
            const refreshed = NostrConnectUtils.refreshExpiryForRegenerate({
                expiresAt: new Date('2024-01-04T00:00:00Z'),
                createdAt,
                customExpiryValue: 3
            });
            const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
            expect(refreshed.expiryPreset).toBeUndefined();
            expect(refreshed.expiresAt!.getTime()).toBeGreaterThanOrEqual(
                before + threeDaysMs
            );
        });

        it('keeps a connection that never expires without an expiry', () => {
            expect(
                NostrConnectUtils.refreshExpiryForRegenerate({
                    createdAt
                })
            ).toEqual({ expiryPreset: 'never' });
        });

        it('restarts a 30-day preset from now', () => {
            const priorExpiresAt = new Date('2024-01-31T00:00:00Z');
            const before = Date.now();
            const { expiresAt } = NostrConnectUtils.refreshExpiryForRegenerate({
                expiresAt: priorExpiresAt,
                createdAt
            });
            const after = Date.now();
            const thirtyDaysMs = 30 * 24 * 60 * 60 * 1000;
            expect(expiresAt!.getTime()).toBeGreaterThanOrEqual(
                before + thirtyDaysMs - 1000
            );
            expect(expiresAt!.getTime()).toBeLessThanOrEqual(
                after + thirtyDaysMs + 1000
            );
        });

        it('restarts custom expiry from now using stored value and unit', () => {
            const priorExpiresAt = new Date('2024-02-01T00:00:00Z');
            const before = Date.now();
            const { expiresAt, customExpiryValue, customExpiryUnit } =
                NostrConnectUtils.refreshExpiryForRegenerate({
                    expiresAt: priorExpiresAt,
                    createdAt,
                    customExpiryValue: 14,
                    customExpiryUnit: 'Days'
                });
            const after = Date.now();
            const fourteenDaysMs = 14 * 24 * 60 * 60 * 1000;
            expect(customExpiryValue).toBe(14);
            expect(customExpiryUnit).toBe('Days');
            expect(expiresAt!.getTime()).toBeGreaterThanOrEqual(
                before + fourteenDaysMs - 1000
            );
            expect(expiresAt!.getTime()).toBeLessThanOrEqual(
                after + fourteenDaysMs + 1000
            );
        });
    });

    describe('refreshExpiryForRegenerate with the stored expiry option', () => {
        const DAY = 24 * 60 * 60 * 1000;
        const createdAt = new Date('2024-01-01T00:00:00Z');
        const expectFromNow = (expiresAt: Date | undefined, ms: number) => {
            const now = Date.now();
            expect(expiresAt!.getTime()).toBeGreaterThanOrEqual(
                now + ms - 5000
            );
            expect(expiresAt!.getTime()).toBeLessThanOrEqual(now + ms + 5000);
        };

        // a 1 week preset picked 30 days after creation spans 37 days
        it('restarts a stored preset picked on a later day as that preset', () => {
            const refreshed = NostrConnectUtils.refreshExpiryForRegenerate({
                createdAt,
                expiresAt: new Date(createdAt.getTime() + 37 * DAY),
                expiryPreset: 'week'
            });

            expectFromNow(refreshed.expiresAt, 7 * DAY);
            expect(refreshed.expiryPreset).toBe('week');
        });

        it('restarts a custom expiry of 1 hour as 1 hour', () => {
            const refreshed = NostrConnectUtils.refreshExpiryForRegenerate({
                createdAt,
                expiresAt: new Date(createdAt.getTime() + 60 * 60 * 1000),
                expiryPreset: 'custom',
                customExpiryValue: 1,
                customExpiryUnit: 'Hours'
            });

            expectFromNow(refreshed.expiresAt, 60 * 60 * 1000);
            expect(refreshed).toMatchObject({
                expiryPreset: 'custom',
                customExpiryValue: 1,
                customExpiryUnit: 'Hours'
            });
        });

        it('restarts the span of an older expiry whose option cannot be told', () => {
            const refreshed = NostrConnectUtils.refreshExpiryForRegenerate({
                createdAt,
                expiresAt: new Date(createdAt.getTime() + 37 * DAY)
            });

            expectFromNow(refreshed.expiresAt, 37 * DAY);
            expect(refreshed.expiryPreset).toBeUndefined();
        });
    });

    describe('getWalletConfigId', () => {
        const id = NostrConnectUtils.getWalletConfigId;

        it('is the same for the same embedded node dir and differs between dirs', () => {
            const a = { implementation: 'embedded-lnd', lndDir: 'dir-a' };

            expect(id(a)).toBe(id({ ...a, nickname: 'renamed' } as any));
            expect(id(a)).not.toBe(
                id({ implementation: 'embedded-lnd', lndDir: 'dir-b' })
            );
        });

        it('applies the default dirs to legacy embedded configs', () => {
            expect(id({ implementation: 'embedded-lnd' })).toBe(
                id({ implementation: 'embedded-lnd', lndDir: 'lnd' })
            );
            expect(id({ implementation: 'ldk-node' })).toBe(
                id({ implementation: 'ldk-node', ldkNodeDir: 'ldk' })
            );
        });

        it('matches remote nodes by implementation, host and port', () => {
            const node = { host: 'node.example.com', port: '8080' };

            expect(id(node)).toBe(id({ ...node, implementation: 'lnd' }));
            expect(id(node)).not.toBe(id({ ...node, port: '8081' }));
            expect(id(node)).not.toBe(
                id({ ...node, implementation: 'cln-rest' })
            );
        });

        it('matches LndHub accounts by URL and username', () => {
            const account = {
                implementation: 'lndhub',
                lndhubUrl: 'https://lndhub.example.com',
                username: 'alice'
            };

            expect(id(account)).not.toBe(id({ ...account, username: 'bob' }));
            expect(id(account)).not.toBe(
                id({ ...account, lndhubUrl: 'https://other.example.com' })
            );
        });

        it('tells LNbits wallets on one server apart by password', () => {
            // Every LNbits wallet logs in as admin; the password, the
            // wallet's API key, selects the wallet
            const wallet = {
                implementation: 'lndhub',
                lndhubUrl: 'https://lnbits.example.com/lndhub/ext/',
                username: 'admin',
                password: 'a'.repeat(32)
            };
            const value = id(wallet);

            expect(value).not.toBe(id({ ...wallet, password: 'b'.repeat(32) }));
            expect(value).toMatch(/^[0-9a-f]{64}$/);
            expect(value).not.toContain(wallet.password);
        });

        it('does not contain the LNC pairing phrase', () => {
            const pairingPhrase = 'alpha bravo charlie delta';
            const value = id({
                implementation: 'lightning-node-connect',
                pairingPhrase
            });

            expect(value).toMatch(/^[0-9a-f]{64}$/);
            expect(value).not.toContain('alpha');
        });

        it('is undefined without a config or its identifying fields', () => {
            expect(id(undefined)).toBeUndefined();
            expect(id({ implementation: 'lnd' })).toBeUndefined();
            expect(id({ implementation: 'lndhub' })).toBeUndefined();
        });

        // NWC connections store this id (NWCConnection.walletConfigId), so
        // its value must not change. Expected values are sha256 of the
        // UTF-8 JSON field list, computed with Node's crypto.
        it.each([
            [
                'embedded LND with the default dir',
                { implementation: 'embedded-lnd' },
                'edd007300d761b9e75b0164cefbc13f0ef66d394470426f57e77bb1252d182a4'
            ],
            [
                'LDK Node with the default dir',
                { implementation: 'ldk-node' },
                'dacbeb6c1bff48ca4225f4dbd03f31e467e7056b84323dc4be6e155939a600fb'
            ],
            [
                'a remote LND node',
                { host: 'node.example.com', port: '8080' },
                '09083661cb64f3159024919765b2a938241e9ac7672f73bf4092f2ed2bc411b2'
            ],
            [
                'a CLNRest node',
                {
                    implementation: 'cln-rest',
                    host: 'node.example.com',
                    port: '3010'
                },
                'f1e4ee6857c319350c471b58fdc55ec69189e72ae2e0c3decdc610a6a1b5bfb9'
            ],
            [
                'an LndHub account',
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://lndhub.example.com',
                    username: 'alice'
                },
                '21f65c72b2d60daa843c034b1435dd913180b51563df8ac2ccc24fef2035ced0'
            ],
            [
                'an LNbits wallet (hashed username:password)',
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://lnbits.example.com/lndhub/ext/',
                    username: 'admin',
                    password: 'a'.repeat(32)
                },
                '800f1189f428bb260a77dc0396af4320b509afd3fc19f97b5245bb8837fa0720'
            ],
            [
                'an LNbits wallet with a non-ASCII password',
                {
                    implementation: 'lndhub',
                    lndhubUrl: 'https://lnbits.example.com/lndhub/ext/',
                    username: 'admin',
                    password: 'pässwörd-₿-😀'
                },
                '060c09377e99f75a396f8849eff0a50117534503d41421f11f1189bdccc8bb9c'
            ],
            [
                'an LNC pairing',
                {
                    implementation: 'lightning-node-connect',
                    pairingPhrase: 'alpha bravo charlie delta'
                },
                '260585b7191bb0939a3c9b825b3a6406dcf50a46c4f6a34bef81df079d5ff1c9'
            ]
        ])('keeps the stored id for %s', (_name, node, expected) => {
            expect(id(node as any)).toBe(expected);
        });
    });

    describe('isAlreadyPaidError', () => {
        it('matches already-paid refusals', () => {
            expect(
                NostrConnectUtils.isAlreadyPaidError('invoice is already paid')
            ).toBe(true);
            expect(
                NostrConnectUtils.isAlreadyPaidError(
                    'Invoice has already been settled'
                )
            ).toBe(true);
        });

        it('does not match other errors', () => {
            expect(NostrConnectUtils.isAlreadyPaidError(null)).toBe(false);
            expect(NostrConnectUtils.isAlreadyPaidError('')).toBe(false);
            expect(
                NostrConnectUtils.isAlreadyPaidError('invoice expired')
            ).toBe(false);
            expect(
                NostrConnectUtils.isAlreadyPaidError(
                    'views.SendingLightning.paymentTimedOut'
                )
            ).toBe(false);
        });

        it('stays part of isIgnorableError', () => {
            expect(
                NostrConnectUtils.isIgnorableError('invoice is already paid')
            ).toBe(true);
            expect(NostrConnectUtils.isIgnorableError('invoice expired')).toBe(
                true
            );
            expect(NostrConnectUtils.isIgnorableError('no route')).toBe(false);
        });
    });

    describe('decodeInvoiceTagsForMakeInvoice', () => {
        // BOLT11 spec example, the same vector as utils/LncPayUtils.test.ts
        const INVOICE =
            'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr';
        const INVOICE_HASH =
            '0001020304050607080900010203040506070809000102030405060708090102';
        const BACKEND_HASH = 'ff'.repeat(32);
        const NOW = 1_800_000_000;

        let timestampSpy: jest.SpyInstance;

        beforeEach(() => {
            timestampSpy = jest
                .spyOn(dateTimeUtils, 'getCurrentTimestamp')
                .mockReturnValue(NOW);
        });

        afterEach(() => {
            timestampSpy.mockRestore();
        });

        it('prefers the hash of the invoice over a different backend r_hash', async () => {
            const result =
                await NostrConnectUtils.decodeInvoiceTagsForMakeInvoice(
                    INVOICE,
                    BACKEND_HASH
                );

            expect(result.paymentHash).toBe(INVOICE_HASH);
        });

        it('falls back to the backend r_hash and a default expiry when the invoice cannot be decoded', async () => {
            const result =
                await NostrConnectUtils.decodeInvoiceTagsForMakeInvoice(
                    'not-an-invoice',
                    BACKEND_HASH
                );

            expect(result.paymentHash).toBe(BACKEND_HASH);
            expect(result.descriptionHash).toBe('');
            expect(result.expiryTime).toBe(
                NOW + DEFAULT_INVOICE_EXPIRY_SECONDS
            );
        });

        it('throws when the invoice cannot be decoded and there is no r_hash', async () => {
            await expect(
                NostrConnectUtils.decodeInvoiceTagsForMakeInvoice(
                    'not-an-invoice',
                    ''
                )
            ).rejects.toThrow();
        });

        it('reads the hash of a Cashu invoice, which has no r_hash', async () => {
            const result =
                await NostrConnectUtils.decodeInvoiceTagsForMakeInvoice(
                    INVOICE
                );

            expect(result.paymentHash).toBe(INVOICE_HASH);
        });

        it('returns an empty hash and a default expiry for a Cashu invoice that cannot be decoded', async () => {
            const consoleError = jest
                .spyOn(console, 'error')
                .mockImplementation(() => undefined);

            const result =
                await NostrConnectUtils.decodeInvoiceTagsForMakeInvoice(
                    'not-an-invoice'
                );

            expect(result.paymentHash).toBe('');
            expect(result.expiryTime).toBe(
                NOW + DEFAULT_INVOICE_EXPIRY_SECONDS
            );
            consoleError.mockRestore();
        });
    });

    describe('buildMakeInvoiceSuccessPayload notification', () => {
        const fields = {
            paymentRequest: 'lnbc1invoice',
            paymentHash: hex64('c'),
            descriptionHash: '',
            expiryTime: 1700000000
        };
        let notify: jest.SpyInstance;

        beforeEach(() => {
            notify = jest
                .spyOn(NostrConnectUtils, 'notifyNwcInvoiceReady')
                .mockImplementation(() => undefined);
        });

        afterEach(() => jest.restoreAllMocks());

        it('shows a plain description', () => {
            NostrConnectUtils.buildMakeInvoiceSuccessPayload(
                'Wallet',
                { amount: 21000, description: 'coffee' },
                fields
            );
            expect(notify).toHaveBeenCalledWith(21, 'Wallet', 'coffee');
        });

        it('omits a description committed to by description_hash', () => {
            const metadata = '[["text/plain","Pay to alice"]]';
            const result = NostrConnectUtils.buildMakeInvoiceSuccessPayload(
                'Wallet',
                {
                    amount: 21000,
                    description: metadata,
                    description_hash: hex64('d')
                },
                { ...fields, descriptionHash: hex64('d') }
            );
            expect(notify).toHaveBeenCalledWith(21, 'Wallet', undefined);
            // the NIP-47 result still carries the description
            expect(result.result.description).toBe(metadata);
        });

        it('omits the description when only the invoice has a description hash', () => {
            NostrConnectUtils.buildMakeInvoiceSuccessPayload(
                'Wallet',
                { amount: 21000, description: '{"kind":9734}' },
                { ...fields, descriptionHash: hex64('d') }
            );
            expect(notify).toHaveBeenCalledWith(21, 'Wallet', undefined);
        });

        it('omits the description when only the request has a description hash', () => {
            // decodeInvoiceTagsForMakeInvoice returns '' when the invoice
            // does not decode
            NostrConnectUtils.buildMakeInvoiceSuccessPayload(
                'Wallet',
                {
                    amount: 21000,
                    description: '{"kind":9734}',
                    description_hash: hex64('d')
                },
                fields
            );
            expect(notify).toHaveBeenCalledWith(21, 'Wallet', undefined);
        });
    });

    describe('notifyNwcInvoiceReady body', () => {
        const post = Notifications.postLocalNotification as jest.Mock;

        beforeEach(() => post.mockClear());

        it('uses the plain body without a description', () => {
            NostrConnectUtils.notifyNwcInvoiceReady(21, 'Wallet', undefined);
            expect(post.mock.calls[0][0].body).toBe(
                'stores.NostrWalletConnectStore.invoiceCreatedNotificationBody'
            );
        });

        it('uses the description body with a description', () => {
            NostrConnectUtils.notifyNwcInvoiceReady(21, 'Wallet', 'coffee');
            expect(post.mock.calls[0][0].body).toBe(
                'stores.NostrWalletConnectStore.invoiceCreatedNotificationBodyWithDescription'
            );
        });
    });

    describe('refusals for a payment made elsewhere', () => {
        const ldkDuplicate =
            'A payment with the given hash has already been initiated.';
        const lndInTransition = 'payment is in transition';

        it('matches the LDK Node duplicate payment error', () => {
            expect(
                NostrConnectUtils.isDuplicatePaymentError(ldkDuplicate)
            ).toBe(true);
            expect(
                NostrConnectUtils.isDuplicatePaymentError(
                    'org.lightningdevkit.ldknode.NodeException.DuplicatePayment: x'
                )
            ).toBe(true);
            expect(NostrConnectUtils.isDuplicatePaymentError(null)).toBe(false);
            expect(
                NostrConnectUtils.isDuplicatePaymentError(lndInTransition)
            ).toBe(false);
        });

        it('matches the LND in-transition error', () => {
            expect(
                NostrConnectUtils.isPaymentInTransitionError(lndInTransition)
            ).toBe(true);
            expect(NostrConnectUtils.isPaymentInTransitionError(null)).toBe(
                false
            );
            expect(
                NostrConnectUtils.isPaymentInTransitionError(ldkDuplicate)
            ).toBe(false);
        });

        it('leaves isIgnorableError unchanged', () => {
            expect(NostrConnectUtils.isIgnorableError(ldkDuplicate)).toBe(
                false
            );
            expect(NostrConnectUtils.isIgnorableError(lndInTransition)).toBe(
                false
            );
        });
    });

    describe('custom expiry units in a translated app', () => {
        const german: { [key: string]: string } = {
            'time.hours': 'Stunden',
            'time.days': 'Tage',
            'time.weeks': 'Wochen',
            'time.months': 'Monate',
            'time.years': 'Jahre'
        };
        const HOUR_MS = 60 * 60 * 1000;
        let localeStringSpy: jest.SpyInstance;

        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(
                new Date('2024-01-15T12:00:00Z')
            );
            localeStringSpy = jest
                .spyOn(jest.requireMock('./LocaleUtils'), 'localeString')
                .mockImplementation((key: any) => german[key] ?? key);
        });

        afterEach(() => {
            localeStringSpy.mockRestore();
            jest.useRealTimers();
        });

        it('makes 2 of the first unit in the dropdown 2 hours, not 2 days', () => {
            const expiresAt = NostrConnectUtils.calculateCustomExpiryDate(
                2,
                NostrConnectUtils.TIME_UNITS[0]
            );
            expect(expiresAt.getTime() - Date.now()).toBe(2 * HOUR_MS);
        });

        it('translates the labels but not the values', () => {
            expect(NostrConnectUtils.getTimeUnitOptions()).toEqual([
                { key: 'Stunden', value: 'Hours' },
                { key: 'Tage', value: 'Days' },
                { key: 'Wochen', value: 'Weeks' },
                { key: 'Monate', value: 'Months' },
                { key: 'Jahre', value: 'Years' }
            ]);
            expect(NostrConnectUtils.TIME_UNITS).toEqual([
                'Hours',
                'Days',
                'Weeks',
                'Months',
                'Years'
            ]);
        });

        it('gives every option of the dropdown its own duration', () => {
            const hours = NostrConnectUtils.getTimeUnitOptions().map(
                ({ value }) =>
                    (NostrConnectUtils.calculateCustomExpiryDate(
                        2,
                        value
                    ).getTime() -
                        Date.now()) /
                    HOUR_MS
            );
            expect(hours.slice(0, 3)).toEqual([2, 48, 336]);
            // calendar units: a DST change may move these by an hour
            expect(hours.slice(3).map((h) => Math.round(h / 24))).toEqual([
                60, 731
            ]);
        });

        it('reads a label stored by an earlier version as its unit', () => {
            const regenerate = (customExpiryUnit: any) =>
                NostrConnectUtils.refreshExpiryForRegenerate({
                    expiresAt: new Date('2024-01-17T12:00:00Z'),
                    createdAt: new Date('2024-01-15T12:00:00Z'),
                    customExpiryValue: 2,
                    customExpiryUnit
                });

            const hours = regenerate('Stunden');
            expect(hours.expiresAt!.getTime() - Date.now()).toBe(2 * HOUR_MS);
            expect(hours.customExpiryUnit).toBe('Hours');

            const weeks = regenerate('Wochen');
            expect(weeks.expiresAt!.getTime() - Date.now()).toBe(336 * HOUR_MS);
            expect(weeks.customExpiryUnit).toBe('Weeks');
        });

        it('reads a label stored in another language as its unit', () => {
            expect(NostrConnectUtils.normalizeTimeUnit('Heures')).toBe('Hours');
            expect(NostrConnectUtils.normalizeTimeUnit('Ans')).toBe('Years');
        });

        it('gives a label it cannot map back the shortest unit', () => {
            expect(NostrConnectUtils.normalizeTimeUnit('xyz')).toBe('Hours');
            expect(NostrConnectUtils.normalizeTimeUnit('')).toBe('Hours');
            expect(
                NostrConnectUtils.calculateCustomExpiryDate(
                    2,
                    'xyz' as any
                ).getTime() - Date.now()
            ).toBe(2 * HOUR_MS);
        });
    });

    describe('custom expiry units after a language change', () => {
        const english: { [key: string]: string } = {
            'time.hours': 'Hours',
            'time.days': 'Days',
            'time.weeks': 'Weeks',
            'time.months': 'Months',
            'time.years': 'Years'
        };
        const HOUR_MS = 60 * 60 * 1000;
        let localeStringSpy: jest.SpyInstance;

        beforeEach(() => {
            jest.useFakeTimers().setSystemTime(
                new Date('2024-01-15T12:00:00Z')
            );
            localeStringSpy = jest
                .spyOn(jest.requireMock('./LocaleUtils'), 'localeString')
                .mockImplementation((key: any) => english[key] ?? key);
        });

        afterEach(() => {
            localeStringSpy.mockRestore();
            jest.useRealTimers();
        });

        it('regenerates a German label saved before the switch to English', () => {
            const { expiresAt, customExpiryUnit } =
                NostrConnectUtils.refreshExpiryForRegenerate({
                    expiresAt: new Date('2024-01-17T12:00:00Z'),
                    createdAt: new Date('2024-01-15T12:00:00Z'),
                    customExpiryValue: 2,
                    customExpiryUnit: 'Tage' as any
                });
            expect(expiresAt!.getTime() - Date.now()).toBe(48 * HOUR_MS);
            expect(customExpiryUnit).toBe('Days');
        });

        it('maps labels from any locale to their unit', () => {
            expect(NostrConnectUtils.normalizeTimeUnit('Jahre')).toBe('Years');
            expect(NostrConnectUtils.normalizeTimeUnit('일')).toBe('Days');
            expect(NostrConnectUtils.normalizeTimeUnit('Wochen')).toBe('Weeks');
            expect(NostrConnectUtils.normalizeTimeUnit('xyz')).toBe('Hours');
        });

        it('has no label that means two different units', () => {
            const { allLocaleStrings } = jest.requireActual('./LocaleUtils');
            const unitByLabel: { [label: string]: string } = {};
            NostrConnectUtils.TIME_UNITS.forEach((unit) => {
                allLocaleStrings(`time.${unit.toLowerCase()}`).forEach(
                    (label: string) => {
                        expect([undefined, unit]).toContain(unitByLabel[label]);
                        unitByLabel[label] = unit;
                    }
                );
            });
            expect(Object.keys(unitByLabel).length).toBeGreaterThan(5);
        });
    });

    describe('resolveFeeSats', () => {
        it('rounds fractional sats from msat division', () => {
            expect(NostrConnectUtils.resolveFeeSats(1.2)).toBe(2);
            expect(NostrConnectUtils.resolveFeeSats(1.999)).toBe(2);
            expect(NostrConnectUtils.resolveFeeSats('0.5')).toBe(1);
            expect(NostrConnectUtils.resolveFeeSats(0.026)).toBe(1);
        });

        it('returns whole sats unchanged and zeros non-positive or invalid values', () => {
            expect(NostrConnectUtils.resolveFeeSats(3)).toBe(3);
            expect(NostrConnectUtils.resolveFeeSats(0)).toBe(0);
            expect(NostrConnectUtils.resolveFeeSats(-1)).toBe(0);
            expect(NostrConnectUtils.resolveFeeSats(undefined)).toBe(0);
            expect(NostrConnectUtils.resolveFeeSats(null)).toBe(0);
            expect(NostrConnectUtils.resolveFeeSats('')).toBe(0);
            expect(NostrConnectUtils.resolveFeeSats(NaN)).toBe(0);
        });
    });

    describe('getSettledPreimage', () => {
        it('returns the preimage of a settled payment', () => {
            const settled = paymentFixtures.settled();
            expect(NostrConnectUtils.getSettledPreimage(settled)).toBe(
                settled.getPreimage
            );
            expect(settled.getPreimage).not.toBe('');
        });

        it("returns '' for a failed payment with LND's all-zero preimage", () => {
            const failed = paymentFixtures.failed();
            expect(failed.getPreimage).toBe(ZERO_PREIMAGE);
            expect(NostrConnectUtils.getSettledPreimage(failed)).toBe('');
        });

        it("returns '' when there is no payment", () => {
            expect(NostrConnectUtils.getSettledPreimage(undefined)).toBe('');
            expect(NostrConnectUtils.getSettledPreimage(null)).toBe('');
        });
    });

    describe('lightning payment in-transit detection', () => {
        describe('isInFlightPaymentStatus', () => {
            it.each([
                ['IN_FLIGHT string', 'IN_FLIGHT', true],
                ['embedded-lnd enum', 1, true],
                ['stringified enum', '1', true],
                ['SUCCEEDED', 'SUCCEEDED', false],
                ['complete', 'complete', false],
                ['null', null, false],
                ['undefined', undefined, false]
            ])('%s → %s', (_label, status, expected) => {
                expect(NostrConnectUtils.isInFlightPaymentStatus(status)).toBe(
                    expected
                );
            });
        });

        describe('isPaymentTimedOutMessage', () => {
            it.each([
                [
                    'locale key (SendingLightning)',
                    'views.SendingLightning.paymentTimedOut',
                    true
                ],
                ['locale key (error)', 'error.paymentTimedOut', true],
                [
                    'lowercase phrase',
                    'payment timed out waiting for preimage',
                    true
                ],
                ['unrelated route error', 'route not found', false],
                ['null', null, false],
                ['empty string', '', false]
            ])('%s', (_label, message, expected) => {
                expect(
                    NostrConnectUtils.isPaymentTimedOutMessage(message)
                ).toBe(expected);
            });
        });

        describe('isRouteFailureMessage', () => {
            it.each([
                ['LND no route key', 'error.failureReasonNoRoute', true],
                ['LDK route not found key', 'error.ldk.routeNotFound', true],
                [
                    'LDK retries exhausted key',
                    'error.ldk.retriesExhausted',
                    true
                ],
                ['no route text', 'No route found.', true],
                [
                    'CLN pay',
                    'Ran out of routes to try after 3 attempts: see `paystatus`',
                    true
                ],
                [
                    'CLN xpay',
                    'Failed after 1 attempts. We could not find a usable set of paths',
                    true
                ],
                ['LND timeout key', 'error.failureReasonTimeout', false],
                [
                    'LND timeout text',
                    'There are more routes to try, but the payment timeout was exceeded.',
                    false
                ],
                [
                    'insufficient balance key',
                    'error.failureReasonInsufficientBalance',
                    false
                ],
                [
                    'insufficient balance text',
                    'Insufficient local balance',
                    false
                ],
                ['non-recoverable key', 'error.failureReasonError', false],
                [
                    'recipient rejected key',
                    'error.ldk.recipientRejected',
                    false
                ],
                ['invoice expired', 'invoice expired', false],
                ['null', null, false],
                ['empty string', '', false]
            ])('%s', (_label, message, expected) => {
                expect(NostrConnectUtils.isRouteFailureMessage(message)).toBe(
                    expected
                );
            });
        });

        describe('isSettledPayment', () => {
            it('returns true when preimage is present and payment is not failed', () => {
                expect(
                    NostrConnectUtils.isSettledPayment(
                        paymentFixtures.settled()
                    )
                ).toBe(true);
            });

            it('returns false for in-flight HTLC payment', () => {
                expect(
                    NostrConnectUtils.isSettledPayment(
                        paymentFixtures.inFlightHtlc()
                    )
                ).toBe(false);
            });

            it('returns false for explicitly failed payment', () => {
                expect(
                    NostrConnectUtils.isSettledPayment(paymentFixtures.failed())
                ).toBe(false);
            });
        });

        describe('isListedPaymentInTransit', () => {
            it.each([
                ['HTLC IN_FLIGHT', () => paymentFixtures.inFlightHtlc(), true],
                [
                    'status IN_FLIGHT (LDK)',
                    () => paymentFixtures.inFlightStatus(),
                    true
                ],
                [
                    'status pending (CLN)',
                    () => paymentFixtures.pendingCln(),
                    true
                ],
                [
                    'settled with preimage',
                    () => paymentFixtures.settled(),
                    false
                ],
                ['failed HTLC', () => paymentFixtures.failed(), false]
            ])('%s', (_label, buildPayment, expected) => {
                expect(
                    NostrConnectUtils.isListedPaymentInTransit(buildPayment())
                ).toBe(expected);
            });
        });

        describe('findPaymentForInvoice', () => {
            const payments = [
                paymentFixtures.inFlightHtlc(),
                paymentFixtures.otherInvoiceInFlight()
            ];

            it('matches by bolt11 payment request', () => {
                const found = NostrConnectUtils.findPaymentForInvoice(
                    INVOICE_A,
                    payments
                );
                expect(found?.getPaymentRequest).toBe(INVOICE_A);
            });

            it('matches by payment hash when invoice string is omitted', () => {
                const found = NostrConnectUtils.findPaymentForInvoice(
                    'lnbc1unknown',
                    payments,
                    HASH_A
                );
                expect(found?.paymentHash).toBe(HASH_A);
            });

            it('returns undefined when neither invoice nor hash match', () => {
                expect(
                    NostrConnectUtils.findPaymentForInvoice(
                        'lnbc1no-match',
                        payments,
                        hex64('f')
                    )
                ).toBeUndefined();
            });

            // CLN lists one entry per pay/xpay call, oldest first
            const clnAttempt = (status: string, preimage = ZERO_PREIMAGE) =>
                new Payment({
                    bolt11: INVOICE_A,
                    payment_hash: HASH_A,
                    status,
                    preimage
                });

            it('prefers a pending attempt over an earlier failed one', () => {
                const found = NostrConnectUtils.findPaymentForInvoice(
                    INVOICE_A,
                    [clnAttempt('failed'), clnAttempt('pending')]
                );
                expect(found?.status).toBe('pending');
            });

            it('prefers a settled attempt over an earlier failed one', () => {
                const found = NostrConnectUtils.findPaymentForInvoice(
                    INVOICE_A,
                    [clnAttempt('failed'), clnAttempt('complete', hex64('9'))]
                );
                expect(found?.status).toBe('complete');
            });

            it('returns the first attempt when every attempt failed', () => {
                const first = clnAttempt('failed');
                const found = NostrConnectUtils.findPaymentForInvoice(
                    INVOICE_A,
                    [first, clnAttempt('failed')]
                );
                expect(found).toBe(first);
            });
        });

        describe('findInTransitPaymentForInvoice', () => {
            it('returns only in-transit payment for the requested invoice', () => {
                const payments = [
                    paymentFixtures.settled(),
                    paymentFixtures.inFlightHtlc(),
                    paymentFixtures.otherInvoiceInFlight()
                ];

                const found = NostrConnectUtils.findInTransitPaymentForInvoice(
                    INVOICE_A,
                    payments
                );

                expect(found?.getPaymentRequest).toBe(INVOICE_A);
                expect(NostrConnectUtils.isListedPaymentInTransit(found!)).toBe(
                    true
                );
            });

            it('ignores settled payment for the same invoice', () => {
                const payments = [paymentFixtures.settled()];

                expect(
                    NostrConnectUtils.findInTransitPaymentForInvoice(
                        INVOICE_A,
                        payments
                    )
                ).toBeUndefined();
            });

            it('matches in-transit payment by hash alone', () => {
                const inFlight = paymentFixtures.inFlightStatus();
                const found = NostrConnectUtils.findInTransitPaymentForInvoice(
                    'lnbc1different-encoding-same-hash',
                    [inFlight],
                    HASH_A
                );
                expect(found).toBe(inFlight);
            });
        });

        describe('isTransactionsStorePaymentInTransit', () => {
            it.each([
                ['IN_FLIGHT status', storeState.inFlight(), true],
                [
                    'embedded-lnd numeric status',
                    storeState.embeddedLndInFlight(),
                    true
                ],
                [
                    'incomplete without error (hodl: no preimage yet)',
                    storeState.incompleteNoError(),
                    true
                ],
                [
                    'CLN pending status, which the outcome flags as an error',
                    {
                        status: 'pending',
                        isIncomplete: true,
                        error: true,
                        payment_error: null,
                        loading: false
                    },
                    true
                ],
                ['settled', storeState.settled(), false],
                ['hard failure with error', storeState.failed(), false]
            ])('%s', (_label, state, expected) => {
                expect(
                    NostrConnectUtils.isTransactionsStorePaymentInTransit(state)
                ).toBe(expected);
            });

            it('returns false when incomplete but payment_error is set', () => {
                expect(
                    NostrConnectUtils.isTransactionsStorePaymentInTransit({
                        ...storeState.incompleteNoError(),
                        payment_error: 'views.SendingLightning.paymentTimedOut'
                    })
                ).toBe(false);
            });

            it('returns false when incomplete but still loading', () => {
                expect(
                    NostrConnectUtils.isTransactionsStorePaymentInTransit({
                        ...storeState.incompleteNoError(),
                        loading: true
                    })
                ).toBe(false);
            });
        });

        describe('resolveLightningPaymentInTransit', () => {
            const resolve = (params: {
                invoice?: string;
                payments?: Payment[];
                paymentHash?: string | null;
                paymentState: PaymentStateSnapshot;
            }) =>
                NostrConnectUtils.resolveLightningPaymentInTransit({
                    invoice: params.invoice ?? INVOICE_A,
                    payments: params.payments ?? [],
                    paymentHash: params.paymentHash,
                    paymentState: params.paymentState
                });

            describe('when transactions store reports in-flight', () => {
                it('returns inTransit with matching listed payment', () => {
                    const inFlight = paymentFixtures.inFlightHtlc();
                    const result = resolve({
                        payments: [inFlight],
                        paymentState: storeState.inFlight()
                    });

                    expect(result).toEqual({
                        inTransit: true,
                        payment: inFlight
                    });
                });

                it('returns inTransit even when payment not yet in list', () => {
                    const result = resolve({
                        payments: [],
                        paymentState: storeState.inFlight()
                    });

                    expect(result.inTransit).toBe(true);
                    expect(result.payment).toBeUndefined();
                });

                it('returns not inTransit when list already shows settlement (race)', () => {
                    const settled = paymentFixtures.settled();
                    const result = resolve({
                        payments: [settled],
                        paymentState: storeState.inFlight()
                    });

                    expect(result).toEqual({
                        inTransit: false,
                        payment: settled
                    });
                });
            });

            describe('when store timed out or is still loading', () => {
                it('finds in-transit payment after router timeout message', () => {
                    const inFlight = paymentFixtures.inFlightStatus();
                    const result = resolve({
                        payments: [inFlight],
                        paymentState: storeState.timedOut()
                    });

                    expect(result).toEqual({
                        inTransit: true,
                        payment: inFlight
                    });
                });

                it('finds in-transit payment while send is still loading', () => {
                    const inFlight = paymentFixtures.pendingCln();
                    const result = resolve({
                        payments: [inFlight],
                        paymentState: storeState.stillLoading()
                    });

                    expect(result).toEqual({
                        inTransit: true,
                        payment: inFlight
                    });
                });

                it('returns settled payment when timeout fired after the list already shows success', () => {
                    const settled = paymentFixtures.settled();
                    const result = resolve({
                        payments: [settled],
                        paymentState: storeState.timedOut()
                    });

                    expect(result.inTransit).toBe(false);
                    expect(result.payment).toBe(settled);
                });

                it('holds budget when timeout fired and the payment is not listed yet', () => {
                    const result = resolve({
                        payments: [],
                        paymentState: storeState.timedOut()
                    });

                    expect(result).toEqual({ inTransit: true });
                });

                it('holds budget when send is still loading and the payment is not listed yet', () => {
                    const result = resolve({
                        payments: [],
                        paymentState: storeState.stillLoading()
                    });

                    expect(result).toEqual({ inTransit: true });
                });

                it('does not treat an unrelated in-flight payment as this invoice', () => {
                    const result = resolve({
                        payments: [paymentFixtures.otherInvoiceInFlight()],
                        paymentState: storeState.timedOut()
                    });

                    expect(result).toEqual({ inTransit: true });
                });

                it('returns not inTransit when timeout fired and the listed payment failed', () => {
                    const failed = paymentFixtures.failed();
                    const result = resolve({
                        payments: [failed],
                        paymentState: storeState.timedOut()
                    });

                    expect(result.inTransit).toBe(false);
                    expect(result.payment).toBe(failed);
                });

                it('holds budget when lnd lists a failed attempt next to a retry in flight', () => {
                    const retried = paymentFixtures.retriedInFlightHtlc();
                    const result = resolve({
                        payments: [retried],
                        paymentState: storeState.timedOut()
                    });

                    expect(result).toEqual({
                        inTransit: true,
                        payment: retried
                    });
                });

                it('holds budget when a payment listed as failed still has an HTLC in flight', () => {
                    // isListedPaymentFailed matches the FAILED status and
                    // isListedPaymentInTransit the open HTLC, so this only
                    // holds if in transit is checked first
                    const failedWithHtlcOut = new Payment({
                        payment_request: INVOICE_A,
                        payment_hash: HASH_A,
                        status: 'FAILED',
                        failure_reason: 'FAILURE_REASON_NONE',
                        payment_preimage: ZERO_PREIMAGE,
                        htlcs: [{ status: 'FAILED' }, { status: 'IN_FLIGHT' }]
                    });
                    const result = resolve({
                        payments: [failedWithHtlcOut],
                        paymentState: storeState.timedOut()
                    });

                    expect(result).toEqual({
                        inTransit: true,
                        payment: failedWithHtlcOut
                    });
                });

                it('holds budget when CLN lists a pending retry after a failed attempt', () => {
                    const pending = paymentFixtures.pendingCln();
                    const result = resolve({
                        payments: [paymentFixtures.failedCln(), pending],
                        paymentState: storeState.timedOut()
                    });

                    expect(result).toEqual({
                        inTransit: true,
                        payment: pending
                    });
                });

                it('returns not inTransit when CLN lists a failed sendpay', () => {
                    const failed = paymentFixtures.failedCln();
                    const result = resolve({
                        payments: [failed],
                        paymentState: storeState.timedOut()
                    });

                    expect(result.inTransit).toBe(false);
                    expect(result.payment).toBe(failed);
                });
            });

            describe('when the send request was rejected', () => {
                it('holds budget when the node still lists the payment in flight', () => {
                    const inFlight = paymentFixtures.inFlightStatus();
                    const result = resolve({
                        payments: [inFlight],
                        paymentState: storeState.requestRejected()
                    });

                    expect(result).toEqual({
                        inTransit: true,
                        payment: inFlight
                    });
                });

                it('returns settled payment when the list already shows success', () => {
                    const settled = paymentFixtures.settled();
                    const result = resolve({
                        payments: [settled],
                        paymentState: storeState.requestRejected()
                    });

                    expect(result).toEqual({
                        inTransit: false,
                        payment: settled
                    });
                });

                it('returns not inTransit when the listed payment failed', () => {
                    const failed = paymentFixtures.failed();
                    const result = resolve({
                        payments: [failed],
                        paymentState: storeState.requestRejected()
                    });

                    expect(result).toEqual({
                        inTransit: false,
                        payment: failed
                    });
                });

                it('returns not inTransit when the node never listed the payment', () => {
                    const result = resolve({
                        payments: [paymentFixtures.otherInvoiceInFlight()],
                        paymentState: storeState.requestRejected()
                    });

                    expect(result).toEqual({ inTransit: false });
                });
            });

            describe('when the node refused the send', () => {
                it('does not hold budget for a payment the node lists in flight', () => {
                    const result = resolve({
                        payments: [paymentFixtures.inFlightStatus()],
                        paymentState: storeState.refusedByNode()
                    });

                    expect(result).toEqual({ inTransit: false });
                });
            });

            describe('when store shows settled failure (no false positive)', () => {
                it('does not treat a genuine failure as in-transit', () => {
                    const failed = paymentFixtures.failed();
                    const result = resolve({
                        payments: [failed],
                        paymentState: storeState.failed()
                    });

                    expect(result.inTransit).toBe(false);
                    expect(result.payment).toBe(failed);
                });
            });
        });
    });

    describe('NIP-47 transaction field mapping', () => {
        const CREATION_DATE = 1700000000;
        const EXPIRY_SECONDS = 3600;
        const SETTLE_DATE = 1700000500;
        const PREIMAGE = hex64('a');

        /** LND REST returns r_hash and r_preimage base64-encoded */
        const lndInvoice = (overrides: object = {}) => ({
            r_hash: Base64Utils.hexToBase64(HASH_A),
            payment_request: INVOICE_A,
            creation_date: String(CREATION_DATE),
            expiry: String(EXPIRY_SECONDS),
            value: '1000',
            settled: false,
            ...overrides
        });

        describe('connection activity conversion', () => {
            // NIP-47 keeps "failed" for payments and "expired" for invoices
            it.each([
                ['pay_invoice', 'failed', 'outgoing', 'failed'],
                ['make_invoice', 'expired', 'incoming', 'expired']
            ] as const)(
                'lists a %s with status %s as %s %s',
                (type, status, direction, state) => {
                    const activity: ConnectionActivity = {
                        id: INVOICE_A,
                        type,
                        payment_source: 'lightning',
                        status,
                        satAmount: 1000,
                        ...(type === 'make_invoice'
                            ? { invoice: new Invoice(lndInvoice()) }
                            : {})
                    };

                    const tx =
                        NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                            activity
                        );

                    expect(tx.type).toBe(direction);
                    expect(tx.state).toBe(state);
                }
            );

            describe('with a description hash', () => {
                const zapRequest = JSON.stringify({
                    kind: 9734,
                    content: 'Great post',
                    tags: [['relays', 'wss://relay.example.com']]
                });
                const sha256Hex = (text: string) =>
                    createHash('sha256').update(text, 'utf8').digest('hex');
                // an invoice made with the hash of `description`, as lnd
                // lists it
                const hashedActivity = (
                    memo: string | undefined,
                    description: string
                ): ConnectionActivity => ({
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    invoice: new Invoice(
                        lndInvoice({
                            memo,
                            description_hash: Base64Utils.hexToBase64(
                                sha256Hex(description)
                            )
                        })
                    )
                });
                const toTransaction = (activity: ConnectionActivity) =>
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                // Clients check the description against description_hash, so
                // it stays the zap request, not the readable part the app
                // shows
                it('sends the stored description', () => {
                    const activity = hashedActivity(zapRequest, zapRequest);

                    const tx = toTransaction(activity);

                    expect(activity.invoice?.getMemo).toBe('Great post');
                    expect(tx.description).toBe(zapRequest);
                    expect(tx.description_hash).toBe(sha256Hex(zapRequest));
                });

                // Core Lightning keeps the description as description, and
                // the hash comes from the bolt11 in hex
                it('sends the stored description of a Core Lightning invoice', () => {
                    const activity: ConnectionActivity = {
                        id: INVOICE_A,
                        type: 'make_invoice',
                        payment_source: 'lightning',
                        status: 'success',
                        invoice: new Invoice(
                            lndInvoice({
                                description: zapRequest,
                                description_hash: sha256Hex(zapRequest)
                            })
                        )
                    };

                    const tx = toTransaction(activity);

                    expect(activity.invoice?.getMemo).toBe('Great post');
                    expect(tx.description).toBe(zapRequest);
                    expect(tx.description_hash).toBe(sha256Hex(zapRequest));
                });

                it('sends no description when the stored memo was cut', () => {
                    const tx = toTransaction(
                        hashedActivity(zapRequest.slice(0, 40), zapRequest)
                    );

                    expect(tx.description).toBe('');
                    expect(tx.description_hash).toBe(sha256Hex(zapRequest));
                });

                it('sends no description when the memo does not hash to it', () => {
                    const tx = toTransaction(hashedActivity('Coffee', 'Tea'));

                    expect(tx.description).toBe('');
                    expect(tx.description_hash).toBe(sha256Hex('Tea'));
                });

                it('sends no description for an invoice with no memo', () => {
                    const tx = toTransaction(hashedActivity(undefined, ''));

                    expect(tx.description).toBe('');
                    expect(tx.description_hash).toBe(sha256Hex(''));
                });
            });

            it('sends the memo the app shows for an invoice without a description hash', () => {
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    invoice: new Invoice(
                        lndInvoice({ memo: 'Alice:  Coffee%20please' })
                    )
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.description).toBe('Coffee please');
                expect(tx.description_hash).toBe('');
            });

            it('never reports the payment request as a payment hash', () => {
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    invoice: new Invoice(lndInvoice())
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.payment_hash).toBe(HASH_A);
            });

            it('reports the same expiry as lookup_invoice for activity', () => {
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    invoice: new Invoice(lndInvoice())
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.expires_at).toBe(CREATION_DATE + EXPIRY_SECONDS);
            });

            it('reports expires_at in seconds when the activity records expiresAt as a Date', () => {
                const expiresAtSeconds = CREATION_DATE + EXPIRY_SECONDS;
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    invoice: new Invoice(lndInvoice()),
                    expiresAt: new Date(expiresAtSeconds * 1000)
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                // NIP-47 timestamps are unix seconds; a Date turned into a
                // number is milliseconds, which a client reads as a date
                // tens of thousands of years away
                expect(tx.expires_at).toBe(expiresAtSeconds);
                expect(tx.expires_at).toBeLessThan(CREATION_DATE * 2);
            });

            it('reports expires_at in seconds when expiresAt is an ISO string from storage', () => {
                const expiresAtSeconds = CREATION_DATE + EXPIRY_SECONDS;
                const activity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    invoice: new Invoice(lndInvoice()),
                    expiresAt: new Date(expiresAtSeconds * 1000).toISOString()
                } as unknown as ConnectionActivity;

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.expires_at).toBe(expiresAtSeconds);
            });

            it('returns preimage and description_hash for a settled make_invoice activity', () => {
                const DESCRIPTION_HASH = hex64('b');
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    invoice: new Invoice(
                        lndInvoice({
                            settled: true,
                            settle_date: String(SETTLE_DATE),
                            r_preimage: Base64Utils.hexToBase64(PREIMAGE),
                            description_hash: DESCRIPTION_HASH
                        })
                    )
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.state).toBe('settled');
                expect(tx.preimage).toBe(PREIMAGE);
                expect(tx.description_hash).toBe(DESCRIPTION_HASH);
                expect(tx.settled_at).toBe(SETTLE_DATE);
            });

            it('returns preimage from a rehydrated plain-object invoice', () => {
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    invoice: lndInvoice({
                        settled: true,
                        settle_date: String(SETTLE_DATE),
                        r_preimage: Base64Utils.hexToBase64(PREIMAGE)
                    }) as any
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.preimage).toBe(PREIMAGE);
                expect(tx.state).toBe('settled');
            });

            it('prefers activity.preimage over invoice fields', () => {
                const STORED_PREIMAGE = hex64('c');
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'make_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    preimage: STORED_PREIMAGE,
                    invoice: lndInvoice({ settled: true }) as any
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.preimage).toBe(STORED_PREIMAGE);
            });

            it("does not report LND's all-zero preimage for an unsettled pay_invoice activity", () => {
                const activity: ConnectionActivity = {
                    id: INVOICE_A,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'pending',
                    payment: paymentFixtures.inFlightStatus()
                };

                const tx =
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    );

                expect(tx.state).toBe('pending');
                expect(tx.preimage).toBe('');
            });

            describe('fees_paid', () => {
                const payActivity = (
                    overrides: Partial<ConnectionActivity> = {}
                ): ConnectionActivity => ({
                    id: INVOICE_A,
                    type: 'pay_invoice',
                    payment_source: 'lightning',
                    status: 'success',
                    satAmount: 1000,
                    ...overrides
                });
                const feesPaid = (activity: ConnectionActivity) =>
                    NostrConnectUtils.convertConnectionActivityToNip47Transaction(
                        activity
                    ).fees_paid;

                it('converts the stored sat fee to msat', () => {
                    expect(feesPaid(payActivity({ fees_paid: 5 }))).toBe(5000);
                });

                // LNbits pays recorded before its fees were read as
                // positive were stored with a negative fees_paid
                it('reports a stored negative LNbits fee as positive', () => {
                    expect(feesPaid(payActivity({ fees_paid: -5 }))).toBe(5000);
                });

                it('falls back to the payment fee when none is stored', () => {
                    expect(
                        feesPaid(
                            payActivity({
                                payment: new Payment({ fee_sat: '3' })
                            })
                        )
                    ).toBe(3000);
                });

                // 1.005 * 1000 is 1004.999... as a float
                it('keeps every msat of a fractional sat fee', () => {
                    expect(feesPaid(payActivity({ fees_paid: 1.005 }))).toBe(
                        1005
                    );
                    expect(
                        feesPaid(
                            payActivity({
                                payment: new Payment({ fee_msat: '1005' })
                            })
                        )
                    ).toBe(1005);
                });

                it('reports 0 with no stored fee and no payment', () => {
                    expect(feesPaid(payActivity())).toBe(0);
                });
            });
        });
    });

    describe('payment hash normalization', () => {
        // ZEUS's own NWC backend sends payment_hash base64-encoded, while
        // stored hashes are hex — see backends/NostrWalletConnect.ts
        const normalize = (hash?: string) =>
            NostrConnectUtils.normalizePaymentHash(hash);

        it('passes a hex hash through unchanged', () => {
            expect(normalize(HASH_A)).toBe(HASH_A);
        });

        it('decodes a base64 hash to hex', () => {
            expect(normalize(Base64Utils.hexToBase64(HASH_A))).toBe(HASH_A);
        });

        it('returns undefined for a missing or blank hash', () => {
            expect(normalize(undefined)).toBeUndefined();
            expect(normalize('   ')).toBeUndefined();
        });
    });

    describe('findConnectionActivityByLookupRequest', () => {
        const makeInvoiceActivity = (
            overrides: Partial<ConnectionActivity> = {}
        ): ConnectionActivity => ({
            id: INVOICE_A,
            type: 'make_invoice',
            payment_source: 'lightning',
            status: 'success',
            paymentHash: HASH_A,
            satAmount: 1000,
            ...overrides
        });

        it('finds activity by payment hash', async () => {
            const activity = makeInvoiceActivity();

            const found =
                await NostrConnectUtils.findConnectionActivityByLookupRequest(
                    [activity],
                    { payment_hash: HASH_A }
                );

            expect(found).toBe(activity);
        });

        it('finds activity by BOLT11 invoice string', async () => {
            const activity = makeInvoiceActivity();

            const found =
                await NostrConnectUtils.findConnectionActivityByLookupRequest(
                    [activity],
                    { invoice: INVOICE_A }
                );

            expect(found).toBe(activity);
        });

        it('returns undefined when the hash is not in connection activity', async () => {
            const found =
                await NostrConnectUtils.findConnectionActivityByLookupRequest(
                    [makeInvoiceActivity()],
                    { payment_hash: hex64('f') }
                );

            expect(found).toBeUndefined();
        });

        it('finds activity by payment hash decoded from request.invoice', async () => {
            const BOLT11 =
                'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr';
            const BOLT11_HASH =
                '0001020304050607080900010203040506070809000102030405060708090102';
            const activity = makeInvoiceActivity({
                id: 'different-id',
                paymentHash: BOLT11_HASH
            });

            const found =
                await NostrConnectUtils.findConnectionActivityByLookupRequest(
                    [activity],
                    { invoice: BOLT11 }
                );

            expect(found).toBe(activity);
        });

        it('matches invoice-only lookups case-insensitively', async () => {
            const activity = makeInvoiceActivity({ id: INVOICE_A });

            const found =
                await NostrConnectUtils.findConnectionActivityByLookupRequest(
                    [activity],
                    { invoice: INVOICE_A.toUpperCase() }
                );

            expect(found).toBe(activity);
        });
    });

    describe('list_transactions unpaid filter', () => {
        // NIP-47: "unpaid: include unpaid invoices, optional, default false"
        const transaction = (
            state: 'settled' | 'pending' | 'failed' | 'expired',
            type: 'incoming' | 'outgoing',
            createdAt: number
        ) =>
            NostrConnectUtils.createNip47Transaction({
                type,
                state,
                invoice: '',
                payment_hash: '',
                amount: 1000,
                created_at: createdAt
            });

        const settledInvoice = transaction('settled', 'incoming', 400);
        const pendingInvoice = transaction('pending', 'incoming', 300);
        const settledPayment = transaction('settled', 'outgoing', 200);
        const failedPayment = transaction('failed', 'outgoing', 100);
        const all = [
            settledInvoice,
            pendingInvoice,
            settledPayment,
            failedPayment
        ];

        const filter = (request: object) =>
            NostrConnectUtils.filterAndPaginateTransactions(
                all,
                request as never
            );

        // NIP-47's default: only settled transactions
        it('lists only settled transactions by default', () => {
            const { transactions, totalCount } = filter({});

            expect(transactions).toEqual([settledInvoice, settledPayment]);
            expect(totalCount).toBe(2);
        });

        it('lists open and expired invoices, and no unsettled payments, for unpaid_incoming', () => {
            const expiredInvoice = transaction('expired', 'incoming', 250);

            const { transactions } =
                NostrConnectUtils.filterAndPaginateTransactions(
                    [settledInvoice, expiredInvoice, failedPayment],
                    { unpaid_incoming: true } as never
                );

            expect(transactions).toEqual([settledInvoice, expiredInvoice]);
        });

        it('returns only settled transactions when unpaid is false', () => {
            const { transactions } = filter({ unpaid: false });

            expect(transactions).toEqual([settledInvoice, settledPayment]);
        });

        it('includes every state when unpaid is true', () => {
            const { transactions, totalCount } = filter({ unpaid: true });

            expect(transactions).toHaveLength(4);
            expect(totalCount).toBe(4);
        });

        it('hides unsettled incoming invoices when unpaid_incoming is false', () => {
            const { transactions } = filter({ unpaid_incoming: false });

            expect(transactions).toEqual([settledInvoice, settledPayment]);
        });

        it('adds unsettled outgoing payments for unpaid_outgoing', () => {
            const { transactions, totalCount } = filter({
                unpaid_outgoing: true
            });

            expect(transactions).toEqual([
                settledInvoice,
                settledPayment,
                failedPayment
            ]);
            expect(totalCount).toBe(3);
        });

        it('lets the direction flags override unpaid', () => {
            expect(
                filter({ unpaid: false, unpaid_incoming: true }).transactions
            ).toEqual([settledInvoice, pendingInvoice, settledPayment]);
            expect(
                filter({ unpaid: true, unpaid_incoming: false }).transactions
            ).toEqual([settledInvoice, settledPayment, failedPayment]);
        });

        it('treats both direction flags as the settled-only listing when false', () => {
            const { transactions } = filter({
                unpaid_incoming: false,
                unpaid_outgoing: false
            });

            expect(transactions).toEqual([settledInvoice, settledPayment]);
        });

        it('does not drop settled transactions when unpaid is true', () => {
            const { transactions } = filter({ unpaid: true });

            expect(transactions).toContain(settledInvoice);
            expect(transactions).toContain(settledPayment);
        });

        it('still applies the type filter alongside unpaid', () => {
            const { transactions } = filter({
                unpaid: true,
                type: 'outgoing'
            });

            expect(transactions).toEqual([settledPayment, failedPayment]);
        });
    });

    describe('buildSettledPaymentFallback', () => {
        const invoice = 'lnbc210n1fallbackfixture';
        const preimage = hex64('a');
        const paymentHash = hex64('b');

        it('builds a settled lightning Payment from request-side state', () => {
            const payment = NostrConnectUtils.buildSettledPaymentFallback({
                invoice,
                payment_source: 'lightning',
                amountSats: 21000,
                preimage,
                feeSats: '21',
                paymentHash
            });

            expect(payment).toBeInstanceOf(Payment);
            expect(payment).not.toBeInstanceOf(CashuPayment);
            expect(payment.getPaymentRequest).toBe(invoice);
            expect(payment.paymentHash).toBe(paymentHash);
            expect(payment.getPreimage).toBe(preimage);
            expect(payment.getAmount).toBe(21000);
            expect(payment.getFee).toBe('21');
            expect(NostrConnectUtils.isSettledPayment(payment)).toBe(true);
        });

        it('builds a CashuPayment for the cashu source', () => {
            const payment = NostrConnectUtils.buildSettledPaymentFallback({
                invoice,
                payment_source: 'cashu',
                amountSats: 500,
                preimage
            });

            expect(payment).toBeInstanceOf(CashuPayment);
            expect(payment.getPaymentRequest).toBe(invoice);
            expect(payment.getAmount).toBe(500);
        });

        it('constructs without optional fields instead of throwing', () => {
            const payment = NostrConnectUtils.buildSettledPaymentFallback({
                invoice,
                payment_source: 'lightning',
                amountSats: 1000
            });

            expect(payment.getPaymentRequest).toBe(invoice);
            expect(payment.getAmount).toBe(1000);
            expect(payment.getPreimage).toBe('');
            expect(payment.getFee).toBe('0');
            expect(payment.status).toBe('SUCCEEDED');
        });

        it('accepts numeric fees and null preimage', () => {
            const payment = NostrConnectUtils.buildSettledPaymentFallback({
                invoice,
                payment_source: 'lightning',
                amountSats: 1000,
                preimage: null,
                feeSats: 3
            });

            expect(payment.getFee).toBe('3');
            expect(payment.getPreimage).toBe('');
        });
    });

    describe('sign_message permission defaults', () => {
        beforeEach(() => {
            (BackendUtils.supportsMessageSigning as jest.Mock).mockReturnValue(
                true
            );
        });

        it('omits sign_message from the default full-access grant', () => {
            expect(NostrConnectUtils.getFullAccessPermissions()).not.toContain(
                'sign_message'
            );
        });

        it('still advertises sign_message as a supported wallet-service method', () => {
            expect(NostrConnectUtils.getWalletServiceMethods()).toContain(
                'sign_message'
            );
        });

        it('does not advertise sign_message when the backend cannot sign', () => {
            (BackendUtils.supportsMessageSigning as jest.Mock).mockReturnValue(
                false
            );
            expect(NostrConnectUtils.getWalletServiceMethods()).not.toContain(
                'sign_message'
            );
            expect(
                NostrConnectUtils.advertisedConnectionMethods([
                    'get_info',
                    'sign_message'
                ])
            ).toEqual(['get_info']);
        });

        it('keeps Full Access / Read Only selected when sign_message is also granted', () => {
            expect(
                NostrConnectUtils.determinePermissionType(
                    NostrConnectUtils.getFullAccessPermissions()
                )
            ).toBe(PermissionType.FullAccess);
            expect(
                NostrConnectUtils.determinePermissionType([
                    ...NostrConnectUtils.getFullAccessPermissions(),
                    'sign_message'
                ])
            ).toBe(PermissionType.FullAccess);
            expect(
                NostrConnectUtils.determinePermissionType([
                    ...NostrConnectUtils.getReadOnlyPermissions(),
                    'sign_message'
                ])
            ).toBe(PermissionType.ReadOnly);
            expect(
                NostrConnectUtils.determinePermissionType(
                    NostrConnectUtils.getInvoiceOnlyPermissions()
                )
            ).toBe(PermissionType.InvoiceOnly);
            expect(
                NostrConnectUtils.determinePermissionType(['sign_message'])
            ).toBe(PermissionType.Custom);
        });

        it('classifies Invoice Only with sign_message, but not with get_balance', () => {
            expect(
                NostrConnectUtils.determinePermissionType([
                    ...NostrConnectUtils.getInvoiceOnlyPermissions(),
                    'sign_message'
                ])
            ).toBe(PermissionType.InvoiceOnly);
            expect(
                NostrConnectUtils.determinePermissionType([
                    ...NostrConnectUtils.getInvoiceOnlyPermissions(),
                    'get_balance'
                ])
            ).toBe(PermissionType.Custom);
            expect(
                NostrConnectUtils.determinePermissionType([
                    'make_invoice',
                    'lookup_invoice'
                ])
            ).toBe(PermissionType.Custom);
        });

        it('keeps make_invoice out of Read Only and get_balance out of Invoice Only', () => {
            expect(NostrConnectUtils.getReadOnlyPermissions()).not.toContain(
                'make_invoice'
            );
            expect(NostrConnectUtils.getInvoiceOnlyPermissions()).not.toContain(
                'get_balance'
            );
            expect(NostrConnectUtils.getInvoiceOnlyPermissions()).not.toContain(
                'pay_invoice'
            );
            expect(
                NostrConnectUtils.getPermissionsForType(
                    PermissionType.InvoiceOnly,
                    []
                ).permissions
            ).toEqual(NostrConnectUtils.getInvoiceOnlyPermissions());
        });

        it('preserves sign_message when clearing a wallet-access preset', () => {
            expect(
                NostrConnectUtils.withPreservedSignMessage(
                    [],
                    [
                        ...NostrConnectUtils.getFullAccessPermissions(),
                        'sign_message'
                    ]
                )
            ).toEqual(['sign_message']);
            expect(
                NostrConnectUtils.withPreservedSignMessage(
                    [],
                    NostrConnectUtils.getFullAccessPermissions()
                )
            ).toEqual([]);
            expect(
                NostrConnectUtils.determinePermissionType(['sign_message'])
            ).toBe(PermissionType.Custom);
        });

        it('preserves sign_message when switching wallet-access presets', () => {
            expect(
                NostrConnectUtils.getPermissionsForType(
                    PermissionType.FullAccess,
                    ['sign_message']
                ).permissions
            ).toEqual([
                ...NostrConnectUtils.getFullAccessPermissions(),
                'sign_message'
            ]);
            expect(
                NostrConnectUtils.getPermissionsForType(
                    PermissionType.ReadOnly,
                    [
                        ...NostrConnectUtils.getFullAccessPermissions(),
                        'sign_message'
                    ]
                ).permissions
            ).toEqual([
                ...NostrConnectUtils.getReadOnlyPermissions(),
                'sign_message'
            ]);
        });

        it('lists sign_message separately from Custom wallet methods', () => {
            expect(
                NostrConnectUtils.getWalletPermissionOptions().map(
                    (permission) => permission.key
                )
            ).not.toContain('sign_message');
            expect(NostrConnectUtils.getSignMessagePermission().key).toBe(
                'sign_message'
            );
        });

        it('accepts only a non-empty string as a sign_message payload', () => {
            expect(NostrConnectUtils.isValidSignMessage(undefined)).toBe(false);
            expect(NostrConnectUtils.isValidSignMessage('')).toBe(false);
            expect(NostrConnectUtils.isValidSignMessage(1)).toBe(false);
            expect(NostrConnectUtils.isValidSignMessage('challenge')).toBe(
                true
            );
        });
    });

    describe('isPayInvoiceHoldAbandoned', () => {
        const now = Date.parse('2024-06-15T12:00:00Z');
        const baseActivity = (): ConnectionActivity => ({
            id: 'lnbc1hold',
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'pending',
            satAmount: 1000,
            createdAt: new Date(now - 60_000)
        });

        it('abandons after max age with no node listing', () => {
            const activity = baseActivity();
            activity.createdAt = new Date(
                now - NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS - 1000
            );
            expect(
                NostrConnectUtils.isPayInvoiceHoldAbandoned(activity, now)
            ).toBe(true);
        });

        it('keeps a hold whose invoice expired long ago', () => {
            const activity = baseActivity();
            activity.createdAt = new Date(now - 13 * 24 * 60 * 60 * 1000);
            activity.expiresAt = new Date(now - 13 * 24 * 60 * 60 * 1000);
            expect(
                NostrConnectUtils.isPayInvoiceHoldAbandoned(activity, now)
            ).toBe(false);
        });

        it('keeps a hold for the longest HTLC time lock', () => {
            const activity = baseActivity();
            // 2016 blocks at 10 minutes each
            activity.createdAt = new Date(now - 2016 * 10 * 60 * 1000);
            expect(
                NostrConnectUtils.isPayInvoiceHoldAbandoned(activity, now)
            ).toBe(false);
        });

        it('keeps a hold for 21 days', () => {
            const day = 24 * 60 * 60 * 1000;
            const activity = baseActivity();
            activity.createdAt = new Date(now - 21 * day + 60_000);
            expect(
                NostrConnectUtils.isPayInvoiceHoldAbandoned(activity, now)
            ).toBe(false);

            activity.createdAt = new Date(now - 21 * day);
            expect(
                NostrConnectUtils.isPayInvoiceHoldAbandoned(activity, now)
            ).toBe(true);
        });

        // A cashu melt the wallet has not loaded yet may still have settled,
        // so its hold is only released when CashuStore resolves the melt
        it('never abandons a cashu hold by age', () => {
            const activity = baseActivity();
            activity.payment_source = 'cashu';
            activity.createdAt = new Date(
                now - NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS - 1000
            );
            expect(
                NostrConnectUtils.isPayInvoiceHoldAbandoned(activity, now)
            ).toBe(false);
        });

        it('keeps a recent unresolved hold', () => {
            expect(
                NostrConnectUtils.isPayInvoiceHoldAbandoned(baseActivity(), now)
            ).toBe(false);
        });
    });

    describe('canReleasePayInvoiceHold', () => {
        const now = Date.parse('2024-06-15T12:00:00Z');
        const minAge = NostrConnectUtils.PAY_INVOICE_HOLD_RELEASE_MIN_AGE_MS;
        const oldPending = (): ConnectionActivity => ({
            id: 'lnbc1stuck',
            type: 'pay_invoice',
            payment_source: 'lightning',
            status: 'pending',
            satAmount: 1000,
            createdAt: new Date(now - minAge)
        });

        // literal ages, so the one hour is pinned: minAge comes from the
        // constant itself and moves with it
        it('keeps the minimum age at one hour', () => {
            expect(minAge).toBe(60 * 60 * 1000);
        });

        it.each([
            [30, false],
            [59, false],
            [60, true],
            [61, true],
            [24 * 60, true]
        ])(
            'a hold pending for %p minutes can be released: %p',
            (minutes, expected) => {
                const activity = oldPending();
                activity.createdAt = new Date(now - minutes * 60 * 1000);
                expect(
                    NostrConnectUtils.canReleasePayInvoiceHold(activity, now)
                ).toBe(expected);
            }
        );

        it('allows releasing a hold pending for the minimum age', () => {
            expect(
                NostrConnectUtils.canReleasePayInvoiceHold(oldPending(), now)
            ).toBe(true);
        });

        it('does not allow releasing a hold younger than the minimum age', () => {
            const activity = oldPending();
            activity.createdAt = new Date(now - minAge + 1000);
            expect(
                NostrConnectUtils.canReleasePayInvoiceHold(activity, now)
            ).toBe(false);
        });

        it('only allows releasing a pending Lightning pay_invoice hold', () => {
            const cases: Array<Partial<ConnectionActivity>> = [
                { status: 'success' },
                { status: 'failed' },
                { type: 'make_invoice' },
                { payment_source: 'cashu' },
                { isBudgetDebited: true },
                { isHoldReleased: true },
                { createdAt: undefined }
            ];
            for (const change of cases) {
                expect(
                    NostrConnectUtils.canReleasePayInvoiceHold(
                        { ...oldPending(), ...change },
                        now
                    )
                ).toBe(false);
            }
        });

        it('does not allow releasing a hold the node lists in flight', () => {
            const payment = new Payment({
                payment_hash: 'ab'.repeat(32),
                status: 'IN_FLIGHT',
                value_sat: 1000,
                htlcs: [{ status: 'IN_FLIGHT' }]
            });
            expect(NostrConnectUtils.isListedPaymentInTransit(payment)).toBe(
                true
            );
            expect(
                NostrConnectUtils.canReleasePayInvoiceHold(
                    { ...oldPending(), payment },
                    now
                )
            ).toBe(false);
            // a stored plain object, as before the activity screen rebuilds it
            expect(
                NostrConnectUtils.canReleasePayInvoiceHold(
                    { ...oldPending(), payment: { ...payment } as any },
                    now
                )
            ).toBe(false);
        });

        it('allows releasing a hold whose listed payment is not in flight', () => {
            const payment = new Payment({
                payment_hash: 'ab'.repeat(32),
                value_sat: 1000
            });
            expect(NostrConnectUtils.isListedPaymentInTransit(payment)).toBe(
                false
            );
            expect(
                NostrConnectUtils.canReleasePayInvoiceHold(
                    { ...oldPending(), payment },
                    now
                )
            ).toBe(true);
        });
    });

    describe('hasPaymentPermissions', () => {
        it('is true when pay_invoice is granted', () => {
            expect(
                NostrConnectUtils.hasPaymentPermissions([
                    'get_info',
                    'pay_invoice'
                ])
            ).toBe(true);
        });

        it('is false for read-only permissions', () => {
            expect(
                NostrConnectUtils.hasPaymentPermissions(
                    NostrConnectUtils.getReadOnlyPermissions()
                )
            ).toBe(false);
        });

        it('is false for no permissions', () => {
            expect(NostrConnectUtils.hasPaymentPermissions([])).toBe(false);
        });
    });

    describe('getBudgetRenewalIndex', () => {
        it('returns the index of a known renewal key', () => {
            const options = NostrConnectUtils.getBudgetRenewalOptions();
            const last = options.length - 1;
            expect(
                NostrConnectUtils.getBudgetRenewalIndex(options[last].key)
            ).toBe(last);
        });

        it('returns 0 for an unknown key', () => {
            expect(NostrConnectUtils.getBudgetRenewalIndex('fortnightly')).toBe(
                0
            );
        });

        it('returns 0 when no renewal is set', () => {
            expect(NostrConnectUtils.getBudgetRenewalIndex(undefined)).toBe(0);
        });
    });
});

describe('NostrConnectUtils pay_invoice amount resolution', () => {
    const paymentRequest = 'lnbc1zero-amount';

    beforeEach(() => {
        jest.spyOn(NostrConnectUtils, 'decodeInvoiceTags').mockResolvedValue({
            paymentRequest,
            paymentHash: '',
            descriptionHash: '',
            description: '',
            amount: 0,
            expiryTime: 0,
            createdAt: 0,
            isExpired: false,
            network: 'bitcoin'
        });
    });

    afterEach(() => jest.restoreAllMocks());

    it('reports whether the invoice is zero-amount', async () => {
        await expect(
            NostrConnectUtils.resolvePayInvoiceAmount({
                paymentRequest,
                lightningDecodedPayReq: { num_satoshis: '0' },
                requestedAmountMsat: 7_000_000
            })
        ).resolves.toEqual({ amountSats: 7000, zeroAmountInvoice: true });
        await expect(
            NostrConnectUtils.resolvePayInvoiceAmount({
                paymentRequest,
                lightningDecodedPayReq: { num_satoshis: '5000' },
                requestedAmountMsat: 7_000_000
            })
        ).resolves.toEqual({ amountSats: 5000, zeroAmountInvoice: false });
    });

    it('returns the requested sats for an invoice without an amount', async () => {
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                lightningDecodedPayReq: { num_satoshis: '0' },
                requestedAmountMsat: 7_000_000
            })
        ).resolves.toBe(7000);
    });

    it('counts a sub-sat invoice as having an amount', async () => {
        await expect(
            NostrConnectUtils.resolvePayInvoiceAmount({
                paymentRequest,
                lightningDecodedPayReq: { num_satoshis: '0', num_msat: '500' },
                requestedAmountMsat: 7_000_000
            })
        ).resolves.toEqual({ amountSats: 1, zeroAmountInvoice: false });
    });

    it.each([
        ['CLN amount_msat number', { amount_msat: 500 }],
        ['CLN amount_msat string', { amount_msat: '500msat' }]
    ])('counts a sub-sat invoice with the %s shape', async (_n, decoded) => {
        await expect(
            NostrConnectUtils.resolvePayInvoiceAmount({
                paymentRequest,
                lightningDecodedPayReq: decoded,
                requestedAmountMsat: 7_000_000
            })
        ).resolves.toEqual({ amountSats: 1, zeroAmountInvoice: false });
    });

    it('counts a sub-sat amount found only in the BOLT11 tags', async () => {
        (NostrConnectUtils.decodeInvoiceTags as jest.Mock).mockResolvedValue({
            paymentRequest,
            amount: 0,
            amountMsat: 500
        });
        await expect(
            NostrConnectUtils.resolvePayInvoiceAmount({
                paymentRequest,
                lightningDecodedPayReq: {},
                requestedAmountMsat: 7_000_000
            })
        ).resolves.toEqual({ amountSats: 1, zeroAmountInvoice: false });
    });

    it.each([
        ['LND num_msat', { num_satoshis: '1', num_msat: '1999' }],
        [
            'LND num_msat just over a sat',
            { num_satoshis: '1', num_msat: '1001' }
        ],
        ['bolt11 millisatoshis', { satoshis: null, millisatoshis: '1999' }],
        ['CLN amount_msat number', { amount_msat: 1999 }],
        ['CLN amount_msat string', { amount_msat: '1999msat' }]
    ])(
        'counts every started sat of a fractional %s amount',
        async (_n, decoded) => {
            await expect(
                NostrConnectUtils.getPayInvoiceAmountSats({
                    paymentRequest,
                    lightningDecodedPayReq: decoded
                })
            ).resolves.toBe(2);
        }
    );

    it('keeps a whole-sat msat amount as is', async () => {
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                lightningDecodedPayReq: { num_satoshis: '2', num_msat: '2000' }
            })
        ).resolves.toBe(2);
    });

    it('rounds up a fractional amount found only in the BOLT11 tags', async () => {
        (NostrConnectUtils.decodeInvoiceTags as jest.Mock).mockResolvedValue({
            paymentRequest,
            amount: 1,
            amountMsat: 1999
        });
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                lightningDecodedPayReq: {}
            })
        ).resolves.toBe(2);
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                decodedInvoice: {}
            })
        ).resolves.toBe(2);
    });

    it('rounds up a fractional Cashu payreq amount', async () => {
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                decodedInvoice: { getRequestAmount: 1.999 }
            })
        ).resolves.toBe(2);
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                decodedInvoice: { millisatoshis: '1999' }
            })
        ).resolves.toBe(2);
    });

    it('ignores the requested amount when the invoice has one', async () => {
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                lightningDecodedPayReq: { num_satoshis: '5000' },
                requestedAmountMsat: 90_000_000
            })
        ).resolves.toBe(5000);
    });

    it('ignores the requested amount when only the BOLT11 tags carry one', async () => {
        (NostrConnectUtils.decodeInvoiceTags as jest.Mock).mockResolvedValue({
            paymentRequest,
            amount: 1200
        });
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                lightningDecodedPayReq: {},
                requestedAmountMsat: 90_000_000
            })
        ).resolves.toBe(1200);
    });

    it.each([
        ['missing', undefined],
        ['zero', 0],
        ['negative', -1000],
        ['sub-sat', 1500],
        ['NaN', Number.NaN],
        ['Infinity', Number.POSITIVE_INFINITY],
        ['a string', '7000000']
    ])('returns 0 for a %s requested amount', async (_name, requested) => {
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                lightningDecodedPayReq: {},
                requestedAmountMsat: requested as any
            })
        ).resolves.toBe(0);
    });

    it('does not apply the requested amount to Cashu invoices', async () => {
        await expect(
            NostrConnectUtils.getPayInvoiceAmountSats({
                paymentRequest,
                decodedInvoice: {},
                requestedAmountMsat: 7_000_000
            })
        ).resolves.toBe(0);
    });
});

describe('NostrConnectUtils request event checks', () => {
    const NOW = 1_800_000_000;
    const window = NostrConnectUtils.PAY_REQUEST_MAX_CLOCK_DIFFERENCE_SECONDS;

    it('uses a 10 minute window', () => {
        expect(window).toBe(600);
    });

    it('is not expired without an expiration tag', () => {
        expect(NostrConnectUtils.isRequestEventExpired({ tags: [] }, NOW)).toBe(
            false
        );
        expect(NostrConnectUtils.isRequestEventExpired({}, NOW)).toBe(false);
    });

    it('is expired once the expiration time is reached', () => {
        const at = (expiration: string) => ({
            tags: [
                ['p', 'x'],
                ['expiration', expiration]
            ]
        });
        expect(
            NostrConnectUtils.isRequestEventExpired(at(String(NOW + 1)), NOW)
        ).toBe(false);
        expect(
            NostrConnectUtils.isRequestEventExpired(at(String(NOW)), NOW)
        ).toBe(true);
        expect(
            NostrConnectUtils.isRequestEventExpired(at(String(NOW - 1)), NOW)
        ).toBe(true);
    });

    it('treats an expiration that is not a number as expired', () => {
        expect(
            NostrConnectUtils.isRequestEventExpired(
                { tags: [['expiration', 'soon']] },
                NOW
            )
        ).toBe(true);
        expect(
            NostrConnectUtils.isRequestEventExpired(
                { tags: [['expiration']] },
                NOW
            )
        ).toBe(true);
    });

    it('is recent within the window either way', () => {
        for (const createdAt of [NOW, NOW - window, NOW + window]) {
            expect(
                NostrConnectUtils.isRequestEventRecent(
                    { created_at: createdAt },
                    NOW
                )
            ).toBe(true);
        }
    });

    it('is not recent outside the window or without created_at', () => {
        for (const event of [
            { created_at: NOW - window - 1 },
            { created_at: NOW + window + 1 },
            { created_at: undefined },
            { created_at: NaN }
        ]) {
            expect(NostrConnectUtils.isRequestEventRecent(event, NOW)).toBe(
                false
            );
        }
    });
});

const INVOICE_NOT_FOUND =
    'stores.NostrWalletConnectStore.error.invoiceNotFound';
const LNDHUB_NOT_IN_LIST = 'backends.LndHub.invoiceNotInList';

describe('isInvoiceNotFoundError', () => {
    it.each([
        ['lnd, unknown hash', new Error('unable to locate invoice')],
        [
            'lnd, node that never created an invoice',
            new Error('there are no existing invoices')
        ],
        [
            'the error CLNRest and LdkNode throw',
            invoiceNotFoundError(INVOICE_NOT_FOUND)
        ],
        ['an error given as a string', 'Unable to locate invoice']
    ])('matches %s', (_name, error) => {
        expect(isInvoiceNotFoundError(error)).toBe(true);
    });

    it.each([
        ['a transport error', new Error('Network request failed')],
        ['a timeout', new Error('Request timed out')],
        [
            'an error with another code (a native rejection)',
            Object.assign(new Error('Network request failed'), {
                code: 'error'
            })
        ],
        ['an unrelated not found', new Error('route not found')],
        ['LndHub, hash missing from its list', new Error(LNDHUB_NOT_IN_LIST)],
        // the text is translated, so it is not what marks the error: another
        // message that contains it (es: "Factura no encontrada en la lista
        // que devolvió LndHub") is not the answer
        ['the not-found text without the code', new Error(INVOICE_NOT_FOUND)],
        [
            'English not-found text without the code',
            new Error('Invoice not found in the list LndHub returned')
        ],
        [
            'a translation that contains the not-found text',
            new Error(`${INVOICE_NOT_FOUND} in the list LndHub returned`)
        ],
        ['nothing', undefined]
    ])('does not match %s', (_name, error) => {
        expect(isInvoiceNotFoundError(error)).toBe(false);
    });
});

describe('NostrConnectUtils.lookupInvoicePaidFromNode', () => {
    const rHash = hex64('a');

    beforeEach(() => {
        (BackendUtils.lookupInvoice as jest.Mock).mockReset();
    });

    it('returns true when the node reports the invoice settled', async () => {
        (BackendUtils.lookupInvoice as jest.Mock).mockResolvedValue({
            state: 'SETTLED',
            settled: true
        });
        await expect(
            NostrConnectUtils.lookupInvoicePaidFromNode({ rHash })
        ).resolves.toBe(true);
    });

    it('returns false when the node reports the invoice open', async () => {
        (BackendUtils.lookupInvoice as jest.Mock).mockResolvedValue({
            state: 'OPEN',
            settled: false
        });
        await expect(
            NostrConnectUtils.lookupInvoicePaidFromNode({ rHash })
        ).resolves.toBe(false);
    });

    it('returns undefined when the lookup fails', async () => {
        (BackendUtils.lookupInvoice as jest.Mock).mockRejectedValue(
            new Error('Tor down')
        );
        await expect(
            NostrConnectUtils.lookupInvoicePaidFromNode({ rHash })
        ).resolves.toBeUndefined();
    });

    it('returns undefined when there is no hash to look up', async () => {
        await expect(
            NostrConnectUtils.lookupInvoicePaidFromNode({})
        ).resolves.toBeUndefined();
        expect(BackendUtils.lookupInvoice).not.toHaveBeenCalled();
    });

    it.each([
        ['lnd', new Error('unable to locate invoice')],
        ['CLNRest and LdkNode', invoiceNotFoundError(INVOICE_NOT_FOUND)]
    ])(
        'returns false when the node has no such invoice (%s)',
        async (_backend, error) => {
            (BackendUtils.lookupInvoice as jest.Mock).mockRejectedValue(error);
            await expect(
                NostrConnectUtils.lookupInvoicePaidFromNode({ rHash })
            ).resolves.toBe(false);
        }
    );

    it('returns undefined when the hash is missing from the LndHub list', async () => {
        (BackendUtils.lookupInvoice as jest.Mock).mockRejectedValue(
            new Error(LNDHUB_NOT_IN_LIST)
        );
        await expect(
            NostrConnectUtils.lookupInvoicePaidFromNode({ rHash })
        ).resolves.toBeUndefined();
    });

    it('returns undefined for an error that is not a not-found answer', async () => {
        (BackendUtils.lookupInvoice as jest.Mock).mockRejectedValue(
            new Error('Network request failed')
        );
        await expect(
            NostrConnectUtils.lookupInvoicePaidFromNode({ rHash })
        ).resolves.toBeUndefined();
    });

    it('returns undefined when the node answers with something that is not an invoice', async () => {
        for (const answer of [undefined, null, 'ok', 42]) {
            (BackendUtils.lookupInvoice as jest.Mock).mockResolvedValue(answer);
            await expect(
                NostrConnectUtils.lookupInvoicePaidFromNode({ rHash })
            ).resolves.toBeUndefined();
        }
    });

    describe('for a payment request', () => {
        afterEach(() => jest.restoreAllMocks());

        it('looks up the payment hash decoded from a BOLT11 invoice', async () => {
            const decoded = jest
                .spyOn(NostrConnectUtils, 'decodeInvoiceTags')
                .mockResolvedValue({ paymentHash: hex64('b') } as any);
            (BackendUtils.lookupInvoice as jest.Mock).mockResolvedValue({
                state: 'OPEN',
                settled: false
            });

            await expect(
                NostrConnectUtils.lookupInvoicePaidFromNode({
                    paymentRequest: ' LNBC1invoice ',
                    // the hash of the request wins over rHash
                    rHash
                })
            ).resolves.toBe(false);

            expect(decoded).toHaveBeenCalledWith('LNBC1invoice');
            expect(BackendUtils.lookupInvoice).toHaveBeenCalledWith({
                r_hash: hex64('b')
            });
        });

        it('returns undefined without a lookup when the invoice does not decode', async () => {
            jest.spyOn(
                NostrConnectUtils,
                'decodeInvoiceTags'
            ).mockRejectedValue(new Error('bad invoice'));

            await expect(
                NostrConnectUtils.lookupInvoicePaidFromNode({
                    paymentRequest: 'lnbc1broken',
                    rHash
                })
            ).resolves.toBeUndefined();
            expect(BackendUtils.lookupInvoice).not.toHaveBeenCalled();
        });
    });
});

describe('NostrConnectUtils request mark', () => {
    const NOW = 1_800_000_000;
    const window = NostrConnectUtils.REQUEST_REPLAY_WINDOW_SECONDS;

    it('uses a 10 minute window', () => {
        expect(window).toBe(600);
    });

    it('has no floor without a mark', () => {
        expect(NostrConnectUtils.requestMarkFloor(undefined, NOW)).toBe(
            undefined
        );
        expect(NostrConnectUtils.requestMarkFloor(NaN, NOW)).toBe(undefined);
    });

    it('puts the floor a window behind the mark', () => {
        expect(NostrConnectUtils.requestMarkFloor(NOW - 100, NOW)).toBe(
            NOW - 100 - window
        );
    });

    it('counts a mark in the future as now, so a clock set back does not lock requests out', () => {
        expect(NostrConnectUtils.requestMarkFloor(NOW + 86_400, NOW)).toBe(
            NOW - window
        );
    });

    it('holds nothing behind a missing mark', () => {
        expect(
            NostrConnectUtils.isRequestEventBehindMark(
                { created_at: 1 },
                undefined,
                NOW
            )
        ).toBe(false);
    });

    it('is behind the mark only when older than the window', () => {
        const mark = NOW - 60;
        const behind = (createdAt: number) =>
            NostrConnectUtils.isRequestEventBehindMark(
                { created_at: createdAt },
                mark,
                NOW
            );
        expect(behind(mark - window)).toBe(false);
        expect(behind(mark - window - 1)).toBe(true);
        expect(behind(mark)).toBe(false);
        expect(behind(NOW + 30)).toBe(false);
    });

    it('is behind a mark without a created_at', () => {
        for (const event of [{}, { created_at: NaN }]) {
            expect(
                NostrConnectUtils.isRequestEventBehindMark(event, NOW, NOW)
            ).toBe(true);
        }
    });
});
