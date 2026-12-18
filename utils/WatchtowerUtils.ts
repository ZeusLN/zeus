import { localeString } from './LocaleUtils';
import ValidationUtils from './ValidationUtils';

// Shared reading of wtclientrpc.Tower responses for the watchtower screens.
// The backends return towers in different shapes: REST and LNC send policy
// types as strings, embedded LND decodes them as numbers, and uint32 counts
// may arrive as numbers or strings. The top-level num_sessions and
// active_session_candidate fields are deprecated in LND in favour of the
// per-policy session_info entries.

// wtclientrpc.PolicyType, in enum order
const POLICY_TYPES = ['LEGACY', 'ANCHOR', 'TAPROOT'];

export type WatchtowerStatus = 'active' | 'inactive' | 'mixed';

export interface WatchtowerPolicyInfo {
    policyType: string | null;
    activeSessionCandidate: boolean;
    numSessions: number;
}

export interface NormalizedWatchtower {
    addresses: string[];
    policies: WatchtowerPolicyInfo[];
    sessionCount: number;
    status: WatchtowerStatus;
}

const toCount = (value: any): number => {
    const count = Number(value);
    return Number.isFinite(count) && count > 0 ? count : 0;
};

export const policyTypeLabel = (value: any): string | null => {
    if (typeof value === 'number') {
        return POLICY_TYPES[value] ?? `${value}`;
    }
    if (typeof value === 'string' && value.trim()) {
        return value.trim();
    }
    return null;
};

export const normalizeWatchtower = (tower: any): NormalizedWatchtower => {
    const addresses: string[] = Array.isArray(tower?.addresses)
        ? tower.addresses
              .filter((address: any) => typeof address === 'string')
              .map((address: string) => address.trim())
              .filter((address: string) => address.length > 0)
        : [];

    const policies: WatchtowerPolicyInfo[] = Array.isArray(tower?.session_info)
        ? tower.session_info
              .filter((info: any) => info && typeof info === 'object')
              .map((info: any) => ({
                  policyType: policyTypeLabel(info.policy_type),
                  activeSessionCandidate: !!info.active_session_candidate,
                  numSessions: toCount(info.num_sessions)
              }))
        : [];

    // Older responses carry no session_info; only then fall back to the
    // deprecated top-level fields
    if (policies.length === 0) {
        return {
            addresses,
            policies,
            sessionCount: toCount(tower?.num_sessions),
            status: tower?.active_session_candidate ? 'active' : 'inactive'
        };
    }

    const activeCount = policies.filter(
        (policy) => policy.activeSessionCandidate
    ).length;

    return {
        addresses,
        policies,
        sessionCount: policies.reduce(
            (total, policy) => total + policy.numSessions,
            0
        ),
        status:
            activeCount === policies.length
                ? 'active'
                : activeCount === 0
                ? 'inactive'
                : 'mixed'
    };
};

// Deactivation is tower-wide, so it is offered while any policy still uses
// the tower. Re-adding the tower reactivates every policy, so it is offered
// while any policy does not.
export const canDeactivateWatchtower = (status: WatchtowerStatus) =>
    status !== 'inactive';
export const canReactivateWatchtower = (status: WatchtowerStatus) =>
    status !== 'active';

export const watchtowerStatusLabel = (status: WatchtowerStatus) =>
    status === 'active'
        ? localeString('general.active')
        : status === 'mixed'
        ? localeString('views.Tools.watchtowers.status.mixed')
        : localeString('general.inactive');

export const parseWatchtowerUri = (
    input: string
): { pubkey: string; address: string } | null => {
    const value = (input || '').trim();
    const separator = value.indexOf('@');
    if (separator === -1) return null;

    const pubkey = value.slice(0, separator).trim().toLowerCase();
    const address = value.slice(separator + 1).trim();

    if (
        !ValidationUtils.validateNodePubkey(pubkey) ||
        !ValidationUtils.validateNodeHost(address)
    ) {
        return null;
    }
    return { pubkey, address };
};

// BackendUtils.call returns false when the active backend does not implement
// a method. Watchtower adapters resolve to response objects otherwise, so
// false means the operation never ran.
export const requireWatchtowerResult = <T>(result: T | false): T => {
    if (result === false) {
        throw new Error(
            localeString('views.Tools.watchtowers.operationUnsupported')
        );
    }
    return result;
};

export const watchtowerErrorMessage = (error: any): string => {
    const message =
        typeof error === 'string'
            ? error
            : typeof error?.message === 'string'
            ? error.message
            : '';

    if (message.includes('watchtower client not active')) {
        return localeString('views.Tools.watchtowers.clientNotActive');
    }
    return message.trim() || localeString('general.unknownError');
};
