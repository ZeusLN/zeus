import { Platform } from 'react-native';
import { Notifications } from 'react-native-notifications';
import { Relay, generateSecretKey, getPublicKey } from 'nostr-tools';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { sha256 } from '@noble/hashes/sha2.js';
import {
    Nip47NotificationType,
    Nip47Method,
    Nip47Transaction,
    Nip47ListTransactionsRequest,
    Nip47LookupInvoiceRequest,
    Nip47MakeInvoiceRequest
} from '@getalby/sdk';

import {
    BudgetRenewalType,
    PermissionType,
    TimeUnit,
    ConnectionActivity,
    ExpiryPreset
} from '../models/NWCConnection';
import Invoice from '../models/Invoice';
import Payment from '../models/Payment';
import CashuPayment from '../models/CashuPayment';
import CashuInvoice from '../models/CashuInvoice';
import { lnrpc } from '../proto/lightning';

import Base64Utils from './Base64Utils';
import { sha256StringToHex } from './HashingUtils';
import { FAILURE_REASON_LOCALE_KEYS } from './ErrorUtils';
import { localeString } from './LocaleUtils';
import {
    isCompleteInvoiceListMiss,
    isInvoiceNotFoundError
} from './PaymentLookupUtils';
import dateTimeUtils from './DateTimeUtils';
import Bolt11Utils from './Bolt11Utils';
import BackendUtils from './BackendUtils';
import { millisatsToSats, satsToMillisats } from './AmountUtils';
import { numberWithCommas } from './UnitsUtils';

export interface PermissionOption {
    key: PermissionType;
    title: string;
    description: string;
}

export interface IndividualPermissionOption {
    key: Nip47Method;
    title: string;
    description: string;
}

export interface BudgetRenewalOption {
    key: BudgetRenewalType;
    title: string;
}

const DAY_MS = 24 * 60 * 60 * 1000;

const PRESET_INDEX = {
    FIRST: 0,
    SECOND: 1,
    THIRD: 2,
    NEVER: 3,
    CUSTOM: 4
} as const;

const NWC_TRAY_NOTIFICATION_KEYS = {
    outgoingTitle:
        'stores.NostrWalletConnectStore.paymentSentNotificationTitle',
    outgoingBody: 'stores.NostrWalletConnectStore.paymentSentNotificationBody',
    outgoingFailedTitle:
        'stores.NostrWalletConnectStore.paymentFailedNotificationTitle',
    outgoingFailedBody:
        'stores.NostrWalletConnectStore.paymentFailedNotificationBody',
    invoiceReadyTitle:
        'stores.NostrWalletConnectStore.invoiceCreatedNotificationTitle',
    invoiceReadyBody:
        'stores.NostrWalletConnectStore.invoiceCreatedNotificationBody',
    invoiceReadyBodyWithDescription:
        'stores.NostrWalletConnectStore.invoiceCreatedNotificationBodyWithDescription'
} as const;

export const NWC_ACTIVITY_NOTIF_KEYS = {
    action: 'zeusNwcAction',
    connectionId: 'zeusNwcConnectionId',
    failedActivityId: 'zeusNwcFailedActivityId',
    openActivity: 'connection_activity'
} as const;

export type NwcActivityNotif = {
    connectionId: string;
    failedActivityId?: string;
};

function nonEmptyString(value: unknown): string | undefined {
    return typeof value === 'string' && value.length > 0 ? value : undefined;
}
export function parseNwcActivityNotif(
    payload: unknown
): NwcActivityNotif | null {
    if (!payload || typeof payload !== 'object') return null;

    const p = payload as Record<string, unknown>;
    const k = NWC_ACTIVITY_NOTIF_KEYS;

    if (p[k.action] !== k.openActivity) return null;

    const connectionId = nonEmptyString(p[k.connectionId]);
    if (!connectionId) return null;

    const failedActivityId = nonEmptyString(p[k.failedActivityId]);
    return failedActivityId
        ? { connectionId, failedActivityId }
        : { connectionId };
}

export const DEFAULT_INVOICE_EXPIRY_SECONDS = 3600;

export enum Nip47ErrorCode {
    INTERNAL_ERROR = 'INTERNAL_ERROR',
    RATE_LIMITED = 'RATE_LIMITED',
    INVALID_INVOICE = 'INVALID_INVOICE',
    FAILED_TO_PAY_INVOICE = 'FAILED_TO_PAY_INVOICE',
    FAILED_TO_CREATE_INVOICE = 'FAILED_TO_CREATE_INVOICE',
    NOT_FOUND = 'NOT_FOUND',
    /** NIP-47: the command is not known or is intentionally not implemented. */
    NOT_IMPLEMENTED = 'NOT_IMPLEMENTED',
    /** NIP-47: pubkey has no wallet connected (e.g. unknown connection). */
    UNAUTHORIZED = 'UNAUTHORIZED',
    INSUFFICIENT_BALANCE = 'INSUFFICIENT_BALANCE',
    INVOICE_EXPIRED = 'INVOICE_EXPIRED',
    /** NIP-47: pubkey not allowed for this operation (e.g. connection expired). */
    RESTRICTED = 'RESTRICTED',
    /** NIP-47: other / invalid request payload (e.g. empty sign_message). */
    OTHER = 'OTHER'
}

export interface WalletConfigFields {
    implementation?: string;
    host?: string;
    port?: string;
    url?: string;
    lndhubUrl?: string;
    username?: string;
    password?: string;
    pairingPhrase?: string;
    nostrWalletConnectUrl?: string;
    lndDir?: string;
    ldkNodeDir?: string;
}

export default class NostrConnectUtils {
    /**
     * Identifies a wallet config by the fields that select its node or
     * account, so NWC connections can be matched to a config that is not
     * the current wallet (the config does not store the node pubkey).
     * Hashed because the fields include LNC pairing phrases and LndHub
     * passwords. Applies the same default node dirs as SettingsStore and
     * getNodeDir. Returns undefined when the config has none of these
     * fields.
     */
    static getWalletConfigId(node?: WalletConfigFields): string | undefined {
        if (!node) return undefined;
        const implementation = node.implementation || 'lnd';
        let fields: Array<string | undefined>;
        switch (implementation) {
            case 'embedded-lnd':
                fields = [node.lndDir || 'lnd'];
                break;
            case 'ldk-node':
                fields = [node.ldkNodeDir || 'ldk'];
                break;
            case 'lndhub':
                // On LNbits every wallet logs in as "admin" (or "invoice")
                // and the password, the wallet's API key, selects the
                // wallet.
                fields = [
                    node.lndhubUrl,
                    node.username && node.password
                        ? bytesToHex(
                              sha256(
                                  utf8ToBytes(
                                      `${node.username}:${node.password}`
                                  )
                              )
                          )
                        : node.username
                ];
                break;
            case 'lightning-node-connect':
                fields = [node.pairingPhrase];
                break;
            case 'nostr-wallet-connect':
                fields = [node.nostrWalletConnectUrl];
                break;
            default:
                fields = [node.host, node.port, node.url];
        }
        if (!fields.some(Boolean)) return undefined;
        return bytesToHex(
            sha256(
                utf8ToBytes(
                    JSON.stringify([
                        implementation,
                        ...fields.map((field) => field || '')
                    ])
                )
            )
        );
    }

    static getNotifications(): Nip47NotificationType[] {
        // Only types we actually publish
        return ['payment_received', 'payment_sent'];
    }

    /**
     * The custom expiry units. These are the values stored and compared;
     * show TIME_UNIT_LABEL_KEYS translated in their place.
     */
    static readonly TIME_UNITS: TimeUnit[] = [
        'Hours',
        'Days',
        'Weeks',
        'Months',
        'Years'
    ];

    static readonly TIME_UNIT_LABEL_KEYS: Record<TimeUnit, string> = {
        Hours: 'time.hours',
        Days: 'time.days',
        Weeks: 'time.weeks',
        Months: 'time.months',
        Years: 'time.years'
    };

    /**
     * A stored custom expiry unit as a TimeUnit. Connections saved before
     * the units were fixed stored the unit's label in the app's language at
     * the time (e.g. "Stunden"), so a label in the current language is
     * matched too. Anything else counts as Days, as before.
     */
    static normalizeTimeUnit(unit?: string): TimeUnit {
        if (!unit) return 'Days';
        const lower = unit.toLowerCase();
        const found = NostrConnectUtils.TIME_UNITS.find(
            (timeUnit) =>
                timeUnit.toLowerCase() === lower ||
                localeString(
                    NostrConnectUtils.TIME_UNIT_LABEL_KEYS[timeUnit]
                ).toLowerCase() === lower
        );
        return found || 'Days';
    }
    static getAvailablePermissions(): IndividualPermissionOption[] {
        return [
            {
                key: 'get_info',
                title: localeString(
                    'views.Settings.NostrWalletConnect.permissions.getInfo'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.getInfoDescription'
                )
            },
            {
                key: 'get_balance',
                title: localeString(
                    'views.Settings.NostrWalletConnect.permissions.getBalance'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.getBalanceDescription'
                )
            },
            {
                key: 'pay_invoice',
                title: localeString(
                    'views.Settings.NostrWalletConnect.permissions.payInvoice'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.payInvoiceDescription'
                )
            },
            {
                key: 'make_invoice',
                title: localeString(
                    'views.Settings.NostrWalletConnect.permissions.makeInvoice'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.makeInvoiceDescription'
                )
            },
            {
                key: 'lookup_invoice',
                title: localeString(
                    'views.Settings.NostrWalletConnect.permissions.lookupInvoice'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.lookupInvoiceDescription'
                )
            },
            {
                key: 'list_transactions',
                title: localeString(
                    'views.Settings.NostrWalletConnect.permissions.listTransactions'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.listTransactionsDescription'
                )
            },
            {
                key: 'sign_message',
                title: localeString('views.Settings.signMessage.button'),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.signMessageDescription'
                )
            }
        ];
    }

    static getBudgetRenewalOptions(): BudgetRenewalOption[] {
        return [
            {
                key: BudgetRenewalType.Never,
                title: localeString('models.Invoice.never')
            },
            {
                key: BudgetRenewalType.Daily,
                title: localeString(
                    'views.Settings.NostrWalletConnect.budgetRenewal.daily'
                )
            },
            {
                key: BudgetRenewalType.Weekly,
                title: localeString(
                    'views.Settings.NostrWalletConnect.budgetRenewal.weekly'
                )
            },
            {
                key: BudgetRenewalType.Monthly,
                title: localeString(
                    'views.Settings.NostrWalletConnect.budgetRenewal.monthly'
                )
            },
            {
                key: BudgetRenewalType.Yearly,
                title: localeString(
                    'views.Settings.NostrWalletConnect.budgetRenewal.yearly'
                )
            }
        ];
    }

    static getPermissionTypes(): PermissionOption[] {
        return [
            {
                key: PermissionType.FullAccess,
                title: localeString(
                    'views.Settings.NostrWalletConnect.walletAccess'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.walletAccessDescription'
                )
            },
            {
                key: PermissionType.ReadOnly,
                title: localeString(
                    'views.Settings.NostrWalletConnect.readOnly'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.readOnlyDescription'
                )
            },
            {
                key: PermissionType.InvoiceOnly,
                title: localeString(
                    'views.Settings.NostrWalletConnect.invoiceOnly'
                ),
                description: localeString(
                    'views.Settings.NostrWalletConnect.invoiceOnlyDescription'
                )
            },
            {
                key: PermissionType.Custom,
                title: localeString('views.Settings.NostrWalletConnect.custom'),
                description: localeString(
                    'views.Settings.NostrWalletConnect.customDescription'
                )
            }
        ];
    }

    static getExpiryPresetButtons(): string[] {
        return [
            localeString('time.1W'),
            localeString('time.1mo'),
            localeString('time.12mo'),
            localeString('models.Invoice.never'),
            localeString('general.custom')
        ];
    }

    // The expiry presets in the order of their buttons (PRESET_INDEX)
    static readonly EXPIRY_PRESETS: ExpiryPreset[] = [
        'week',
        'month',
        'year',
        'never',
        'custom'
    ];

    /**
     * The expiry option a connection was saved with, as stored in
     * expiryPreset. Connections saved before it was stored get it from their
     * data: no expiry is Never, a stored custom value is Custom, and a span
     * from createdAt that is a preset's (within EXPIRY_PRESET_MATCH_MS) is
     * that preset. Returns undefined when it cannot be told, for example an
     * expiry picked with a preset on a later day than the connection was
     * created; the stored date is then kept as it is.
     */
    static resolveExpiryPreset({
        expiresAt,
        createdAt,
        expiryPreset,
        customExpiryValue,
        customExpiryUnit
    }: {
        expiresAt?: Date;
        createdAt?: Date;
        expiryPreset?: ExpiryPreset;
        customExpiryValue?: number;
        customExpiryUnit?: TimeUnit;
    }): ExpiryPreset | undefined {
        const hasCustomExpiry = !!customExpiryValue && !!customExpiryUnit;
        if (!expiresAt) return 'never';
        if (expiryPreset === 'custom') {
            return hasCustomExpiry ? 'custom' : undefined;
        }
        if (
            expiryPreset &&
            expiryPreset !== 'never' &&
            NostrConnectUtils.EXPIRY_PRESETS.includes(expiryPreset)
        ) {
            return expiryPreset;
        }
        if (hasCustomExpiry) return 'custom';
        if (!createdAt) return undefined;

        const spanMs =
            new Date(expiresAt).getTime() - new Date(createdAt).getTime();
        const presetSpans: Array<[ExpiryPreset, number]> = [
            ['week', 7 * DAY_MS],
            ['month', 30 * DAY_MS],
            ['year', 365 * DAY_MS]
        ];
        const match = presetSpans.find(
            ([, presetMs]) =>
                Math.abs(spanMs - presetMs) <=
                NostrConnectUtils.EXPIRY_PRESET_MATCH_MS
        );
        return match?.[0];
    }

    // How far a stored span may be from a preset's and still count as that
    // preset: the expiry is computed when the preset is picked, createdAt
    // when the connection is saved
    static readonly EXPIRY_PRESET_MATCH_MS = 60 * 60 * 1000;

    static getExpiryDateFromPreset(
        presetIndex: number,
        customExpiryValue?: number,
        customExpiryUnit?: TimeUnit
    ): Date | undefined {
        const now = new Date();
        switch (presetIndex) {
            case PRESET_INDEX.FIRST:
                return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
            case PRESET_INDEX.SECOND:
                return new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000);
            case PRESET_INDEX.THIRD:
                return new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
            case PRESET_INDEX.NEVER:
                return undefined;
            case PRESET_INDEX.CUSTOM:
                if (customExpiryValue && customExpiryUnit) {
                    return NostrConnectUtils.calculateCustomExpiryDate(
                        customExpiryValue,
                        customExpiryUnit
                    );
                }
                return new Date(now.getTime() + 365 * 24 * 60 * 60 * 1000);
            default:
                return new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
        }
    }

    static calculateCustomExpiryDate(value: number, unit: TimeUnit): Date {
        const now = new Date();
        const HOUR_MS = 60 * 60 * 1000;
        switch (NostrConnectUtils.normalizeTimeUnit(unit)) {
            case 'Hours':
                return new Date(now.getTime() + value * HOUR_MS);
            case 'Weeks':
                return new Date(now.getTime() + value * 7 * 24 * HOUR_MS);
            case 'Months': {
                const date = new Date(now);
                date.setMonth(date.getMonth() + value);
                return date;
            }
            case 'Years': {
                const date = new Date(now);
                date.setFullYear(date.getFullYear() + value);
                return date;
            }
            default:
                return new Date(now.getTime() + value * 24 * HOUR_MS);
        }
    }

    /**
     * Methods this wallet service implements (NIP-47 info event).
     * Includes `sign_message`; that method is not part of the default grant.
     */
    static getWalletServiceMethods(): Nip47Method[] {
        const methods: Nip47Method[] = [
            ...NostrConnectUtils.getFullAccessPermissions()
        ];
        if (BackendUtils.supportsMessageSigning()) {
            methods.push('sign_message');
        }
        return methods;
    }

    /**
     * Methods this connection should advertise on get_info.
     * Drops `sign_message` when the active backend cannot sign, so
     * advertised methods match the registered handlers.
     */
    static advertisedConnectionMethods(
        permissions: Nip47Method[] = []
    ): Nip47Method[] {
        if (BackendUtils.supportsMessageSigning()) {
            return permissions;
        }
        return NostrConnectUtils.withoutSignMessage(permissions);
    }

    /**
     * Default wallet-access grant. Omits `sign_message`: that signs
     * arbitrary text with the Lightning node identity key and must be
     * opted into per connection, on top of a preset.
     */
    static getFullAccessPermissions(): Nip47Method[] {
        return [
            'get_info',
            'get_balance',
            'pay_invoice',
            'make_invoice',
            'lookup_invoice',
            'list_transactions'
        ];
    }

    static isValidSignMessage(message: unknown): message is string {
        return typeof message === 'string' && message.length > 0;
    }

    static getReadOnlyPermissions(): Nip47Method[] {
        return [
            'get_info',
            'get_balance',
            'lookup_invoice',
            'list_transactions'
        ];
    }

    /**
     * Receive-only grant (cf. LND's invoice macaroon): can create and look up
     * invoices but cannot read the wallet balance or pay.
     */
    static getInvoiceOnlyPermissions(): Nip47Method[] {
        return [
            'get_info',
            'make_invoice',
            'lookup_invoice',
            'list_transactions'
        ];
    }

    /** Wallet methods shown under Custom. Sign Message is a separate opt-in. */
    static getWalletPermissionOptions(): IndividualPermissionOption[] {
        return NostrConnectUtils.getAvailablePermissions().filter(
            (permission) => permission.key !== 'sign_message'
        );
    }

    static getSignMessagePermission(): IndividualPermissionOption {
        return (
            NostrConnectUtils.getAvailablePermissions().find(
                (permission) => permission.key === 'sign_message'
            ) || {
                key: 'sign_message',
                title: localeString('views.Settings.signMessage.button'),
                description: localeString(
                    'views.Settings.NostrWalletConnect.permissions.signMessageDescription'
                )
            }
        );
    }

    static withoutSignMessage(permissions: Nip47Method[]): Nip47Method[] {
        return permissions.filter(
            (permission) => permission !== 'sign_message'
        );
    }

    static withPreservedSignMessage(
        base: Nip47Method[],
        current: Nip47Method[] = []
    ): Nip47Method[] {
        return current.includes('sign_message')
            ? [...base, 'sign_message']
            : base;
    }

    static samePermissionSet(a: Nip47Method[], b: Nip47Method[]): boolean {
        if (a.length !== b.length) return false;
        const sortedA = a.slice().sort();
        const sortedB = b.slice().sort();
        return sortedA.every(
            (permission, index) => permission === sortedB[index]
        );
    }

    /**
     * What a permission lets an app do, in full, for explaining it to the
     * user. Balance and payments read differently when the connection has
     * a budget: the app then sees and spends only what the budget has left.
     */
    static getPermissionDetail(
        permission: Nip47Method,
        { hasBudget }: { hasBudget: boolean }
    ): string {
        switch (permission) {
            case 'get_info':
                return localeString(
                    'views.Settings.NostrWalletConnect.permissions.getInfoDetail'
                );
            case 'get_balance':
                return hasBudget
                    ? localeString(
                          'views.Settings.NostrWalletConnect.permissions.getBalanceDetailBudget'
                      )
                    : localeString(
                          'views.Settings.NostrWalletConnect.permissions.getBalanceDetail'
                      );
            case 'pay_invoice':
                return hasBudget
                    ? localeString(
                          'views.Settings.NostrWalletConnect.permissions.payInvoiceDetailBudget'
                      )
                    : localeString(
                          'views.Settings.NostrWalletConnect.permissions.payInvoiceDetail'
                      );
            case 'make_invoice':
                return localeString(
                    'views.Settings.NostrWalletConnect.permissions.makeInvoiceDetail'
                );
            case 'lookup_invoice':
                return localeString(
                    'views.Settings.NostrWalletConnect.permissions.lookupInvoiceDetail'
                );
            case 'list_transactions':
                return localeString(
                    'views.Settings.NostrWalletConnect.permissions.listTransactionsDetail'
                );
            case 'sign_message':
                return localeString(
                    'views.Settings.NostrWalletConnect.permissions.signMessageDetail'
                );
            default:
                return NostrConnectUtils.getPermissionShortDescription(
                    permission
                );
        }
    }

    static getPermissionShortDescription(permission: Nip47Method): string {
        const descriptions: { [key: string]: string } = {
            get_info: localeString(
                'views.Settings.NostrWalletConnect.permissions.getInfoShort'
            ),
            get_balance: localeString(
                'views.Settings.NostrWalletConnect.permissions.getBalanceShort'
            ),
            pay_invoice: localeString(
                'views.Settings.NostrWalletConnect.permissions.payInvoiceShort'
            ),
            make_invoice: localeString(
                'views.Settings.NostrWalletConnect.permissions.makeInvoiceShort'
            ),
            lookup_invoice: localeString(
                'views.Settings.NostrWalletConnect.permissions.lookupInvoiceShort'
            ),
            list_transactions: localeString(
                'views.Settings.NostrWalletConnect.permissions.listTransactionsShort'
            ),
            sign_message: localeString(
                'views.Settings.NostrWalletConnect.permissions.signMessageShort'
            )
        };
        return descriptions[permission] || permission.replace(/_/g, ' ');
    }

    static getPermissionsForType(
        permissionType: PermissionType,
        currentPermissions: Nip47Method[] = []
    ): { permissions: Nip47Method[] } {
        switch (permissionType) {
            case PermissionType.FullAccess:
                return {
                    permissions: NostrConnectUtils.withPreservedSignMessage(
                        NostrConnectUtils.getFullAccessPermissions(),
                        currentPermissions
                    )
                };
            case PermissionType.ReadOnly:
                return {
                    permissions: NostrConnectUtils.withPreservedSignMessage(
                        NostrConnectUtils.getReadOnlyPermissions(),
                        currentPermissions
                    )
                };
            case PermissionType.InvoiceOnly:
                return {
                    permissions: NostrConnectUtils.withPreservedSignMessage(
                        NostrConnectUtils.getInvoiceOnlyPermissions(),
                        currentPermissions
                    )
                };
            case PermissionType.Custom:
                return {
                    permissions: currentPermissions
                };
            default:
                return {
                    permissions: []
                };
        }
    }

    static determinePermissionType(permissions: Nip47Method[]): PermissionType {
        const walletPermissions =
            NostrConnectUtils.withoutSignMessage(permissions);
        if (
            NostrConnectUtils.samePermissionSet(
                walletPermissions,
                NostrConnectUtils.getFullAccessPermissions()
            )
        ) {
            return PermissionType.FullAccess;
        }
        if (
            NostrConnectUtils.samePermissionSet(
                walletPermissions,
                NostrConnectUtils.getReadOnlyPermissions()
            )
        ) {
            return PermissionType.ReadOnly;
        }
        if (
            NostrConnectUtils.samePermissionSet(
                walletPermissions,
                NostrConnectUtils.getInvoiceOnlyPermissions()
            )
        ) {
            return PermissionType.InvoiceOnly;
        }
        return PermissionType.Custom;
    }

    /** True when `pay_invoice` is among granted methods (budget / payment UI applies). */
    static hasPaymentPermissions(permissions: Nip47Method[]): boolean {
        return permissions.includes('pay_invoice');
    }

    /**
     * Recomputes connection expiry from now when regenerating a connection
     * (new secret, same settings): the option the connection was saved with
     * (resolveExpiryPreset) restarts from the current time, a custom one with
     * its stored value and unit. When the option cannot be told, the span
     * from createdAt to the stored expiry restarts instead, at least a day.
     */
    static refreshExpiryForRegenerate({
        expiresAt,
        createdAt,
        expiryPreset,
        customExpiryValue,
        customExpiryUnit
    }: {
        expiresAt?: Date;
        createdAt: Date;
        expiryPreset?: ExpiryPreset;
        customExpiryValue?: number;
        customExpiryUnit?: TimeUnit;
    }): {
        expiresAt?: Date;
        customExpiryValue?: number;
        customExpiryUnit?: TimeUnit;
        expiryPreset?: ExpiryPreset;
    } {
        const preset = NostrConnectUtils.resolveExpiryPreset({
            expiresAt,
            createdAt,
            expiryPreset,
            customExpiryValue,
            customExpiryUnit
        });

        if (preset === 'never') {
            return { expiryPreset: 'never' };
        }
        if (preset === 'custom') {
            return {
                expiresAt: NostrConnectUtils.calculateCustomExpiryDate(
                    customExpiryValue!,
                    customExpiryUnit!
                ),
                customExpiryValue,
                customExpiryUnit,
                expiryPreset: 'custom'
            };
        }
        if (preset) {
            return {
                expiresAt: NostrConnectUtils.getExpiryDateFromPreset(
                    NostrConnectUtils.EXPIRY_PRESETS.indexOf(preset)
                ),
                expiryPreset: preset
            };
        }

        const durationMs = Math.max(
            new Date(expiresAt!).getTime() - new Date(createdAt).getTime(),
            DAY_MS
        );
        return { expiresAt: new Date(Date.now() + durationMs) };
    }

    /**
     * Decodes invoice and extracts payment hash, description hash, and expiry time
     * Used for NIP-47 transaction creation
     * @param paymentRequest - Bolt11 payment request string
     * @param fallbackExpirySeconds - Fallback expiry time in seconds (default: 3600)
     * @returns Object containing payment hash, description hash, and expiry time
     * @throws Error if invoice decoding fails
     */

    static async decodeInvoiceTags(
        invoice: string,
        checkForPaidStatus: boolean = false
    ): Promise<{
        paymentHash: string;
        descriptionHash: string;
        description: string;
        amount: number;
        amountMsat?: number;
        expiryTime: number;
        createdAt: number;
        isExpired: boolean;
        paymentRequest: string;
        network: string;
        isPaid?: boolean;
    }> {
        const decoded = Bolt11Utils.decode(invoice);
        const paymentHash = decoded.payment_hash || '';
        const descriptionHash = decoded.description_hash || '';
        const description = decoded.description || '';
        const createdAt = decoded.timestamp || 0;
        const expireTime = decoded.timeExpireDate || 0;
        const currentTime = Math.floor(Date.now() / 1000);
        const isExpired = expireTime > 0 && currentTime > expireTime;
        let isPaid = false;
        if (paymentHash && checkForPaidStatus) {
            try {
                const result = await BackendUtils.lookupInvoice({
                    r_hash: paymentHash
                });
                isPaid = new Invoice(result).isPaid;
            } catch (e) {}
        }
        return {
            paymentHash,
            descriptionHash,
            description,
            amount:
                decoded.satoshis ||
                millisatsToSats(Number(decoded?.millisatoshis)) ||
                0,
            amountMsat: Number(decoded?.millisatoshis) || 0,
            expiryTime: expireTime,
            createdAt,
            isExpired,
            paymentRequest: decoded.paymentRequest,
            network: decoded.network?.bech32 || 'bitcoin',
            isPaid
        };
    }

    /**
     * Asks the node whether an invoice is settled. Resolves true or false
     * when the node answered, and undefined when it could not be asked (no
     * hash, transport error, node down), so a caller never treats a failed
     * lookup as "unpaid". A node that has no such invoice (one that deletes
     * its expired invoices) has answered: that is false. A miss in the list
     * LndHub returned is not an answer, unless the caller passes
     * listMissIsUnpaid and that list held every invoice of the wallet: a
     * paid invoice stays in it, so the miss then means it was not paid. A
     * miss in a list cut at its limit stays undefined, since newer invoices
     * may have pushed a paid one off.
     */
    static async lookupInvoicePaidFromNode(options: {
        paymentRequest?: string;
        rHash?: string;
        listMissIsUnpaid?: boolean;
    }): Promise<boolean | undefined> {
        const pr = options.paymentRequest?.trim() || '';
        let hash: string | undefined;
        if (/^ln/i.test(pr)) {
            try {
                hash = (await NostrConnectUtils.decodeInvoiceTags(pr))
                    .paymentHash;
            } catch {
                return undefined;
            }
        } else {
            hash = NostrConnectUtils.normalizePaymentHash(options.rHash);
        }
        if (!hash) return undefined;
        try {
            const result = await BackendUtils.lookupInvoice({ r_hash: hash });
            if (!result || typeof result !== 'object') return undefined;
            return new Invoice(result).isPaid;
        } catch (error) {
            if (isInvoiceNotFoundError(error)) return false;
            if (options.listMissIsUnpaid && isCompleteInvoiceListMiss(error)) {
                return false;
            }
            return undefined;
        }
    }

    /**
     * NIP-47 payment hashes are hex, but some clients send them
     * base64-encoded. Stored hashes are hex, so a request value has to be
     * normalized before any exact comparison.
     */
    static normalizePaymentHash(paymentHash?: string): string | undefined {
        const hash = paymentHash?.trim();
        if (!hash) return undefined;
        return hash.includes('=') ? Base64Utils.base64ToHex(hash) : hash;
    }

    /** Wrap a persisted plain-object invoice as an Invoice when needed. */
    static coerceLightningInvoice(
        invoice: Invoice | CashuInvoice | null | undefined
    ): Invoice | undefined {
        if (!invoice) return undefined;
        if (invoice instanceof Invoice) return invoice;
        if (invoice instanceof CashuInvoice) return undefined;
        return new Invoice(invoice as any);
    }

    /** Wrap a persisted plain-object invoice as a CashuInvoice when needed. */
    static coerceCashuInvoice(
        invoice: Invoice | CashuInvoice | null | undefined
    ): CashuInvoice | undefined {
        if (!invoice) return undefined;
        if (invoice instanceof CashuInvoice) return invoice;
        if (invoice instanceof Invoice) return undefined;
        return new CashuInvoice(invoice as any);
    }

    /** Resolve a lookup hash from payment_hash and/or invoice on the request. */
    static async resolveLookupPaymentHash(
        request: Nip47LookupInvoiceRequest,
        paymentRequest?: string
    ): Promise<string | undefined> {
        const fromRequest = NostrConnectUtils.normalizePaymentHash(
            request.payment_hash
        );
        if (fromRequest) return fromRequest;

        const invoice = request.invoice || paymentRequest;
        if (!invoice) return undefined;

        try {
            const decoded = await NostrConnectUtils.decodeInvoiceTags(invoice);
            return decoded.paymentHash || undefined;
        } catch {
            return undefined;
        }
    }

    /** Whether a BOLT11 string matches a NIP-47 lookup request (invoice or hash). */
    static async paymentRequestMatchesLookupRequest(
        paymentRequest: string,
        request: Nip47LookupInvoiceRequest,
        normalizedHash?: string
    ): Promise<boolean> {
        if (
            request.invoice &&
            paymentRequest.toLowerCase() === request.invoice.toLowerCase()
        ) {
            return true;
        }
        const hash =
            normalizedHash ??
            NostrConnectUtils.normalizePaymentHash(request.payment_hash);
        if (!hash) return false;
        try {
            const decoded = await NostrConnectUtils.decodeInvoiceTags(
                paymentRequest
            );
            return decoded.paymentHash === hash;
        } catch {
            return false;
        }
    }

    static lightningInvoiceExpiresAt(
        invoice: Invoice,
        createdAt: number
    ): number {
        if (Number(invoice.expires_at) > 0) {
            return Number(invoice.expires_at);
        }
        if (Number(invoice.expiry) > 0) {
            return createdAt + Number(invoice.expiry);
        }
        return 0;
    }

    static async findConnectionActivityByLookupRequest(
        activities: ConnectionActivity[],
        request: Nip47LookupInvoiceRequest
    ): Promise<ConnectionActivity | undefined> {
        const normalizedHash = await NostrConnectUtils.resolveLookupPaymentHash(
            request
        );
        for (const activity of activities) {
            if (
                await NostrConnectUtils.connectionActivityMatchesLookupRequest(
                    activity,
                    request,
                    normalizedHash
                )
            ) {
                return activity;
            }
        }
        return undefined;
    }

    static async connectionActivityMatchesLookupRequest(
        activity: ConnectionActivity,
        request: Nip47LookupInvoiceRequest,
        normalizedHash?: string
    ): Promise<boolean> {
        const hash =
            normalizedHash ??
            NostrConnectUtils.normalizePaymentHash(request.payment_hash);
        const paymentRequest =
            activity.invoice?.getPaymentRequest ||
            activity.payment?.getPaymentRequest;

        if (request.invoice) {
            const requestInvoiceLower = request.invoice.toLowerCase();
            if (activity.id.toLowerCase() === requestInvoiceLower) return true;
            if (paymentRequest?.toLowerCase() === requestInvoiceLower) {
                return true;
            }
            if (
                paymentRequest &&
                (await NostrConnectUtils.paymentRequestMatchesLookupRequest(
                    paymentRequest,
                    request,
                    hash
                ))
            ) {
                return true;
            }
        }

        if (hash) {
            const activityHash = NostrConnectUtils.normalizePaymentHash(
                NostrConnectUtils.extractPaymentHashFromActivity(activity)
            );
            if (activityHash && activityHash === hash) return true;
        }

        return false;
    }

    static async decodeInvoiceTagsForMakeInvoice(
        paymentRequest: string,
        rHash?: string
    ): Promise<{
        paymentHash: string;
        descriptionHash: string;
        expiryTime: number;
    }> {
        const isLightning = rHash !== undefined;
        let paymentHash = isLightning ? rHash || '' : '';
        let descriptionHash = '';
        let expiryTime = 0;

        try {
            const decoded = await NostrConnectUtils.decodeInvoiceTags(
                paymentRequest
            );
            if (isLightning) {
                paymentHash = decoded.paymentHash || rHash!;
                descriptionHash = decoded.descriptionHash;
                expiryTime =
                    decoded?.expiryTime ||
                    dateTimeUtils.getCurrentTimestamp() +
                        DEFAULT_INVOICE_EXPIRY_SECONDS;
            } else {
                paymentHash = decoded.paymentHash;
                descriptionHash = decoded.descriptionHash;
                expiryTime =
                    decoded?.expiryTime ??
                    dateTimeUtils.getCurrentTimestamp() +
                        DEFAULT_INVOICE_EXPIRY_SECONDS;
            }
        } catch (decodeError) {
            if (!isLightning) {
                console.error(
                    'decodeInvoiceTagsForMakeInvoice: failed to decode Cashu invoice tags',
                    decodeError
                );
                expiryTime =
                    dateTimeUtils.getCurrentTimestamp() +
                    DEFAULT_INVOICE_EXPIRY_SECONDS;
                return { paymentHash: '', descriptionHash: '', expiryTime };
            }
            if (!paymentHash && rHash) {
                paymentHash = rHash;
            }
            if (!paymentHash) {
                throw new Error(
                    localeString(
                        'stores.NostrWalletConnectStore.error.failedToDecodeInvoice'
                    )
                );
            }
            expiryTime =
                dateTimeUtils.getCurrentTimestamp() +
                DEFAULT_INVOICE_EXPIRY_SECONDS;
        }
        return { paymentHash, descriptionHash, expiryTime };
    }

    static buildMakeInvoiceSuccessPayload(
        connectionDisplayName: string,
        request: Nip47MakeInvoiceRequest,
        fields: {
            paymentRequest: string;
            paymentHash: string;
            descriptionHash: string;
            expiryTime: number;
        }
    ): { result: Nip47Transaction; error: undefined } {
        // With a description hash, the description is the hashed preimage
        // (LNURL metadata or a zap request), not text meant for the user
        const hasDescriptionHash = !!(
            request.description_hash || fields.descriptionHash
        );
        NostrConnectUtils.notifyNwcInvoiceReady(
            millisatsToSats(request.amount),
            connectionDisplayName,
            hasDescriptionHash ? undefined : request.description
        );
        const result = NostrConnectUtils.createNip47Transaction({
            type: 'incoming',
            state: 'pending',
            invoice: fields.paymentRequest,
            payment_hash: fields.paymentHash || '',
            amount: request.amount,
            description: request.description,
            description_hash: fields.descriptionHash,
            expires_at: fields.expiryTime
        });
        return { result, error: undefined };
    }

    /**
     * Creates a NIP-47 transaction object with sensible defaults
     * @param params - Transaction parameters
     * @param params.type - Transaction type: 'incoming' or 'outgoing'
     * @param params.state - Transaction state: 'pending', 'settled', 'failed' or 'expired'
     * @param params.invoice - Payment request/invoice string
     * @param params.payment_hash - Payment hash
     * @param params.amount - Amount in millisatoshis
     * @param params.description - Optional description
     * @param params.description_hash - Optional description hash
     * @param params.preimage - Optional preimage
     * @param params.fees_paid - Optional fees paid in millisatoshis (default: 0)
     * @param params.settled_at - Optional settlement timestamp (default: 0)
     * @param params.created_at - Optional creation timestamp (default: current time)
     * @param params.expires_at - Optional expiry timestamp (default: created_at + 3600)
     * @param params.metadata - Optional metadata object
     * @returns NIP-47 transaction object
     */
    static createNip47Transaction(params: {
        type: 'incoming' | 'outgoing';
        state: 'pending' | 'settled' | 'failed' | 'expired';
        invoice: string;
        payment_hash: string;
        amount: number;
        description?: string;
        description_hash?: string;
        preimage?: string;
        fees_paid?: number;
        settled_at?: number;
        created_at?: number;
        expires_at?: number;
        metadata?: any;
    }): Nip47Transaction {
        const now = dateTimeUtils.getCurrentTimestamp();
        const DEFAULT_EXPIRY_SECONDS = 3600;

        return {
            type: params.type,
            // NIP-47 lists "expired" for invoices; the SDK's type lacks it
            state: params.state as Nip47Transaction['state'],
            invoice: params.invoice || '',
            description: params.description || '',
            description_hash: params.description_hash || '',
            preimage: params.preimage || '',
            payment_hash: params.payment_hash,
            amount: params.amount,
            fees_paid: params.fees_paid ?? 0,
            settled_at: params.settled_at ?? 0,
            created_at: params.created_at ?? now,
            expires_at:
                params.expires_at ??
                (params.created_at ?? now) + DEFAULT_EXPIRY_SECONDS,
            ...(params.metadata && { metadata: params.metadata })
        };
    }

    // the node refused the send because the invoice is already paid
    // (LND: "invoice is already paid")
    static isAlreadyPaidError(error?: string | null): boolean {
        if (!error) return false;
        const msg = error.toLowerCase();
        return (
            msg.includes('already paid') || msg.includes('already been settled')
        );
    }

    // the node refused the send because it already has a payment for the
    // hash that is not failed (LDK Node: DuplicatePayment)
    static isDuplicatePaymentError(error?: string | null): boolean {
        if (!error) return false;
        const msg = error.toLowerCase();
        return (
            msg.includes('already been initiated') ||
            msg.includes('duplicatepayment')
        );
    }

    // the node refused the send because another payment for the hash is in
    // flight (LND: "payment is in transition")
    static isPaymentInTransitionError(error?: string | null): boolean {
        if (!error) return false;
        return error.toLowerCase().includes('payment is in transition');
    }

    static isIgnorableError(error: string): boolean {
        const msg = error.toLowerCase();
        return (
            NostrConnectUtils.isAlreadyPaidError(error) ||
            msg.includes('invoice expired') ||
            msg.includes('has expired') ||
            msg.includes('not payable') ||
            msg.includes('invoice canceled') ||
            msg.includes('invoice cancelled')
        );
    }

    static isInFlightPaymentStatus(
        status: string | number | null | undefined
    ): boolean {
        // 1 / '1' = lnrpc.Payment.PaymentStatus.IN_FLIGHT (embedded-lnd enum + stringified)
        return status === 'IN_FLIGHT' || status === 1 || status === '1';
    }

    static isPaymentTimedOutMessage(message?: string | null): boolean {
        if (!message) return false;
        const normalized = message.toLowerCase();
        // English substring catches raw backend/LND strings; keys are locale-stable.
        return (
            normalized.includes('timed out') ||
            message === 'views.SendingLightning.paymentTimedOut' ||
            message === 'error.paymentTimedOut' ||
            message ===
                localeString('views.SendingLightning.paymentTimedOut') ||
            message === localeString('error.paymentTimedOut')
        );
    }

    /**
     * True when a payment failed for lack of a route, the failure a lower
     * fee cap can cause. Locale keys and their translations cover the
     * mapped LND and LDK Node reasons; English substrings cover raw
     * Core Lightning errors. LND's timeout reason mentions "routes to try"
     * and is excluded.
     */
    static isRouteFailureMessage(message?: string | null): boolean {
        if (!message) return false;
        const text = message.replace(/\.$/, '');
        const isKey = (key: string) =>
            text === key || text === localeString(key).replace(/\.$/, '');
        if (
            isKey('error.failureReasonTimeout') ||
            NostrConnectUtils.isPaymentTimedOutMessage(message)
        ) {
            return false;
        }
        if (
            isKey('error.failureReasonNoRoute') ||
            isKey('error.ldk.routeNotFound') ||
            isKey('error.ldk.retriesExhausted')
        ) {
            return true;
        }
        const normalized = message.toLowerCase();
        return [
            'no route',
            'route not found',
            'find a route',
            'ran out of routes',
            'find a path',
            'usable set of paths'
        ].some((phrase) => normalized.includes(phrase));
    }

    /**
     * How far a pay request's created_at may lie from now, either way.
     * NIP-47 clients wait about a minute for a reply (the Alby SDK client
     * gives up after 60 s) and Zeus queues a payment for at most 30 s, so
     * a request older than that has no client waiting for it. 10 minutes
     * leaves room for clocks that are a few minutes off while still
     * refusing a request delivered long after it was signed.
     */
    static readonly PAY_REQUEST_MAX_CLOCK_DIFFERENCE_SECONDS = 10 * 60;

    static readonly PAY_REQUEST_METHODS: string[] = [
        'pay_invoice',
        'pay_keysend',
        'multi_pay_invoice',
        'multi_pay_keysend'
    ];

    /**
     * True when a request event carries a NIP-40 expiration tag that has
     * passed. An expiration that is not a number counts as passed.
     */
    static isRequestEventExpired(
        event: { tags?: string[][] },
        nowSeconds: number = Math.floor(Date.now() / 1000)
    ): boolean {
        const tag = event?.tags?.find((t) => t?.[0] === 'expiration');
        if (!tag) return false;
        const expiration = Number(tag[1]);
        if (!tag[1] || !Number.isFinite(expiration)) return true;
        return expiration <= nowSeconds;
    }

    /**
     * How far behind the newest request a connection has accepted another
     * request may be. A relay cannot change an event's created_at (the SDK's
     * relay client checks the event id and signature), so an older event
     * is a replay or a request delivered long after it was signed. The same
     * 10 minutes as for pay requests leaves room for clocks that are a few
     * minutes off and for events that arrive out of order.
     */
    static readonly REQUEST_REPLAY_WINDOW_SECONDS = 10 * 60;

    /**
     * The oldest created_at a connection still accepts, given the newest
     * request it accepted (its mark). The mark counts as no later than now,
     * so a clock that was set forward and back does not make every new
     * request look old. Undefined without a mark.
     */
    static requestMarkFloor(
        mark: number | undefined,
        nowSeconds: number = Math.floor(Date.now() / 1000)
    ): number | undefined {
        if (mark === undefined || !Number.isFinite(mark)) return undefined;
        return (
            Math.min(mark, nowSeconds) -
            NostrConnectUtils.REQUEST_REPLAY_WINDOW_SECONDS
        );
    }

    /**
     * True when a request event is older than the replay window behind the
     * connection's mark. Without a mark nothing is behind it.
     */
    static isRequestEventBehindMark(
        event: { created_at?: number },
        mark: number | undefined,
        nowSeconds: number = Math.floor(Date.now() / 1000)
    ): boolean {
        const floor = NostrConnectUtils.requestMarkFloor(mark, nowSeconds);
        if (floor === undefined) return false;
        const createdAt = event?.created_at;
        if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
            return true;
        }
        return createdAt < floor;
    }

    /**
     * True when a request event's created_at is within
     * PAY_REQUEST_MAX_CLOCK_DIFFERENCE_SECONDS of now.
     */
    static isRequestEventRecent(
        event: { created_at?: number },
        nowSeconds: number = Math.floor(Date.now() / 1000)
    ): boolean {
        const createdAt = event?.created_at;
        if (typeof createdAt !== 'number' || !Number.isFinite(createdAt)) {
            return false;
        }
        return (
            Math.abs(nowSeconds - createdAt) <=
            NostrConnectUtils.PAY_REQUEST_MAX_CLOCK_DIFFERENCE_SECONDS
        );
    }

    /**
     * Max hold when the node never lists the payment (LndHub, paginated
     * history). Must outlast an outgoing HTLC: LND and Core Lightning allow
     * a route time lock of up to 2016 blocks (about two weeks) by default.
     * The invoice expiry is not used, since it does not limit how long an
     * HTLC that was already sent stays unresolved.
     */
    static readonly UNRESOLVED_PAY_INVOICE_MAX_AGE_MS =
        21 * 24 * 60 * 60 * 1000;

    /** True when an unresolved pay_invoice hold should be released. */
    static isPayInvoiceHoldAbandoned(
        activity: ConnectionActivity,
        nowMs: number = Date.now()
    ): boolean {
        if (
            activity.type !== 'pay_invoice' ||
            activity.payment_source === 'cashu' ||
            activity.isBudgetDebited
        ) {
            return false;
        }

        const createdAt = activity.createdAt?.getTime();
        if (!createdAt) return false;

        return (
            nowMs >=
            createdAt + NostrConnectUtils.UNRESOLVED_PAY_INVOICE_MAX_AGE_MS
        );
    }

    /**
     * How long a pay_invoice must have been pending before the user may
     * release its budget hold. A payment normally resolves within minutes,
     * including the node's own retries, so a hold this old is most likely
     * one the node will never list (LndHub, a payment that failed after the
     * client stopped waiting).
     */
    static readonly PAY_INVOICE_HOLD_RELEASE_MIN_AGE_MS = 60 * 60 * 1000;

    /**
     * True when the user may release a pending pay_invoice's budget hold:
     * a Lightning payment still held against the budget, pending for at
     * least PAY_INVOICE_HOLD_RELEASE_MIN_AGE_MS, and not listed by the node
     * as in flight.
     */
    static canReleasePayInvoiceHold(
        activity: ConnectionActivity,
        nowMs: number = Date.now()
    ): boolean {
        if (
            activity.type !== 'pay_invoice' ||
            activity.payment_source === 'cashu' ||
            activity.status !== 'pending' ||
            activity.isBudgetDebited ||
            activity.isHoldReleased
        ) {
            return false;
        }

        // A payment the node lists in flight can still settle, and an app
        // paying its own hold invoice decides how long it stays in flight.
        // Releasing then would let it spend the freed budget and settle
        // the first payment as well. The release is for payments the node
        // never lists (LndHub, paginated history).
        if (activity.payment) {
            const payment =
                activity.payment instanceof Payment
                    ? activity.payment
                    : new Payment(activity.payment);
            if (NostrConnectUtils.isListedPaymentInTransit(payment)) {
                return false;
            }
        }

        const createdAt = activity.createdAt?.getTime();
        if (!createdAt) return false;

        return (
            nowMs >=
            createdAt + NostrConnectUtils.PAY_INVOICE_HOLD_RELEASE_MIN_AGE_MS
        );
    }

    static isSettledPayment(payment: Payment): boolean {
        return !payment.isIncomplete && !payment.isFailed;
    }

    /** LND fills payment_preimage with zeros until the payment settles. */
    static getSettledPreimage(payment?: Payment | null): string {
        return payment && !payment.isIncomplete ? payment.getPreimage : '';
    }

    static isListedPaymentInTransit(payment: Payment): boolean {
        if (NostrConnectUtils.isSettledPayment(payment)) return false;
        if (payment.isInTransit) return true;

        const hasInFlightStatus =
            NostrConnectUtils.isInFlightPaymentStatus(payment.status) ||
            payment.status === 'pending';

        return hasInFlightStatus && payment.isIncomplete && !payment.isFailed;
    }

    /** CLN listpays marks failures with status only — no htlcs/failure_reason. */
    static isListedPaymentFailed(payment: Payment): boolean {
        if (payment.isFailed) return true;
        const status = payment.status;
        return status === 'failed' || status === 'FAILED';
    }

    static paymentFailureReasonLocaleKey(
        reason: string | number | null | undefined
    ): string {
        if (
            reason == null ||
            reason === '' ||
            reason === 'FAILURE_REASON_NONE' ||
            reason === lnrpc.PaymentFailureReason.FAILURE_REASON_NONE
        ) {
            return 'error.paymentFailed';
        }
        const name =
            typeof reason === 'number'
                ? lnrpc.PaymentFailureReason[reason]
                : String(reason);
        return FAILURE_REASON_LOCALE_KEYS[name] || 'error.paymentFailed';
    }

    // CLN lists one entry per pay/xpay call, so an invoice retried after a
    // failure has the old failed attempt next to the live one. Return the
    // attempt that decides the outcome: settled, else in flight, else the
    // first match.
    static findPaymentForInvoice<T extends Payment>(
        invoice: string,
        payments: T[],
        paymentHash?: string | null
    ): T | undefined {
        const attempts = payments.filter((p) =>
            NostrConnectUtils.matchesPaymentRequest(p, invoice, paymentHash)
        );
        return (
            attempts.find((p) => NostrConnectUtils.isSettledPayment(p)) ||
            attempts.find((p) =>
                NostrConnectUtils.isListedPaymentInTransit(p)
            ) ||
            attempts[0]
        );
    }

    // Builds a settled payment record from request-side state, for when a
    // payment verifiably succeeded (preimage in hand) but cannot be found
    // in the node's refreshed payments list (pagination window, indexing
    // lag, backends with incomplete listPayments). Budget accounting must
    // not depend on that lookup: a spend that escapes finalizePayment is
    // never debited.
    static buildSettledPaymentFallback({
        invoice,
        payment_source,
        amountSats,
        preimage,
        feeSats,
        paymentHash
    }: {
        invoice: string;
        payment_source: 'lightning' | 'cashu';
        amountSats: number;
        preimage?: string | null;
        feeSats?: string | number | null;
        paymentHash?: string | null;
    }): Payment | CashuPayment {
        const data = {
            payment_request: invoice,
            ...(paymentHash ? { payment_hash: paymentHash } : {}),
            ...(preimage ? { payment_preimage: preimage } : {}),
            value_sat: amountSats,
            ...(feeSats ? { fee_sat: feeSats.toString() } : {}),
            status: 'SUCCEEDED',
            creation_date: Math.floor(Date.now() / 1000).toString()
        };
        return payment_source === 'cashu'
            ? new CashuPayment(data)
            : new Payment(data);
    }

    static findInTransitPaymentForInvoice<T extends Payment>(
        invoice: string,
        payments: T[],
        paymentHash?: string | null
    ): T | undefined {
        return payments.find(
            (p) =>
                NostrConnectUtils.matchesPaymentRequest(
                    p,
                    invoice,
                    paymentHash
                ) && NostrConnectUtils.isListedPaymentInTransit(p)
        );
    }

    private static matchesPaymentRequest(
        payment: Payment,
        invoice: string,
        paymentHash?: string | null
    ): boolean {
        return (
            payment.getPaymentRequest === invoice ||
            (!!paymentHash && payment.paymentHash === paymentHash)
        );
    }

    static isTransactionsStorePaymentInTransit(state: {
        status: string | number | null;
        isIncomplete: boolean | null;
        error: boolean;
        payment_error: string | null;
        loading: boolean;
    }): boolean {
        // CLN's /v1/pay answers 'pending' while its HTLCs are out.
        // getPaymentOutcome flags any status other than complete, SUCCEEDED
        // or IN_FLIGHT as an error, but the payment can still settle.
        if (
            NostrConnectUtils.isInFlightPaymentStatus(state.status) ||
            state.status === 'pending'
        ) {
            return true;
        }

        return (
            state.isIncomplete === true &&
            !state.error &&
            !state.payment_error &&
            !state.loading
        );
    }

    /**
     * Whole-sat budget debit for a fee that may be fractional (msat / 1000).
     * Rounds up so the budget never counts less than was spent; do not use
     * for NIP-47 fees_paid.
     */
    static resolveFeeSats(fee: string | number | null | undefined): number {
        const raw = Number(fee);
        if (!Number.isFinite(raw) || raw <= 0) return 0;
        return Math.ceil(raw);
    }

    static resolveLightningPaymentInTransit({
        invoice,
        payments,
        paymentHash,
        paymentState
    }: {
        invoice: string;
        payments: Payment[];
        paymentHash?: string | null;
        paymentState: {
            status: string | number | null;
            isIncomplete: boolean | null;
            error: boolean;
            // the send request was rejected without the node's own answer,
            // so it may have reached the node
            mayHaveBeenSent?: boolean;
            payment_error: string | null;
            loading: boolean;
        };
    }): { inTransit: boolean; payment?: Payment } {
        if (
            NostrConnectUtils.isTransactionsStorePaymentInTransit(paymentState)
        ) {
            const payment =
                NostrConnectUtils.findInTransitPaymentForInvoice(
                    invoice,
                    payments,
                    paymentHash
                ) ||
                NostrConnectUtils.findPaymentForInvoice(
                    invoice,
                    payments,
                    paymentHash
                );

            if (payment && NostrConnectUtils.isSettledPayment(payment)) {
                return { inTransit: false, payment };
            }

            return { inTransit: true, payment };
        }

        const timedOutOrStillLoading =
            NostrConnectUtils.isPaymentTimedOutMessage(
                paymentState.payment_error
            ) || paymentState.loading;

        // A send request rejected without the node's own answer (connection
        // dropped, response closed by a proxy) says nothing about an HTLC
        // that is already out either, so the node's list decides there too.
        // After the node's own refusal (e.g. LND's "payment is in
        // transition") this request sent nothing, and a payment listed for
        // the invoice was started by the wallet or by another connection.
        if (
            timedOutOrStillLoading ||
            paymentState.isIncomplete ||
            paymentState.mayHaveBeenSent
        ) {
            const listed = NostrConnectUtils.findPaymentForInvoice(
                invoice,
                payments,
                paymentHash
            );
            if (listed && NostrConnectUtils.isSettledPayment(listed)) {
                return { inTransit: false, payment: listed };
            }
            // Timeout / still-loading with no listed outcome: the HTLC may
            // still settle. Treat as in-flight so budget is held via
            // pendingSpendSats instead of recording a terminal failure.
            if (
                timedOutOrStillLoading &&
                (!listed || NostrConnectUtils.isListedPaymentInTransit(listed))
            ) {
                return { inTransit: true, payment: listed };
            }
            if (listed && NostrConnectUtils.isListedPaymentInTransit(listed)) {
                return { inTransit: true, payment: listed };
            }
            // Checked after in-transit so a payment the node still lists as
            // in flight keeps its budget hold
            if (listed && NostrConnectUtils.isListedPaymentFailed(listed)) {
                return { inTransit: false, payment: listed };
            }
        }

        return { inTransit: false };
    }

    private static extractInvoiceFromActivity(
        activity: ConnectionActivity
    ): string {
        if (activity.invoice?.getPaymentRequest) {
            return activity.invoice.getPaymentRequest;
        }
        if (activity.payment?.getPaymentRequest) {
            return activity.payment.getPaymentRequest;
        }
        return activity.id || '';
    }

    private static extractPaymentHashFromActivity(
        activity: ConnectionActivity
    ): string {
        if (activity.paymentHash) {
            return activity.paymentHash;
        }
        if (activity.payment?.paymentHash) {
            return activity.payment.paymentHash;
        }
        if (activity.invoice) {
            const invoiceHash =
                (activity.invoice as Invoice).getRHash ||
                (activity.invoice as Invoice).payment_hash;
            if (invoiceHash) return invoiceHash;
        }
        // activity.id holds the payment request, which is not a payment hash
        return '';
    }

    private static extractAmountFromActivity(
        activity: ConnectionActivity
    ): number {
        if (activity.satAmount !== undefined) {
            return satsToMillisats(activity.satAmount);
        }

        if (activity.payment?.getAmount !== undefined) {
            return satsToMillisats(Number(activity.payment.getAmount) || 0);
        }

        if (activity.invoice) {
            const invoiceAmount = activity.invoice.getAmount;
            if (invoiceAmount !== undefined && invoiceAmount !== null) {
                return satsToMillisats(Number(invoiceAmount));
            }

            const invoiceObj = activity.invoice as any;
            if (invoiceObj?.decoded?.satoshis !== undefined) {
                return satsToMillisats(Number(invoiceObj.decoded.satoshis));
            }
            if (invoiceObj?.decoded?.millisatoshis !== undefined) {
                return Number(invoiceObj.decoded.millisatoshis);
            }
            if (invoiceObj?.amount !== undefined) {
                return satsToMillisats(Number(invoiceObj.amount));
            }
        }

        return 0;
    }

    private static extractCreatedAtFromActivity(
        activity: ConnectionActivity
    ): number {
        const now = Math.floor(Date.now() / 1000);

        if (activity.invoice) {
            const invoiceObj = activity.invoice as any;
            if (invoiceObj?.decoded?.timestamp !== undefined) {
                return Number(invoiceObj.decoded.timestamp);
            }
            if (invoiceObj?.getTimestamp) {
                return Number(invoiceObj.getTimestamp);
            }
            if (invoiceObj?.created_at) {
                return Number(invoiceObj.created_at);
            }
            if (invoiceObj?.creation_date) {
                return Number(invoiceObj.creation_date);
            }
        }
        if (activity.payment) {
            const paymentObj = activity.payment as any;
            if (paymentObj?.getTimestamp) {
                return Number(paymentObj.getTimestamp);
            }
            if (paymentObj?.created_at) {
                return Number(paymentObj.created_at);
            }
            if (paymentObj?.creation_date) {
                return Number(paymentObj.creation_date);
            }
            if (paymentObj?.timestamp) {
                return Number(paymentObj.timestamp);
            }
        }

        return now;
    }
    private static extractExpiresAtFromActivity(
        activity: ConnectionActivity
    ): number {
        // activity.expiresAt is a Date (an ISO string once it has been
        // stored). Number() on a Date gives milliseconds, but NIP-47
        // timestamps are unix seconds, and a client that reads milliseconds
        // as seconds shows an expiry tens of thousands of years away.
        const explicitExpiresAtMs = activity?.expiresAt
            ? new Date(activity.expiresAt).getTime()
            : NaN;
        if (explicitExpiresAtMs > 0) {
            return Math.floor(explicitExpiresAtMs / 1000);
        }

        if (activity.invoice) {
            const lightningInvoice = NostrConnectUtils.coerceLightningInvoice(
                activity.invoice
            );
            if (lightningInvoice) {
                const createdAt = Math.floor(
                    lightningInvoice.getCreationDate.getTime() / 1000
                );
                return NostrConnectUtils.lightningInvoiceExpiresAt(
                    lightningInvoice,
                    createdAt
                );
            }
            if (activity.invoice.expires_at) {
                return Number(activity.invoice.expires_at);
            }
            if (activity.invoice.expiry) {
                return Number(activity.invoice.expiry);
            }
            const invoiceObj = activity.invoice as any;
            if (invoiceObj?.decoded?.timeExpireDate) {
                return Number(invoiceObj.decoded.timeExpireDate);
            }
        }

        return 0;
    }

    private static extractSettledAtFromActivity(
        activity: ConnectionActivity
    ): number {
        if (activity.invoice) {
            const invoiceObj = activity.invoice as any;
            if (invoiceObj?.settled_at) {
                return Number(invoiceObj.settled_at);
            }
            if (invoiceObj?.settle_date) {
                return Number(invoiceObj.settle_date);
            }
            if (invoiceObj?.paid_at) {
                return Number(invoiceObj.paid_at);
            }
            if (invoiceObj?.settleDate) {
                const settleDate = invoiceObj.settleDate;
                if (settleDate instanceof Date) {
                    return Math.floor(settleDate.getTime() / 1000);
                }
                return Number(settleDate);
            }
        }

        if (activity.payment) {
            const paymentObj = activity.payment as any;
            if (paymentObj?.getTimestamp) {
                return Number(paymentObj.getTimestamp);
            }
            if (paymentObj?.created_at) {
                return Number(paymentObj.created_at);
            }
            if (paymentObj?.creation_date) {
                return Number(paymentObj.creation_date);
            }
            if (paymentObj?.timestamp) {
                return Number(paymentObj.timestamp);
            }
        }

        return 0;
    }

    /**
     * Converts a ConnectionActivity to a NIP-47 transaction
     * @param activity - Connection activity to convert
     * @returns NIP-47 transaction object
     */
    static convertConnectionActivityToNip47Transaction(
        activity: ConnectionActivity
    ): Nip47Transaction {
        const type: 'incoming' | 'outgoing' =
            activity.type === 'make_invoice' ? 'incoming' : 'outgoing';

        // NIP-47 reserves "failed" for payments and lists "expired" for
        // invoices
        const state: 'settled' | 'pending' | 'failed' | 'expired' =
            activity.status === 'success'
                ? 'settled'
                : activity.status === 'expired'
                ? 'expired'
                : activity.status === 'failed'
                ? 'failed'
                : 'pending';

        const invoice = NostrConnectUtils.extractInvoiceFromActivity(activity);
        const paymentHash =
            NostrConnectUtils.extractPaymentHashFromActivity(activity);
        const amount = NostrConnectUtils.extractAmountFromActivity(activity);
        const created_at =
            NostrConnectUtils.extractCreatedAtFromActivity(activity);
        const expires_at =
            NostrConnectUtils.extractExpiresAtFromActivity(activity);

        // LNbits pays recorded before Payment.getFee read its fees as
        // positive were stored with a negative fees_paid
        const feesPaid = activity.fees_paid
            ? satsToMillisats(Math.abs(activity.fees_paid))
            : activity.payment
            ? satsToMillisats(Number(activity.payment.getFee) || 0)
            : 0;

        const lightningInvoice =
            activity.payment_source === 'cashu'
                ? undefined
                : NostrConnectUtils.coerceLightningInvoice(activity.invoice);

        const description_hash = lightningInvoice?.getDescriptionHash || '';

        // With a description hash the stored memo is the description the
        // hash was made from (LNURL metadata or a zap request). Clients
        // check it against description_hash, so it is sent as stored, not
        // as the readable part getMemo shows, and only when it hashes to
        // description_hash: a memo over 1024 bytes is stored cut
        // (lndInvoiceMemo). The lnd backends keep the description as memo,
        // Core Lightning as description.
        let description: string;
        if (description_hash) {
            const storedMemo =
                lightningInvoice?.memo || lightningInvoice?.description || '';
            description =
                sha256StringToHex(storedMemo) === description_hash
                    ? storedMemo
                    : '';
        } else {
            description =
                activity.invoice?.getMemo || activity.payment?.getMemo || '';
        }

        const preimage =
            activity.preimage ||
            NostrConnectUtils.getSettledPreimage(activity.payment) ||
            (lightningInvoice?.isPaid ? lightningInvoice.getRPreimage : '') ||
            '';

        const settled_at =
            state === 'settled'
                ? NostrConnectUtils.extractSettledAtFromActivity(activity) ||
                  created_at
                : 0;

        return NostrConnectUtils.createNip47Transaction({
            type,
            state,
            invoice,
            payment_hash: paymentHash,
            amount,
            description,
            description_hash,
            preimage,
            fees_paid: feesPaid,
            settled_at,
            created_at,
            expires_at
        });
    }

    /**
     * Filters and paginates NIP-47 transactions based on request parameters
     * @param transactions - Array of transactions to filter
     * @param request - Filter and pagination parameters
     * @returns Filtered and paginated transactions with total count
     */
    static filterAndPaginateTransactions(
        transactions: Nip47Transaction[],
        request: Nip47ListTransactionsRequest
    ): {
        transactions: Nip47Transaction[];
        totalCount: number;
    } {
        let filtered = [...transactions];

        // Filter by type
        if (request.type && request.type.trim() !== '') {
            filtered = filtered.filter((tx) => tx.type === request.type);
        }

        // Filter by from timestamp
        if (request.from) {
            filtered = filtered.filter((tx) => tx.created_at >= request.from!);
        }

        // Filter by until timestamp
        if (request.until) {
            filtered = filtered.filter((tx) => tx.created_at <= request.until!);
        }

        // NIP-47 defines unpaid as "include unpaid invoices, default false",
        // so only settled transactions are listed unless the app asks for
        // more. unpaid_incoming / unpaid_outgoing are not in the spec (the
        // SDK sends them) and take precedence over unpaid for their
        // direction.
        const unpaidIncoming =
            request.unpaid_incoming ?? request.unpaid ?? false;
        const unpaidOutgoing =
            request.unpaid_outgoing ?? request.unpaid ?? false;
        filtered = filtered.filter(
            (tx) =>
                tx.state === 'settled' ||
                (tx.type === 'incoming' ? unpaidIncoming : unpaidOutgoing)
        );

        // Calculate pagination
        const totalCount = filtered.length;
        const offset = Math.max(0, request.offset || 0);
        const MAX_LIMIT = 1000;
        const limit = request.limit
            ? Math.min(request.limit, MAX_LIMIT)
            : Math.min(totalCount, MAX_LIMIT);

        // Apply pagination
        const paginated = filtered.slice(offset, offset + limit);

        return {
            transactions: paginated,
            totalCount
        };
    }
    static buildWalletConnectConnectionUrl(
        walletPubKeyHex: string,
        relayUrl: string,
        connectionSecretKeyHex: string,
        lud16?: string | null
    ): string {
        let url = `nostr+walletconnect://${walletPubKeyHex}?relay=${relayUrl}&secret=${connectionSecretKeyHex}`;
        if (lud16) {
            url += `&lud16=${lud16}`;
        }
        return url;
    }

    static generateConnectionSecret(
        walletPubKeyHex: string,
        relayUrl: string,
        lud16?: string | null
    ): {
        connectionUrl: string;
        connectionPrivateKey: string;
        connectionPublicKey: string;
    } {
        const connectionSecretKey = generateSecretKey();
        const connectionPrivateKey = bytesToHex(connectionSecretKey);
        const connectionPublicKey = getPublicKey(connectionSecretKey);
        const connectionUrl = NostrConnectUtils.buildWalletConnectConnectionUrl(
            walletPubKeyHex,
            relayUrl,
            connectionPrivateKey,
            lud16
        );
        return {
            connectionUrl,
            connectionPrivateKey,
            connectionPublicKey
        };
    }

    static notifyOutgoingNwcPayment(
        amountSats: number,
        connectionDisplayName: string
    ): void {
        const amountLabel = numberWithCommas(amountSats.toString());
        const unit = localeString('general.sats');
        const title = localeString(NWC_TRAY_NOTIFICATION_KEYS.outgoingTitle);
        const body = localeString(NWC_TRAY_NOTIFICATION_KEYS.outgoingBody, {
            amount: amountLabel,
            unit,
            connectionName: connectionDisplayName
        });
        NostrConnectUtils.emitOsNotification(title, body);
    }

    static notifyOutgoingNwcPaymentFailed(
        amountSats: number,
        connectionDisplayName: string,
        connectionId: string,
        failedActivityId: string
    ): void {
        const amountLabel = numberWithCommas(amountSats.toString());
        const unit = localeString('general.sats');
        const title = localeString(
            NWC_TRAY_NOTIFICATION_KEYS.outgoingFailedTitle
        );
        const body = localeString(
            NWC_TRAY_NOTIFICATION_KEYS.outgoingFailedBody,
            {
                amount: amountLabel,
                unit,
                connectionName: connectionDisplayName
            }
        );
        const k = NWC_ACTIVITY_NOTIF_KEYS;
        const extras: Record<string, string> = {
            [k.action]: k.openActivity,
            [k.connectionId]: connectionId,
            [k.failedActivityId]: failedActivityId
        };
        NostrConnectUtils.emitOsNotification(title, body, extras);
    }

    static notifyNwcInvoiceReady(
        amountSats: number,
        connectionDisplayName: string,
        description?: string
    ): void {
        const amountLabel = numberWithCommas(amountSats.toString());
        const unit = localeString('general.sats');
        const title = localeString(
            NWC_TRAY_NOTIFICATION_KEYS.invoiceReadyTitle
        );
        let body: string;
        if (description) {
            body = localeString(
                NWC_TRAY_NOTIFICATION_KEYS.invoiceReadyBodyWithDescription,
                {
                    amount: amountLabel,
                    unit,
                    connectionName: connectionDisplayName,
                    description
                }
            );
        } else {
            body = localeString(NWC_TRAY_NOTIFICATION_KEYS.invoiceReadyBody, {
                amount: amountLabel,
                unit,
                connectionName: connectionDisplayName
            });
        }
        NostrConnectUtils.emitOsNotification(title, body);
    }

    private static emitOsNotification(
        title: string,
        body: string,
        extraPayload?: Record<string, string>
    ): void {
        const base = { title, body, ...extraPayload };
        if (Platform.OS === 'android') {
            // @ts-ignore:next-line
            Notifications.postLocalNotification(base);
        } else if (Platform.OS === 'ios') {
            // @ts-ignore:next-line
            Notifications.postLocalNotification({
                ...base,
                sound: 'chime.aiff'
            });
        }
    }

    static createNip47Error(
        message: string,
        code: Nip47ErrorCode = Nip47ErrorCode.INTERNAL_ERROR
    ): {
        result: undefined;
        error: {
            code: Nip47ErrorCode;
            message: string;
        };
    } {
        return {
            result: undefined,
            error: {
                code,
                message
            }
        };
    }

    /**
     * Integer sats ≥ 0 from a scalar field on a decoded payreq payload.
     * Rounds up: the budget is kept in whole sats and must not count less
     * than the node pays.
     */
    private static nonNegativeSats(value: unknown): number {
        return Math.max(0, Math.ceil(Number(value) || 0));
    }

    /**
     * Sats from the Lightning wallet payreq decode (num_satoshis, satoshis,
     * millisatoshis) — same shape as decodePaymentRequest / typical LND decode fields.
     */
    private static satsFromLightningDecodedPayReq(decodedPayReq: any): number {
        if (!decodedPayReq || typeof decodedPayReq !== 'object') {
            return 0;
        }

        const { nonNegativeSats: n } = NostrConnectUtils;

        // The msat amount comes first, rounded up: the node pays it exactly,
        // while the sat fields are rounded down (1999 msat is num_satoshis 1).
        // num_msat: LND, millisatoshis: bolt11 decode, amount_msat: CLN
        // (a number, or "500msat" on older versions)
        for (const msats of [
            decodedPayReq.num_msat,
            decodedPayReq.millisatoshis,
            decodedPayReq.amount_msat
        ]) {
            const ms = Number(String(msats ?? '').replace(/msat$/, '')) || 0;
            if (ms > 0) {
                return Math.ceil(ms / 1000);
            }
        }
        const fromNumSat = n(decodedPayReq.num_satoshis);
        if (fromNumSat > 0) {
            return fromNumSat;
        }
        if (decodedPayReq.satoshis !== undefined) {
            const fromSat = n(decodedPayReq.satoshis);
            if (fromSat > 0) {
                return fromSat;
            }
        }
        return 0;
    }

    /**
     * Amount in sats from a decoded payreq / Invoice (Cashu getPayReq, bolt11 decode, etc.).
     * Prefer getRequestAmount when present, then getAmount, then raw BOLT11 fields.
     */
    static payInvoiceAmountSatsFromDecodedInvoice(invoice: any): number {
        if (!invoice) return 0;

        const { nonNegativeSats: n } = NostrConnectUtils;

        let sats = n(invoice.getRequestAmount);
        if (sats <= 0) {
            sats = n(invoice.getAmount);
        }
        if (sats <= 0 && invoice.satoshis != null) {
            sats = n(invoice.satoshis);
        }
        if (sats <= 0 && invoice.num_satoshis != null) {
            sats = n(invoice.num_satoshis);
        }
        if (sats <= 0 && invoice.millisatoshis != null) {
            const ms = Number(invoice.millisatoshis) || 0;
            if (ms > 0) {
                sats = Math.ceil(ms / 1000);
            }
        }
        return sats;
    }

    private static satsFromRequestedMsat(requestedMsat: unknown): number {
        if (
            typeof requestedMsat !== 'number' ||
            !Number.isFinite(requestedMsat) ||
            requestedMsat <= 0 ||
            requestedMsat % 1000 !== 0
        ) {
            return 0;
        }
        return millisatsToSats(requestedMsat);
    }

    /**
     * Single resolver for NWC pay_invoice: Lightning (wallet payreq decode) or
     * Cashu (decoded Invoice / payreq model).
     */
    static async resolvePayInvoiceAmount(params: {
        paymentRequest: string;
        /** Lightning: object from decodePaymentRequest */
        lightningDecodedPayReq?: any;
        /** Cashu: Invoice (or similar) from getPayReq */
        decodedInvoice?: any;
        /** Lightning: request `amount` (msat), used for zero-amount invoices */
        requestedAmountMsat?: number;
    }): Promise<{ amountSats: number; zeroAmountInvoice: boolean }> {
        const {
            paymentRequest,
            lightningDecodedPayReq,
            decodedInvoice,
            requestedAmountMsat
        } = params;

        if (lightningDecodedPayReq) {
            const fromLightning =
                NostrConnectUtils.satsFromLightningDecodedPayReq(
                    lightningDecodedPayReq
                );
            if (fromLightning > 0) {
                return { amountSats: fromLightning, zeroAmountInvoice: false };
            }
            const { amount, amountMsat } =
                await NostrConnectUtils.decodeInvoiceTags(paymentRequest);
            if (amount > 0 || (amountMsat ?? 0) > 0) {
                if (__DEV__) {
                    console.log(
                        'NWC: Lightning decode had no amount; using BOLT11 tags (msat):',
                        amountMsat ?? amount * 1000
                    );
                }
                // the msat amount rounded up; a sub-sat amount is still an
                // amount
                return {
                    amountSats: Math.max(
                        1,
                        amount,
                        Math.ceil((amountMsat ?? 0) / 1000)
                    ),
                    zeroAmountInvoice: false
                };
            }
            return {
                amountSats:
                    NostrConnectUtils.satsFromRequestedMsat(
                        requestedAmountMsat
                    ),
                zeroAmountInvoice: true
            };
        }

        const fromDecoded =
            NostrConnectUtils.payInvoiceAmountSatsFromDecodedInvoice(
                decodedInvoice
            );
        if (fromDecoded > 0) {
            return { amountSats: fromDecoded, zeroAmountInvoice: false };
        }
        const { amount, amountMsat } =
            await NostrConnectUtils.decodeInvoiceTags(paymentRequest);
        return {
            amountSats: Math.max(
                0,
                amount,
                Math.ceil((amountMsat ?? 0) / 1000)
            ),
            zeroAmountInvoice: false
        };
    }

    static async getPayInvoiceAmountSats(params: {
        paymentRequest: string;
        lightningDecodedPayReq?: any;
        decodedInvoice?: any;
        requestedAmountMsat?: number;
    }): Promise<number> {
        return (await NostrConnectUtils.resolvePayInvoiceAmount(params))
            .amountSats;
    }

    static async pingRelay(relayUrl: string): Promise<{
        status: boolean;
        error?: string | null;
    }> {
        let relay: Relay | undefined;
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        try {
            relay = new Relay(relayUrl);
            const timeout = new Promise<void>((_, reject) => {
                timeoutId = setTimeout(
                    () =>
                        reject(
                            new Error(
                                localeString(
                                    'views.Settings.NostrWalletConnect.connectionTimeout'
                                )
                            )
                        ),
                    5000
                );
            });
            await Promise.race([relay.connect(), timeout]);
            return { status: true, error: null };
        } catch (_e) {
            return {
                status: false,
                error: localeString(
                    'stores.NostrWalletConnectStore.error.failedToConnectRelay',
                    { relayUrl }
                )
            };
        } finally {
            if (timeoutId !== undefined) {
                clearTimeout(timeoutId);
            }
            relay?.close();
        }
    }
}
