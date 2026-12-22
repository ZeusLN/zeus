import type {
    ChannelCryptoType,
    PqOnionMode,
    PqTransportMode
} from '../ldknode/LdkNode.d';

export const DEFAULT_SHRINCS_ROTATION_THRESHOLD = 32;

export const PQ_CHANNEL_PROTECTION_TIERS = [
    'hashstone_preferred',
    'pq_p521_tree',
    'classical'
] as const;

export type PqChannelProtectionTier =
    typeof PQ_CHANNEL_PROTECTION_TIERS[number];

export const DEFAULT_PQ_CHANNEL_POLICY: PqChannelProtectionTier =
    'hashstone_preferred';

export function normalizePqChannelPolicy(
    value?: string | null
): PqChannelProtectionTier {
    if (
        value &&
        (PQ_CHANNEL_PROTECTION_TIERS as readonly string[]).includes(value)
    ) {
        return value as PqChannelProtectionTier;
    }
    return DEFAULT_PQ_CHANNEL_POLICY;
}

export function isMultiLeafChannelCryptoType(
    cryptoType?: ChannelCryptoType | string | null
): boolean {
    return (
        cryptoType === 'p2mr_hashstone_tree' || cryptoType === 'p2mr_p521_tree'
    );
}

export interface ChannelCryptoDisplay {
    shortBadge: string | null;
    detailLabel: string;
    isPostQuantum: boolean;
    usesShrincs: boolean;
    accentColor: string;
}

const CHANNEL_CRYPTO_DISPLAY: Record<ChannelCryptoType, ChannelCryptoDisplay> =
    {
        p2wsh: {
            shortBadge: null,
            detailLabel: 'P2WSH (SegWit v0)',
            isPostQuantum: false,
            usesShrincs: false,
            accentColor: '#6b7280'
        },
        p2tr: {
            shortBadge: 'P2TR',
            detailLabel: 'P2TR (Taproot)',
            isPostQuantum: false,
            usesShrincs: false,
            accentColor: '#f59e0b'
        },
        p2mr_hashstone_tree: {
            shortBadge: 'Hashstone Tree',
            detailLabel:
                'P2MR Hashstone Tree (secp256k1 + P-521 / Triple-Bagged SHRINCS)',
            isPostQuantum: true,
            usesShrincs: true,
            accentColor: '#10b981'
        },
        p2mr_p521_tree: {
            shortBadge: 'P-521 Tree',
            detailLabel: 'P2MR P-521 Tree (P-521 / P-521 + SHRINCS)',
            isPostQuantum: true,
            usesShrincs: true,
            accentColor: '#7c3aed'
        }
    };

export function getChannelCryptoDisplay(
    cryptoType?: ChannelCryptoType | string | null
): ChannelCryptoDisplay | null {
    if (!cryptoType) return null;
    const key = cryptoType as ChannelCryptoType;
    return CHANNEL_CRYPTO_DISPLAY[key] ?? null;
}

export function getChannelTierTitle(
    cryptoType?: ChannelCryptoType | string | null
): string {
    switch (cryptoType) {
        case 'p2mr_hashstone_tree':
            return 'Double protection';
        case 'p2mr_p521_tree':
            return 'P-521 + SHRINCS';
        case 'p2tr':
            return 'Classical (Taproot)';
        case 'p2wsh':
        case undefined:
        case null:
            return 'Classical (SegWit)';
        default:
            return (
                getChannelCryptoDisplay(cryptoType)?.shortBadge ??
                'Classical (SegWit)'
            );
    }
}

export function isPostQuantumChannelType(
    cryptoType?: ChannelCryptoType | string | null
): boolean {
    return getChannelCryptoDisplay(cryptoType)?.isPostQuantum ?? false;
}

export function usesShrincsFundingKey(
    cryptoType?: ChannelCryptoType | string | null
): boolean {
    return getChannelCryptoDisplay(cryptoType)?.usesShrincs ?? false;
}

/**
 * Returns true when a SHRINCS-bearing PQ channel is running in stateless
 * fallback mode (undefined/null remaining) or has <= threshold compact
 * stateful signatures left and should rotate via a PQ splice (funding_gen + 1).
 */
export function needsShrincsFundingRotation(
    cryptoType?: ChannelCryptoType | string | null,
    shrincsFundingRemaining?: number | null,
    threshold: number = DEFAULT_SHRINCS_ROTATION_THRESHOLD
): boolean {
    if (!usesShrincsFundingKey(cryptoType)) {
        return false;
    }
    if (shrincsFundingRemaining == null) {
        return true;
    }
    return shrincsFundingRemaining <= threshold;
}

export function formatPqTransportMode(mode?: PqTransportMode | null): string {
    switch (mode) {
        case 'pq_preferred_with_fallback':
            return 'PQ Preferred (ML-KEM-768 + fallback)';
        case 'pq_preferred_no_fallback':
            return 'PQ Preferred (ML-KEM-768, no fallback)';
        case 'pq_strict':
            return 'PQ Strict (ML-KEM-768 required)';
        case 'classical_only':
        default:
            return 'Classical only';
    }
}

export function formatPqOnionMode(mode?: PqOnionMode | null): string {
    switch (mode) {
        case 'pq_preferred':
            return 'PQ Preferred (Hybrid ML-KEM-768)';
        case 'pq_strict':
            return 'PQ Strict (Hybrid ML-KEM-768 required)';
        case 'classical_only':
        default:
            return 'Classical only';
    }
}
