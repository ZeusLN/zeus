jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('./TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: { GET: 'get' }
}));

import { ed25519 } from '@noble/curves/ed25519.js';
import { bytesToHex } from '@noble/hashes/utils.js';

import {
    DEFAULT_QUANTUM_TRIPWIRE_URL,
    canonicalTripwireSigningBytes,
    getAddressSecurityCue,
    getChannelCryptoSecurityCue,
    getChannelSecurityCue,
    getSpendModeSecurityCue,
    getTripwireSettingsDiff,
    isAddressTypeWeakened,
    isChannelPolicyWeakened,
    isSpendModeWeakened,
    isTripwireEffectiveActive,
    mergeTripwireCache,
    parseAndVerifyTripwirePayload
} from './QuantumTripwireUtils';

const BASE_PAYLOAD = {
    schemaVersion: 1,
    version: 2,
    active: true,
    level: 'shrincs_advised' as const,
    triggeredAt: '2026-12-21T12:00:00Z',
    updatedAt: '2026-12-21T12:00:00Z',
    reason: 'ECC weakened; switch to SHRINCS.',
    advised: {
        addressType: '6',
        p2mrSpendMode: 'shrincs' as const,
        pqChannelPolicy: 'pq_triple_bagged' as const
    },
    moreInfoUrl: 'https://zeusln.com/pq-advisory'
};

describe('QuantumTripwireUtils', () => {
    it('uses https://tripwire.zeusln.com/pq.json as the ZEUS tripwire endpoint', () => {
        expect(DEFAULT_QUANTUM_TRIPWIRE_URL).toBe(
            'https://tripwire.zeusln.com/pq.json'
        );
    });

    it('parses unsigned HTTPS payload and marks verified=false', () => {
        const { state } = parseAndVerifyTripwirePayload(
            { ...BASE_PAYLOAD, signature: null },
            {},
            '2026-12-21T12:05:00Z'
        );
        expect(state.active).toBe(true);
        expect(state.version).toBe(2);
        expect(state.verified).toBe(false);
        expect(state.checkedAt).toBe('2026-12-21T12:05:00Z');
        expect(state.advised).toEqual({
            addressType: '6',
            p2mrSpendMode: 'shrincs',
            pqChannelPolicy: 'pq_triple_bagged'
        });
    });

    it('verifies a valid Ed25519 signature against a pinned key', () => {
        const privKey = new Uint8Array(32).fill(7);
        const pubKeyHex = bytesToHex(ed25519.getPublicKey(privKey));
        const sigHex = bytesToHex(
            ed25519.sign(canonicalTripwireSigningBytes(BASE_PAYLOAD), privKey)
        );

        const { state } = parseAndVerifyTripwirePayload(
            {
                ...BASE_PAYLOAD,
                signature: {
                    alg: 'ed25519',
                    keyId: 'zeus-pq-tripwire-2026',
                    sigHex
                }
            },
            { 'zeus-pq-tripwire-2026': pubKeyHex }
        );
        expect(state.verified).toBe(true);
        expect(state.active).toBe(true);
    });

    it('rejects tampered payloads when signature keyId is pinned', () => {
        const privKey = new Uint8Array(32).fill(9);
        const pubKeyHex = bytesToHex(ed25519.getPublicKey(privKey));
        const sigHex = bytesToHex(
            ed25519.sign(canonicalTripwireSigningBytes(BASE_PAYLOAD), privKey)
        );

        expect(() =>
            parseAndVerifyTripwirePayload(
                {
                    ...BASE_PAYLOAD,
                    active: false,
                    signature: {
                        alg: 'ed25519',
                        keyId: 'zeus-pq-tripwire-2026',
                        sigHex
                    }
                },
                { 'zeus-pq-tripwire-2026': pubKeyHex }
            )
        ).toThrow(/signature verification failed/i);
    });

    it('rejects non-HTTPS moreInfoUrl and unsupported schemaVersion', () => {
        expect(() =>
            parseAndVerifyTripwirePayload({
                ...BASE_PAYLOAD,
                moreInfoUrl: 'http://insecure.example/advisory'
            })
        ).toThrow(/HTTPS/);

        expect(() =>
            parseAndVerifyTripwirePayload({
                ...BASE_PAYLOAD,
                schemaVersion: 2
            })
        ).toThrow(/schemaVersion/);
    });

    it('enforces monotonic version and sticky active cache semantics', () => {
        const activeV2 = parseAndVerifyTripwirePayload(
            BASE_PAYLOAD,
            {},
            '2026-12-21T12:00:00Z'
        ).state;
        const staleV1 = parseAndVerifyTripwirePayload(
            { ...BASE_PAYLOAD, version: 1, active: false, level: 'normal' },
            {},
            '2026-12-21T12:10:00Z'
        ).state;
        const sameVersionInactive = parseAndVerifyTripwirePayload(
            { ...BASE_PAYLOAD, version: 2, active: false, level: 'normal' },
            {},
            '2026-12-21T12:15:00Z'
        ).state;
        const newerV3Clear = parseAndVerifyTripwirePayload(
            { ...BASE_PAYLOAD, version: 3, active: false, level: 'normal' },
            {},
            '2026-12-21T12:20:00Z'
        ).state;

        // Offline / null incoming preserves active state
        expect(mergeTripwireCache(activeV2, null)?.active).toBe(true);
        // Stale lower version cannot clear active state
        expect(mergeTripwireCache(activeV2, staleV1)?.active).toBe(true);
        expect(mergeTripwireCache(activeV2, staleV1)?.version).toBe(2);
        // Same version cannot clear active state
        expect(mergeTripwireCache(activeV2, sameVersionInactive)?.active).toBe(
            true
        );
        // Strictly newer version can clear active state
        expect(mergeTripwireCache(activeV2, newerV3Clear)?.active).toBe(false);
        expect(mergeTripwireCache(activeV2, newerV3Clear)?.version).toBe(3);
    });

    it('respects tripwireEnabled opt-out even when cached state or simulation is active', () => {
        expect(
            isTripwireEffectiveActive({
                tripwireEnabled: false,
                tripwireSimulatedActive: true,
                tripwireLastState:
                    parseAndVerifyTripwirePayload(BASE_PAYLOAD).state
            })
        ).toBe(false);
        expect(
            isTripwireEffectiveActive({
                tripwireEnabled: true,
                tripwireSimulatedActive: true
            })
        ).toBe(true);
    });

    it('computes settings diff and weakened predicates accurately', () => {
        expect(isAddressTypeWeakened('0')).toBe(true);
        expect(isAddressTypeWeakened('5')).toBe(true);
        expect(isAddressTypeWeakened('7')).toBe(true);
        expect(isAddressTypeWeakened('6')).toBe(false);
        expect(isSpendModeWeakened('ecc')).toBe(true);
        expect(isSpendModeWeakened('shrincs')).toBe(false);
        expect(isChannelPolicyWeakened('hashstone_preferred')).toBe(true);
        expect(isChannelPolicyWeakened('pq_hashcover_tree')).toBe(true);
        expect(isChannelPolicyWeakened('classical')).toBe(true);
        expect(isChannelPolicyWeakened('pq_triple_bagged')).toBe(false);

        const weakDiff = getTripwireSettingsDiff({
            addressType: '0',
            p2mrSpendMode: 'ecc',
            pqChannelPolicy: 'hashstone_preferred'
        });
        expect(weakDiff.hasWeakenedSettings).toBe(true);
        expect(weakDiff.rows.every((r) => r.needsUpgrade)).toBe(true);

        const safeDiff = getTripwireSettingsDiff({
            addressType: '6',
            p2mrSpendMode: 'shrincs',
            pqChannelPolicy: 'pq_triple_bagged'
        });
        expect(safeDiff.hasWeakenedSettings).toBe(false);
        expect(safeDiff.rows.every((r) => !r.needsUpgrade)).toBe(true);
    });

    it('shifts visual security cues when tripwire activates', () => {
        // Normal mode
        expect(getAddressSecurityCue('0', false).filled).toBe(1);
        expect(getAddressSecurityCue('5', false).tone).toBe('green');
        expect(getAddressSecurityCue('6', false).filled).toBe(4);
        expect(getChannelSecurityCue('hashstone_preferred', false).tone).toBe(
            'green'
        );
        expect(getSpendModeSecurityCue('ecc', false).tone).toBe('gold');

        // Tripwire active mode
        expect(getAddressSecurityCue('0', true).filled).toBe(0);
        expect(getAddressSecurityCue('0', true).tone).toBe('danger');
        expect(getAddressSecurityCue('5', true).tone).toBe('amber');
        expect(getAddressSecurityCue('6', true).tone).toBe('green');
        expect(getChannelSecurityCue('hashstone_preferred', true).tone).toBe(
            'amber'
        );
        expect(getChannelSecurityCue('pq_hashcover_tree', true).tone).toBe(
            'amber'
        );
        expect(getChannelSecurityCue('classical', true).tone).toBe('danger');
        expect(getChannelSecurityCue('classical', true).filled).toBe(0);
        expect(getChannelSecurityCue('pq_triple_bagged', true).tone).toBe(
            'green'
        );
        expect(getSpendModeSecurityCue('ecc', true).tone).toBe('amber');
        expect(getSpendModeSecurityCue('shrincs', true).tone).toBe('green');

        // Runtime ChannelCryptoType mapping
        expect(
            getChannelCryptoSecurityCue('p2mr_triple_bagged', false).filled
        ).toBe(4);
        expect(
            getChannelCryptoSecurityCue('p2mr_hashstone_tree', false).filled
        ).toBe(3);
        expect(
            getChannelCryptoSecurityCue('p2mr_hashcover_tree', false).filled
        ).toBe(2);
        expect(getChannelCryptoSecurityCue('p2wsh', false).filled).toBe(1);
        expect(getChannelCryptoSecurityCue('p2wsh', true).tone).toBe('danger');
        expect(getChannelCryptoSecurityCue('p2wsh', true).filled).toBe(0);
        expect(
            getChannelCryptoSecurityCue('p2mr_hashstone_tree', true).tone
        ).toBe('amber');
        expect(
            getChannelCryptoSecurityCue('p2mr_triple_bagged', true).tone
        ).toBe('green');
    });
});
