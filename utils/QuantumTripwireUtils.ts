import { ed25519 } from '@noble/curves/ed25519.js';
import { hexToBytes, utf8ToBytes } from '@noble/hashes/utils.js';

import type { ChannelCryptoType } from '../ldknode/LdkNode.d';
import {
    PqChannelProtectionTier,
    normalizePqChannelPolicy
} from './ChannelCryptoUtils';
import { localeString } from './LocaleUtils';
import { doTorRequest, RequestMethod } from './TorUtils';

export const DEFAULT_QUANTUM_TRIPWIRE_URL =
    'https://tripwire.zeusln.com/pq.json';
export const TRIPWIRE_REQUEST_TIMEOUT_MS = 8000;
export const TRIPWIRE_SIGNING_DOMAIN = 'ZEUS-PQ-TRIPWIRE-V1\n';

export interface QuantumTripwireSignature {
    alg: 'ed25519';
    keyId: string;
    sigHex: string;
}

export interface QuantumTripwireAdvisedSettings {
    addressType: string;
    p2mrSpendMode: 'ecc' | 'shrincs';
    pqChannelPolicy: PqChannelProtectionTier;
}

export interface QuantumTripwirePayload {
    schemaVersion: number;
    version: number;
    active: boolean;
    level: 'normal' | 'shrincs_advised';
    triggeredAt: string | null;
    updatedAt: string;
    reason: string;
    advised: QuantumTripwireAdvisedSettings;
    moreInfoUrl?: string | null;
    signature?: QuantumTripwireSignature | null;
}

export interface QuantumTripwireCachedState {
    version: number;
    active: boolean;
    level: 'normal' | 'shrincs_advised';
    triggeredAt: string | null;
    updatedAt: string;
    reason: string;
    advised: QuantumTripwireAdvisedSettings;
    moreInfoUrl?: string | null;
    checkedAt: string;
    verified: boolean;
}

export interface PostQuantumSettingsConfig {
    addressType?: string;
    p2mrUpgradePromptDismissed?: boolean;
    tripwireEnabled?: boolean;
    tripwireSimulatedActive?: boolean;
    tripwireLastState?: QuantumTripwireCachedState | null;
    tripwireDismissedVersion?: number | null;
}

export const DEFAULT_ADVISED_SETTINGS: QuantumTripwireAdvisedSettings = {
    addressType: '6',
    p2mrSpendMode: 'shrincs',
    pqChannelPolicy: 'pq_triple_bagged'
};

// Pinned ZEUS tripwire Ed25519 public keys (hex-encoded 32-byte keys).
// Populate when the production signing key is provisioned; unsigned payloads
// remain supported as unverified HTTPS advisories.
export const PINNED_TRIPWIRE_PUBKEYS: Record<string, string> = {};

const HEX_64_BYTES_RE = /^[0-9a-fA-F]{128}$/;

function canonicalizeValue(value: unknown): unknown {
    if (Array.isArray(value)) {
        return value.map(canonicalizeValue);
    }
    if (value && typeof value === 'object') {
        const sorted: Record<string, unknown> = {};
        const keys = Object.keys(value as Record<string, unknown>).sort();
        for (const key of keys) {
            const entry = (value as Record<string, unknown>)[key];
            if (entry !== undefined) {
                sorted[key] = canonicalizeValue(entry);
            }
        }
        return sorted;
    }
    return value;
}

export function canonicalTripwireSigningBytes(
    payload: Omit<QuantumTripwirePayload, 'signature'>
): Uint8Array {
    const body = JSON.stringify(canonicalizeValue(payload));
    return utf8ToBytes(`${TRIPWIRE_SIGNING_DOMAIN}${body}`);
}

export function isValidHttpsUrl(raw?: string | null): boolean {
    if (!raw || typeof raw !== 'string') return false;
    try {
        const parsed = new URL(raw.trim());
        return parsed.protocol === 'https:';
    } catch {
        return false;
    }
}

export interface ParsedTripwireResult {
    state: QuantumTripwireCachedState;
}

export function parseAndVerifyTripwirePayload(
    raw: unknown,
    pinnedKeys: Record<string, string> = PINNED_TRIPWIRE_PUBKEYS,
    nowIso: string = new Date().toISOString()
): ParsedTripwireResult {
    if (!raw || typeof raw !== 'object') {
        throw new Error('Invalid tripwire payload: expected JSON object');
    }
    const obj = raw as Record<string, unknown>;

    if (obj.schemaVersion !== 1) {
        throw new Error(
            `Unsupported tripwire schemaVersion: ${String(obj.schemaVersion)}`
        );
    }
    if (
        typeof obj.version !== 'number' ||
        !Number.isInteger(obj.version) ||
        obj.version < 1
    ) {
        throw new Error('Invalid tripwire version');
    }
    if (typeof obj.active !== 'boolean') {
        throw new Error('Invalid tripwire active flag');
    }
    if (obj.level !== 'normal' && obj.level !== 'shrincs_advised') {
        throw new Error('Invalid tripwire level');
    }
    if (obj.triggeredAt !== null && typeof obj.triggeredAt !== 'string') {
        throw new Error('Invalid tripwire triggeredAt');
    }
    if (typeof obj.updatedAt !== 'string' || !obj.updatedAt.trim()) {
        throw new Error('Invalid tripwire updatedAt');
    }
    if (typeof obj.reason !== 'string') {
        throw new Error('Invalid tripwire reason');
    }

    const rawAdvised =
        obj.advised && typeof obj.advised === 'object'
            ? (obj.advised as Record<string, unknown>)
            : {};
    const advised: QuantumTripwireAdvisedSettings = {
        addressType:
            typeof rawAdvised.addressType === 'string' &&
            rawAdvised.addressType.trim()
                ? rawAdvised.addressType.trim()
                : DEFAULT_ADVISED_SETTINGS.addressType,
        p2mrSpendMode:
            rawAdvised.p2mrSpendMode === 'ecc' ||
            rawAdvised.p2mrSpendMode === 'shrincs'
                ? rawAdvised.p2mrSpendMode
                : DEFAULT_ADVISED_SETTINGS.p2mrSpendMode,
        pqChannelPolicy:
            typeof rawAdvised.pqChannelPolicy === 'string'
                ? normalizePqChannelPolicy(rawAdvised.pqChannelPolicy)
                : DEFAULT_ADVISED_SETTINGS.pqChannelPolicy
    };

    let moreInfoUrl: string | null = null;
    if (typeof obj.moreInfoUrl === 'string' && obj.moreInfoUrl.trim()) {
        if (!isValidHttpsUrl(obj.moreInfoUrl)) {
            throw new Error('Invalid tripwire moreInfoUrl: must be HTTPS');
        }
        moreInfoUrl = obj.moreInfoUrl.trim();
    }

    let verified = false;
    if (obj.signature !== undefined && obj.signature !== null) {
        if (typeof obj.signature !== 'object') {
            throw new Error('Invalid tripwire signature object');
        }
        const sig = obj.signature as Record<string, unknown>;
        if (
            sig.alg !== 'ed25519' ||
            typeof sig.keyId !== 'string' ||
            !sig.keyId.trim() ||
            typeof sig.sigHex !== 'string' ||
            !HEX_64_BYTES_RE.test(sig.sigHex)
        ) {
            throw new Error('Malformed tripwire Ed25519 signature');
        }
        const pinnedPubkeyHex = pinnedKeys[sig.keyId];
        if (pinnedPubkeyHex) {
            const payloadWithoutSig: Record<string, unknown> = { ...obj };
            delete payloadWithoutSig.signature;
            const message = canonicalTripwireSigningBytes(
                payloadWithoutSig as Omit<QuantumTripwirePayload, 'signature'>
            );
            const ok = ed25519.verify(
                hexToBytes(sig.sigHex),
                message,
                hexToBytes(pinnedPubkeyHex)
            );
            if (!ok) {
                throw new Error(
                    `Tripwire Ed25519 signature verification failed for keyId=${sig.keyId}`
                );
            }
            verified = true;
        }
    }

    return {
        state: {
            version: obj.version,
            active: obj.active,
            level: obj.level,
            triggeredAt: obj.triggeredAt as string | null,
            updatedAt: obj.updatedAt,
            reason: obj.reason,
            advised,
            moreInfoUrl,
            checkedAt: nowIso,
            verified
        }
    };
}

export function mergeTripwireCache(
    previous: QuantumTripwireCachedState | null | undefined,
    incoming: QuantumTripwireCachedState | null | undefined
): QuantumTripwireCachedState | null {
    if (!incoming) {
        return previous ?? null;
    }
    if (!previous) {
        return incoming;
    }
    if (incoming.version < previous.version) {
        return {
            ...previous,
            checkedAt: incoming.checkedAt
        };
    }
    if (
        incoming.version === previous.version &&
        previous.active &&
        !incoming.active
    ) {
        // Require strictly newer version to clear an already-active alert.
        return {
            ...previous,
            checkedAt: incoming.checkedAt
        };
    }
    return incoming;
}

export async function fetchQuantumTripwireStatus(options?: {
    useTor?: boolean;
    pinnedKeys?: Record<string, string>;
    timeoutMs?: number;
}): Promise<QuantumTripwireCachedState> {
    const url = DEFAULT_QUANTUM_TRIPWIRE_URL;

    const timeoutMs = options?.timeoutMs ?? TRIPWIRE_REQUEST_TIMEOUT_MS;
    let parsedJson: unknown;

    if (options?.useTor) {
        const res = await doTorRequest(
            url,
            RequestMethod.GET,
            JSON.stringify({ Accept: 'application/json' }),
            undefined,
            undefined,
            undefined
        );
        parsedJson = typeof res === 'string' ? JSON.parse(res) : res;
    } else {
        const controller =
            typeof AbortController !== 'undefined'
                ? new AbortController()
                : null;
        const timer = controller
            ? setTimeout(() => controller.abort(), timeoutMs)
            : null;
        try {
            const response = await fetch(url, {
                method: 'GET',
                headers: { Accept: 'application/json' },
                signal: controller?.signal
            });
            if (!response.ok) {
                throw new Error(
                    `Tripwire HTTP error: ${response.status} ${response.statusText}`
                );
            }
            parsedJson = await response.json();
        } finally {
            if (timer) clearTimeout(timer);
        }
    }

    const { state } = parseAndVerifyTripwirePayload(
        parsedJson,
        options?.pinnedKeys ?? PINNED_TRIPWIRE_PUBKEYS
    );
    return state;
}

export function isTripwireEnabled(
    postQuantum?: PostQuantumSettingsConfig | null
): boolean {
    return postQuantum?.tripwireEnabled !== false;
}

export function isTripwireEffectiveActive(
    postQuantum?: PostQuantumSettingsConfig | null
): boolean {
    if (!isTripwireEnabled(postQuantum)) {
        return false;
    }
    return Boolean(
        postQuantum?.tripwireSimulatedActive ||
            postQuantum?.tripwireLastState?.active
    );
}

export function getEffectiveTripwireVersion(
    postQuantum?: PostQuantumSettingsConfig | null
): number {
    if (postQuantum?.tripwireSimulatedActive) {
        return -1;
    }
    return postQuantum?.tripwireLastState?.version ?? 0;
}

export function getEffectiveTripwireAdvised(
    postQuantum?: PostQuantumSettingsConfig | null
): QuantumTripwireAdvisedSettings {
    if (postQuantum?.tripwireSimulatedActive) {
        return DEFAULT_ADVISED_SETTINGS;
    }
    return postQuantum?.tripwireLastState?.advised ?? DEFAULT_ADVISED_SETTINGS;
}

export function getEffectiveTripwireReason(
    postQuantum?: PostQuantumSettingsConfig | null
): string {
    const serverReason = postQuantum?.tripwireLastState?.reason?.trim();
    if (!postQuantum?.tripwireSimulatedActive && serverReason) {
        return serverReason;
    }
    return localeString('views.Settings.PostQuantum.tripwire.defaultReason');
}

export function isAddressTypeWeakened(addressType?: string | null): boolean {
    return addressType !== '6';
}

export function isSpendModeWeakened(
    spendMode?: 'ecc' | 'p521' | 'shrincs' | null
): boolean {
    return spendMode !== 'shrincs';
}

export function isChannelPolicyWeakened(
    policy?: PqChannelProtectionTier | string | null
): boolean {
    return normalizePqChannelPolicy(policy) !== 'pq_triple_bagged';
}

export function isCloseLeafWeakened(
    leaf?: 'normal' | 'shrincs' | null
): boolean {
    return leaf !== 'shrincs';
}

export interface TripwireSettingDiffRow {
    key: 'addressType' | 'p2mrSpendMode' | 'pqChannelPolicy';
    settingLabel: string;
    currentLabel: string;
    advisedLabel: string;
    needsUpgrade: boolean;
}

export function formatAddressTypeLabel(addressType?: string | null): string {
    switch (addressType) {
        case '5':
            return localeString('views.Receive.p2mrKey');
        case '7':
            return localeString('views.Receive.p2mrLowestFeeKey');
        case '6':
            return localeString('views.Receive.p2mrTripleKey');
        default:
            return localeString('views.Receive.p2wkhKey');
    }
}

export function formatSpendModeLabel(
    spendMode?: 'ecc' | 'p521' | 'shrincs' | null
): string {
    return spendMode === 'shrincs'
        ? localeString('views.Send.p2mrSpendLeaf.shrincsTitle')
        : localeString('views.Send.p2mrSpendLeaf.normalTitle');
}

export function formatChannelPolicyLabel(
    policy?: PqChannelProtectionTier | string | null
): string {
    const normalized = normalizePqChannelPolicy(policy);
    if (normalized === 'pq_triple_bagged') {
        return localeString('views.Channels.protection.alwaysShrincs.title');
    }
    if (normalized === 'pq_hashcover_tree') {
        return localeString('views.Channels.protection.lowestFee.title');
    }
    if (normalized === 'classical') {
        return localeString('views.Channels.protection.classical.title');
    }
    return localeString('views.Channels.protection.doubleProtection.title');
}

export function getTripwireSettingsDiff(params: {
    addressType?: string | null;
    p2mrSpendMode?: string | null;
    pqChannelPolicy?: PqChannelProtectionTier | string | null;
    advised?: QuantumTripwireAdvisedSettings;
}): {
    hasWeakenedSettings: boolean;
    rows: TripwireSettingDiffRow[];
} {
    const advised = params.advised ?? DEFAULT_ADVISED_SETTINGS;
    const currentAddress = params.addressType || '5';
    const currentSpend = params.p2mrSpendMode === 'shrincs' ? 'shrincs' : 'ecc';
    const currentChannel = normalizePqChannelPolicy(params.pqChannelPolicy);

    const rows: TripwireSettingDiffRow[] = [
        {
            key: 'addressType',
            settingLabel: localeString('views.Receive.addressType'),
            currentLabel: formatAddressTypeLabel(currentAddress),
            advisedLabel: formatAddressTypeLabel(advised.addressType),
            needsUpgrade: currentAddress !== advised.addressType
        },
        {
            key: 'p2mrSpendMode',
            settingLabel: localeString(
                'views.Settings.PostQuantum.spendLeafTitle'
            ),
            currentLabel: formatSpendModeLabel(currentSpend),
            advisedLabel: formatSpendModeLabel(advised.p2mrSpendMode),
            needsUpgrade: currentSpend !== advised.p2mrSpendMode
        },
        {
            key: 'pqChannelPolicy',
            settingLabel: localeString('views.Channels.protection.title'),
            currentLabel: formatChannelPolicyLabel(currentChannel),
            advisedLabel: formatChannelPolicyLabel(advised.pqChannelPolicy),
            needsUpgrade: currentChannel !== advised.pqChannelPolicy
        }
    ];

    return {
        hasWeakenedSettings: rows.some((r) => r.needsUpgrade),
        rows
    };
}

export type SecurityCueTone = 'muted' | 'gold' | 'green' | 'amber' | 'danger';

export interface SecurityCueSpec {
    filled: number;
    total: number;
    tone: SecurityCueTone;
    iconName: 'verified-user' | 'warning' | 'error' | 'security' | 'shield';
    labelKey: string;
}

export function getAddressSecurityCue(
    addressType: string,
    tripwireActive: boolean
): SecurityCueSpec {
    if (tripwireActive) {
        switch (addressType) {
            case '6':
                return {
                    filled: 4,
                    total: 4,
                    tone: 'green',
                    iconName: 'verified-user',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.quantumSafeShrincs'
                };
            case '5':
                return {
                    filled: 2,
                    total: 4,
                    tone: 'amber',
                    iconName: 'warning',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.eccLeafWeakened'
                };
            case '7':
                return {
                    filled: 1,
                    total: 4,
                    tone: 'amber',
                    iconName: 'warning',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.eccLeafWeakened'
                };
            default:
                return {
                    filled: 0,
                    total: 4,
                    tone: 'danger',
                    iconName: 'error',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.vulnerableEccOnly'
                };
        }
    }

    switch (addressType) {
        case '6':
            return {
                filled: 4,
                total: 4,
                tone: 'green',
                iconName: 'verified-user',
                labelKey:
                    'views.Settings.PostQuantum.securityCues.fullHashBasedPq'
            };
        case '5':
            return {
                filled: 3,
                total: 4,
                tone: 'green',
                iconName: 'security',
                labelKey:
                    'views.Settings.PostQuantum.securityCues.twoCurvePqBackup'
            };
        case '7':
            return {
                filled: 2,
                total: 4,
                tone: 'gold',
                iconName: 'shield',
                labelKey: 'views.Settings.PostQuantum.securityCues.eccPqBackup'
            };
        default:
            return {
                filled: 1,
                total: 4,
                tone: 'muted',
                iconName: 'shield',
                labelKey:
                    'views.Settings.PostQuantum.securityCues.classicalOnly'
            };
    }
}

export function getChannelSecurityCue(
    policy: PqChannelProtectionTier,
    tripwireActive: boolean
): SecurityCueSpec {
    if (tripwireActive) {
        switch (policy) {
            case 'pq_triple_bagged':
                return {
                    filled: 4,
                    total: 4,
                    tone: 'green',
                    iconName: 'verified-user',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.quantumSafeShrincs'
                };
            case 'hashstone_preferred':
                return {
                    filled: 2,
                    total: 4,
                    tone: 'amber',
                    iconName: 'warning',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.eccLeafWeakened'
                };
            case 'pq_hashcover_tree':
                return {
                    filled: 1,
                    total: 4,
                    tone: 'amber',
                    iconName: 'warning',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.eccLeafWeakened'
                };
            default:
                return {
                    filled: 0,
                    total: 4,
                    tone: 'danger',
                    iconName: 'error',
                    labelKey:
                        'views.Settings.PostQuantum.securityCues.vulnerableEccOnly'
                };
        }
    }

    switch (policy) {
        case 'pq_triple_bagged':
            return {
                filled: 4,
                total: 4,
                tone: 'green',
                iconName: 'verified-user',
                labelKey:
                    'views.Settings.PostQuantum.securityCues.fullHashBasedPq'
            };
        case 'hashstone_preferred':
            return {
                filled: 3,
                total: 4,
                tone: 'green',
                iconName: 'security',
                labelKey:
                    'views.Settings.PostQuantum.securityCues.twoCurvePqBackup'
            };
        case 'pq_hashcover_tree':
            return {
                filled: 2,
                total: 4,
                tone: 'gold',
                iconName: 'shield',
                labelKey:
                    'views.Settings.PostQuantum.securityCues.oneCurvePqBackup'
            };
        default:
            return {
                filled: 1,
                total: 4,
                tone: 'muted',
                iconName: 'shield',
                labelKey:
                    'views.Settings.PostQuantum.securityCues.classicalOnly'
            };
    }
}

export function getChannelCryptoSecurityCue(
    cryptoType?: ChannelCryptoType | string | null,
    tripwireActive: boolean = false
): SecurityCueSpec {
    switch (cryptoType) {
        case 'p2mr_triple_bagged':
        case 'p2mr_shrincs':
        case 'p2mr_p521_shrincs':
        case 'p2mr_hybrid':
        case 'p2mr_musig2':
            return getChannelSecurityCue('pq_triple_bagged', tripwireActive);
        case 'p2mr_hashstone_tree':
            return getChannelSecurityCue('hashstone_preferred', tripwireActive);
        case 'p2mr_hashcover_tree':
            return getChannelSecurityCue('pq_hashcover_tree', tripwireActive);
        case 'p2mr_ecc_p521':
        case 'p2mr_p521':
            return tripwireActive
                ? {
                      filled: 0,
                      total: 4,
                      tone: 'danger',
                      iconName: 'error',
                      labelKey:
                          'views.Settings.PostQuantum.securityCues.vulnerableEccOnly'
                  }
                : {
                      filled: 1,
                      total: 4,
                      tone: 'gold',
                      iconName: 'shield',
                      labelKey:
                          'views.Settings.PostQuantum.securityCues.classicalOnly'
                  };
        default:
            return getChannelSecurityCue('classical', tripwireActive);
    }
}

export function getSpendModeSecurityCue(
    mode: 'ecc' | 'shrincs',
    tripwireActive: boolean
): SecurityCueSpec {
    if (mode === 'shrincs') {
        return {
            filled: 2,
            total: 2,
            tone: 'green',
            iconName: 'verified-user',
            labelKey: tripwireActive
                ? 'views.Settings.PostQuantum.securityCues.quantumSafeShrincs'
                : 'views.Settings.PostQuantum.securityCues.hashBasedPq'
        };
    }
    if (tripwireActive) {
        return {
            filled: 0,
            total: 2,
            tone: 'amber',
            iconName: 'warning',
            labelKey: 'views.Settings.PostQuantum.securityCues.eccLeafWeakened'
        };
    }
    return {
        filled: 1,
        total: 2,
        tone: 'gold',
        iconName: 'shield',
        labelKey: 'views.Settings.PostQuantum.securityCues.lowerFeesEcc'
    };
}
