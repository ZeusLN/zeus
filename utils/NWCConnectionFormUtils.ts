import { Nip47Method } from '@getalby/sdk';

import NWCConnection, {
    BUDGET_RENEWAL_MS,
    BudgetRenewalType,
    ConnectionPaymentSourceType,
    ExpiryPreset,
    PermissionType,
    TimeUnit
} from '../models/NWCConnection';

import NostrConnectUtils from './NostrConnectUtils';
import ValidationUtils from './ValidationUtils';
import { localeString } from './LocaleUtils';

/**
 * The state of the Add / Edit NWC connection form, and the rules for it.
 *
 * Everything here is plain data in, plain data out: no React, no stores. The
 * screen keeps one NWCConnectionForm in its state, changes it only through
 * these functions, and asks them whether a step can be left and what to save.
 */

// The relay dropdown's value for "Custom": the URL is in customRelayUrl
export const CUSTOM_RELAY = 'custom';

// The expiry option index of a stored expiry whose option cannot be told
// (see NostrConnectUtils.resolveExpiryPreset): the date is kept as it is
export const NO_EXPIRY_PRESET = -1;
export const CUSTOM_EXPIRY_PRESET =
    NostrConnectUtils.EXPIRY_PRESETS.indexOf('custom');
export const CUSTOM_EXPIRY_MIN = 1;
export const CUSTOM_EXPIRY_MAX = 999;

// The budget quick picks, in sats
export const BUDGET_QUICK_PICKS = [10_000, 100_000, 1_000_000];

export type FormStep = 'connection' | 'budget' | 'review';

/**
 * When a budget with this renewal next starts over: one period after the
 * current one began. A new budget, or a changed renewal, starts its period
 * when it is saved, so pass no periodStart for those; a period that is
 * already over starts again at the next payment. Both count from now.
 */
export const nextBudgetRenewal = (
    renewal: BudgetRenewalType,
    periodStart?: Date,
    now: number = Date.now()
): Date | undefined => {
    // a connection saved without a renewal never renews either
    const periodMs =
        renewal && renewal !== BudgetRenewalType.Never
            ? BUDGET_RENEWAL_MS[renewal]
            : undefined;
    if (!periodMs) return undefined;
    // a stored date that cannot be read counts as a period starting now
    const start = periodStart ? new Date(periodStart).getTime() : NaN;
    const end = Number.isFinite(start) ? start + periodMs : 0;
    return new Date(end > now ? end : now + periodMs);
};

export interface NWCConnectionForm {
    name: string;
    // a relay from defaultRelays, or CUSTOM_RELAY
    relay: string;
    customRelayUrl: string;
    permissions: Nip47Method[];
    // null when no permission is selected
    permissionType: PermissionType | null;
    // the balance the connection spends from and receives to
    paymentSource: ConnectionPaymentSourceType;
    budgetSats: number;
    budgetRenewal: BudgetRenewalType;
    expiryPresetIndex: number;
    customExpiryValue: number | null;
    customExpiryUnit: TimeUnit;
    expiresAt: Date | undefined;
}

export interface FormContext {
    defaultRelays: string[];
    // the relay the edited connection is saved with: it stays valid even
    // when it would not pass the check for a new relay (e.g. ws://)
    originalRelayUrl?: string;
    // the largest budget allowed, in sats
    maxBudgetSats: number;
    // the budget the edited connection is saved with: keeping it, or
    // lowering it, is always allowed, even when the balance has dropped
    // below it since. Unset once the payment source changes: that budget
    // was not set against the new balance
    originalBudgetSats?: number;
    // the edited connection can pay with no budget (saved before a budget
    // was required): it can be edited and kept that way
    originalHasNoBudget?: boolean;
    // the edited connection can only sign messages (saved before a wallet
    // permission was required): it can be edited and kept that way
    originalOnlySignsMessages?: boolean;
}

const DEFAULT_EXPIRY_PRESET_INDEX = 0; // 1 week

export const createDefaultForm = (
    defaultRelays: string[]
): NWCConnectionForm => ({
    name: '',
    relay: defaultRelays[0],
    customRelayUrl: '',
    permissions: NostrConnectUtils.getFullAccessPermissions(),
    permissionType: PermissionType.FullAccess,
    paymentSource: 'lightning',
    budgetSats: 0,
    budgetRenewal: BudgetRenewalType.Never,
    expiryPresetIndex: DEFAULT_EXPIRY_PRESET_INDEX,
    customExpiryValue: null,
    customExpiryUnit: NostrConnectUtils.TIME_UNITS[1],
    expiresAt: NostrConnectUtils.getExpiryDateFromPreset(
        DEFAULT_EXPIRY_PRESET_INDEX
    )
});

export const formFromConnection = (
    connection: NWCConnection,
    defaultRelays: string[]
): NWCConnectionForm => {
    const relayUrl = connection.relayUrl || defaultRelays[0];
    const isDefaultRelay = defaultRelays.includes(relayUrl);
    // The option the expiry was saved with. When it cannot be told (an
    // older connection whose expiry matches no preset), no option is
    // selected and the stored date is kept until one is picked.
    const expiryPreset = NostrConnectUtils.resolveExpiryPreset({
        expiresAt: connection.expiresAt,
        createdAt: connection.createdAt,
        expiryPreset: connection.expiryPreset,
        customExpiryValue: connection.customExpiryValue,
        customExpiryUnit: connection.customExpiryUnit
    });
    const permissions = [...connection.permissions];
    return {
        name: connection.name,
        relay: isDefaultRelay ? relayUrl : CUSTOM_RELAY,
        customRelayUrl: isDefaultRelay ? '' : relayUrl,
        permissions,
        permissionType: permissions.length
            ? NostrConnectUtils.determinePermissionType(permissions)
            : null,
        paymentSource: connection.paymentSource || 'lightning',
        budgetSats: connection.maxAmountSats
            ? Math.floor(Number(connection.maxAmountSats))
            : 0,
        budgetRenewal:
            (connection.budgetRenewal as BudgetRenewalType) ||
            BudgetRenewalType.Never,
        expiryPresetIndex: expiryPreset
            ? NostrConnectUtils.EXPIRY_PRESETS.indexOf(expiryPreset)
            : NO_EXPIRY_PRESET,
        customExpiryValue: connection.customExpiryValue || null,
        customExpiryUnit: NostrConnectUtils.normalizeTimeUnit(
            connection.customExpiryUnit
        ),
        expiresAt: connection.expiresAt
            ? new Date(connection.expiresAt)
            : undefined
    };
};

// Derived values

export const isCustomRelay = (form: NWCConnectionForm) =>
    form.relay === CUSTOM_RELAY;

export const getRelayUrl = (form: NWCConnectionForm) =>
    isCustomRelay(form) ? form.customRelayUrl.trim() : form.relay;

export const canPay = (form: NWCConnectionForm) =>
    NostrConnectUtils.hasPaymentPermissions(form.permissions);

export const isCustomExpiry = (form: NWCConnectionForm) =>
    form.expiryPresetIndex === CUSTOM_EXPIRY_PRESET;

export const getExpiryPreset = (
    form: NWCConnectionForm
): ExpiryPreset | undefined =>
    NostrConnectUtils.EXPIRY_PRESETS[form.expiryPresetIndex];

/** The steps of the create flow: the budget only for a connection that can pay. */
export const getSteps = (form: NWCConnectionForm): FormStep[] =>
    canPay(form)
        ? ['connection', 'budget', 'review']
        : ['connection', 'review'];

// Validation

export const isValidRelayUrl = (url: string, context: FormContext) =>
    (!!context.originalRelayUrl && url === context.originalRelayUrl) ||
    ValidationUtils.isValidNwcServiceRelayUrl(url);

/** Whether Sign Message is the only permission. */
export const onlySignsMessages = (form: NWCConnectionForm): boolean =>
    form.permissions.includes('sign_message') &&
    NostrConnectUtils.withoutSignMessage(form.permissions).length === 0;

/**
 * Why step 1 (name, relay, permissions) cannot be left, or undefined when
 * it can. Duplicate names and an unreachable relay need the store and the
 * network, so the screen checks them when Continue is pressed.
 */
export const getConnectionError = (
    form: NWCConnectionForm,
    context: FormContext
): string | undefined => {
    if (!form.name.trim()) {
        return localeString(
            'stores.NostrWalletConnectStore.error.connectionNameRequired'
        );
    }
    if (isCustomRelay(form)) {
        const url = getRelayUrl(form);
        if (!url || !isValidRelayUrl(url, context)) {
            return localeString(
                'views.Settings.NostrWalletConnect.validation.invalidRelay'
            );
        }
    }
    // Sign Message is an add-on: it needs a wallet permission with it,
    // unless the connection was already saved without one
    if (
        NostrConnectUtils.withoutSignMessage(form.permissions).length === 0 &&
        !(context.originalOnlySignsMessages && onlySignsMessages(form))
    ) {
        return localeString(
            'views.Settings.NostrWalletConnect.validation.permissionsRequired'
        );
    }
    return undefined;
};

/**
 * Whether a budget is allowed: up to the largest budget, or, when editing,
 * up to the budget the connection is saved with.
 */
export const isWithinBudgetLimit = (
    sats: number,
    context: Pick<FormContext, 'maxBudgetSats' | 'originalBudgetSats'>
): boolean =>
    sats <= context.maxBudgetSats ||
    (!!context.originalBudgetSats && sats <= context.originalBudgetSats);

export const getBudgetError = (
    form: NWCConnectionForm,
    context: FormContext
): string | undefined => {
    if (!canPay(form)) return undefined;
    if (form.budgetSats <= 0) {
        if (context.originalHasNoBudget) return undefined;
        return localeString(
            'views.Settings.NostrWalletConnect.validation.budgetRequired'
        );
    }
    if (!isWithinBudgetLimit(form.budgetSats, context)) {
        return localeString(
            'views.Settings.NostrWalletConnect.validation.budgetAboveLimit'
        );
    }
    return undefined;
};

export const getExpiryError = (form: NWCConnectionForm): string | undefined => {
    if (!isCustomExpiry(form)) return undefined;
    const value = form.customExpiryValue;
    if (!value || value < CUSTOM_EXPIRY_MIN) {
        return localeString('cashu.invalidDurationNumber');
    }
    if (value > CUSTOM_EXPIRY_MAX) {
        return localeString('cashu.durationTooLong');
    }
    return undefined;
};

export const getStepError = (
    step: FormStep,
    form: NWCConnectionForm,
    context: FormContext
): string | undefined => {
    switch (step) {
        case 'connection':
            return getConnectionError(form, context);
        case 'budget':
            return getBudgetError(form, context);
        case 'review':
            return getExpiryError(form);
    }
};

export const getFormError = (
    form: NWCConnectionForm,
    context: FormContext
): string | undefined =>
    getConnectionError(form, context) ||
    getBudgetError(form, context) ||
    getExpiryError(form);

// Updates

/**
 * A connection that can no longer pay has no budget: a later change that
 * adds paying back starts from an empty budget, which has to be set again.
 */
const withPermissions = (
    form: NWCConnectionForm,
    permissions: Nip47Method[],
    permissionType: PermissionType | null
): NWCConnectionForm => ({
    ...form,
    permissions,
    permissionType,
    budgetSats: NostrConnectUtils.hasPaymentPermissions(permissions)
        ? form.budgetSats
        : 0
});

/**
 * Picks an access level: one of the presets, or Custom, which starts from
 * the permissions selected so far. Picking the selected one again turns it
 * off, leaving no access level (Sign Message, an add-on, is kept).
 */
export const selectPermissionType = (
    form: NWCConnectionForm,
    permissionType: PermissionType
): NWCConnectionForm => {
    if (form.permissionType === permissionType) {
        const permissions = NostrConnectUtils.withPreservedSignMessage(
            [],
            form.permissions
        );
        return withPermissions(form, permissions, null);
    }
    const { permissions } = NostrConnectUtils.getPermissionsForType(
        permissionType,
        form.permissions
    );
    return withPermissions(form, permissions, permissionType);
};

/**
 * Turns one permission on or off. The access level is worked out from the
 * permissions, so the preset switches follow; with no wallet permission
 * left (Sign Message alone) there is none.
 */
export const togglePermission = (
    form: NWCConnectionForm,
    permission: Nip47Method
): NWCConnectionForm => {
    const permissions = form.permissions.includes(permission)
        ? form.permissions.filter((p) => p !== permission)
        : [...form.permissions, permission];
    return withPermissions(
        form,
        permissions,
        NostrConnectUtils.withoutSignMessage(permissions).length
            ? NostrConnectUtils.determinePermissionType(permissions)
            : null
    );
};

/**
 * A budget in whole sats. The amount keypad can give fractional sats (BTC or
 * fiat input), and a budget is never rounded up past what was entered.
 */
export const toBudgetSats = (satAmount: string | number): number => {
    const sats = Number(satAmount);
    return Number.isFinite(sats) && sats > 0 ? Math.floor(sats) : 0;
};

export const setBudget = (
    form: NWCConnectionForm,
    satAmount: string | number
): NWCConnectionForm => ({ ...form, budgetSats: toBudgetSats(satAmount) });

export const selectExpiryPreset = (
    form: NWCConnectionForm,
    expiryPresetIndex: number
): NWCConnectionForm => {
    const custom = expiryPresetIndex === CUSTOM_EXPIRY_PRESET;
    return {
        ...form,
        expiryPresetIndex,
        customExpiryValue: custom ? form.customExpiryValue : null,
        expiresAt: NostrConnectUtils.getExpiryDateFromPreset(
            expiryPresetIndex,
            form.customExpiryValue || undefined,
            form.customExpiryUnit
        )
    };
};

/** Takes the digits of the custom expiry input; out of range values are kept so they can be shown as an error. */
export const setCustomExpiry = (
    form: NWCConnectionForm,
    { value, unit }: { value?: string; unit?: TimeUnit }
): NWCConnectionForm => {
    const digits = value !== undefined ? value.replace(/[^0-9]/g, '') : null;
    const customExpiryValue =
        digits === null
            ? form.customExpiryValue
            : digits
            ? parseInt(digits, 10)
            : null;
    const customExpiryUnit = unit || form.customExpiryUnit;
    return {
        ...form,
        customExpiryValue,
        customExpiryUnit,
        expiresAt: NostrConnectUtils.getExpiryDateFromPreset(
            form.expiryPresetIndex,
            customExpiryValue || undefined,
            customExpiryUnit
        )
    };
};

// Saving

/**
 * The fields of the form as they are saved, to compare an edited form with
 * the connection it was loaded from.
 */
const savedFields = (form: NWCConnectionForm) => ({
    name: form.name.trim(),
    relayUrl: getRelayUrl(form),
    permissions: [...form.permissions].sort(),
    paymentSource: form.paymentSource,
    budgetSats: canPay(form) ? form.budgetSats : 0,
    budgetRenewal: form.budgetRenewal,
    expiresAt: form.expiresAt?.getTime(),
    expiryPresetIndex: form.expiryPresetIndex,
    customExpiryValue: isCustomExpiry(form)
        ? form.customExpiryValue
        : undefined,
    customExpiryUnit: isCustomExpiry(form) ? form.customExpiryUnit : undefined
});

export const hasChanges = (
    form: NWCConnectionForm,
    original: NWCConnectionForm
): boolean =>
    JSON.stringify(savedFields(form)) !== JSON.stringify(savedFields(original));

export const isRelayChanged = (
    form: NWCConnectionForm,
    original: NWCConnectionForm
): boolean => getRelayUrl(form) !== getRelayUrl(original);

/** Whether an edited connection can pay with no budget, as it was saved. */
export const hasNoBudget = (form: NWCConnectionForm) =>
    canPay(form) && form.budgetSats <= 0;

/**
 * The params of NostrWalletConnectStore.createConnection, or of
 * updateConnection when editing. Permissions and budget always go in the
 * same call: a connection that can pay without a budget has no limit.
 */
export const buildConnectionParams = (
    form: NWCConnectionForm,
    { isEdit }: { isEdit: boolean }
) => {
    const params: any = {
        name: form.name.trim(),
        relayUrl: getRelayUrl(form),
        permissions: form.permissions,
        paymentSource: form.paymentSource,
        budgetRenewal: form.budgetRenewal,
        // A preset counts from when the connection is created, not from
        // when the form was opened. An edit keeps the date it was given.
        expiresAt: isEdit
            ? form.expiresAt
            : NostrConnectUtils.getExpiryDateFromPreset(
                  form.expiryPresetIndex,
                  form.customExpiryValue || undefined,
                  form.customExpiryUnit
              )
    };

    const budget = canPay(form) && form.budgetSats > 0 ? form.budgetSats : 0;
    if (isEdit) {
        params.maxAmountSats = budget || undefined;
    } else if (budget) {
        params.budgetAmount = budget;
    }

    // Unset when the stored expiry is kept and its option is unknown
    const expiryPreset = getExpiryPreset(form);
    if (expiryPreset) params.expiryPreset = expiryPreset;
    if (isCustomExpiry(form)) {
        params.customExpiryValue = form.customExpiryValue;
        params.customExpiryUnit = form.customExpiryUnit;
    } else if (isEdit) {
        params.customExpiryValue = undefined;
        params.customExpiryUnit = undefined;
    }

    return params;
};
