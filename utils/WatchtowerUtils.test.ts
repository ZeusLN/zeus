jest.mock('./LocaleUtils');

import { wtclientrpc } from '../proto/lightning';
import {
    canDeactivateWatchtower,
    canReactivateWatchtower,
    normalizeWatchtower,
    parseWatchtowerUri,
    policyTypeLabel,
    requireWatchtowerResult,
    watchtowerErrorMessage
} from './WatchtowerUtils';

const PUBKEY =
    '03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f';

describe('policyTypeLabel', () => {
    it('maps numeric wtclientrpc.PolicyType values to names', () => {
        expect(policyTypeLabel(0)).toBe('LEGACY');
        expect(policyTypeLabel(1)).toBe('ANCHOR');
        expect(policyTypeLabel(2)).toBe('TAPROOT');
    });

    it('keeps string labels from REST and LNC', () => {
        expect(policyTypeLabel('ANCHOR')).toBe('ANCHOR');
    });

    it('shows an unknown number as is and nothing for missing values', () => {
        expect(policyTypeLabel(7)).toBe('7');
        expect(policyTypeLabel(undefined)).toBeNull();
        expect(policyTypeLabel('')).toBeNull();
    });

    it('labels a LEGACY policy decoded by the embedded protobuf codec', () => {
        const encoded = wtclientrpc.Tower.encode(
            wtclientrpc.Tower.create({
                session_info: [
                    {
                        policy_type: wtclientrpc.PolicyType.LEGACY,
                        num_sessions: 1,
                        active_session_candidate: true
                    }
                ]
            })
        ).finish();
        const decoded: any = wtclientrpc.Tower.decode(encoded);

        expect(normalizeWatchtower(decoded).policies[0].policyType).toBe(
            'LEGACY'
        );
    });
});

describe('normalizeWatchtower', () => {
    it('totals per-policy sessions instead of the deprecated count', () => {
        const tower = normalizeWatchtower({
            num_sessions: 0,
            active_session_candidate: true,
            session_info: [
                {
                    policy_type: 'LEGACY',
                    num_sessions: 1,
                    active_session_candidate: true
                },
                {
                    policy_type: 'ANCHOR',
                    num_sessions: '1',
                    active_session_candidate: true
                }
            ]
        });

        expect(tower.sessionCount).toBe(2);
        expect(tower.policies).toHaveLength(2);
    });

    it('falls back to the top-level fields for older responses', () => {
        const tower = normalizeWatchtower({
            num_sessions: 3,
            active_session_candidate: true
        });

        expect(tower.sessionCount).toBe(3);
        expect(tower.status).toBe('active');
        expect(tower.policies).toEqual([]);
    });

    it('reports a mixed status when policies disagree', () => {
        const tower = normalizeWatchtower({
            active_session_candidate: false,
            session_info: [
                { policy_type: 'LEGACY', active_session_candidate: false },
                { policy_type: 'ANCHOR', active_session_candidate: true }
            ]
        });

        expect(tower.status).toBe('mixed');
    });

    it('reports active and inactive from the policies', () => {
        expect(
            normalizeWatchtower({
                active_session_candidate: false,
                session_info: [{ active_session_candidate: true }]
            }).status
        ).toBe('active');
        expect(
            normalizeWatchtower({
                active_session_candidate: true,
                session_info: [{ active_session_candidate: false }]
            }).status
        ).toBe('inactive');
    });

    it('treats a missing or malformed address list as empty', () => {
        expect(normalizeWatchtower({}).addresses).toEqual([]);
        expect(normalizeWatchtower({ addresses: null }).addresses).toEqual([]);
        expect(
            normalizeWatchtower({ addresses: [' ', 'host:9911', 4] }).addresses
        ).toEqual(['host:9911']);
    });
});

describe('tower-wide actions', () => {
    it('offers deactivate while any policy uses the tower', () => {
        expect(canDeactivateWatchtower('active')).toBe(true);
        expect(canDeactivateWatchtower('mixed')).toBe(true);
        expect(canDeactivateWatchtower('inactive')).toBe(false);
    });

    it('offers reactivate while any policy does not', () => {
        expect(canReactivateWatchtower('active')).toBe(false);
        expect(canReactivateWatchtower('mixed')).toBe(true);
        expect(canReactivateWatchtower('inactive')).toBe(true);
    });
});

describe('parseWatchtowerUri', () => {
    it('splits a valid pubkey@host:port', () => {
        expect(
            parseWatchtowerUri(` ${PUBKEY}@tower.example.com:9911 `)
        ).toEqual({ pubkey: PUBKEY, address: 'tower.example.com:9911' });
    });

    it('lowercases the pubkey and accepts IPv6 hosts', () => {
        expect(
            parseWatchtowerUri(`${PUBKEY.toUpperCase()}@[2001:db8::1]:9911`)
        ).toEqual({ pubkey: PUBKEY, address: '[2001:db8::1]:9911' });
    });

    it('rejects input that manual entry would reject', () => {
        expect(parseWatchtowerUri('')).toBeNull();
        expect(parseWatchtowerUri(PUBKEY)).toBeNull();
        expect(parseWatchtowerUri(`${PUBKEY}@bad host:9911`)).toBeNull();
        expect(parseWatchtowerUri(`${PUBKEY}@host:99999`)).toBeNull();
        expect(parseWatchtowerUri(`abc@host:9911`)).toBeNull();
        expect(parseWatchtowerUri('lnbc1...')).toBeNull();
    });
});

describe('requireWatchtowerResult', () => {
    it('throws when the backend does not implement the method', () => {
        expect(() => requireWatchtowerResult(false)).toThrow(
            'views.Tools.watchtowers.operationUnsupported'
        );
    });

    it('passes responses through', () => {
        const response = { towers: [] };
        expect(requireWatchtowerResult(response)).toBe(response);
    });
});

describe('watchtowerErrorMessage', () => {
    it('reads Error and plain-text rejections', () => {
        expect(watchtowerErrorMessage(new Error('boom'))).toBe('boom');
        expect(watchtowerErrorMessage('boom')).toBe('boom');
    });

    it('localizes an inactive client from either form', () => {
        const expected = 'views.Tools.watchtowers.clientNotActive';
        expect(watchtowerErrorMessage('watchtower client not active')).toBe(
            expected
        );
        expect(
            watchtowerErrorMessage(
                Object.assign(new Error('watchtower client not active'), {
                    code: 2
                })
            )
        ).toBe(expected);
    });

    it('falls back to a localized message', () => {
        expect(watchtowerErrorMessage(undefined)).toBe('general.unknownError');
        expect(watchtowerErrorMessage({})).toBe('general.unknownError');
        expect(watchtowerErrorMessage(new Error(''))).toBe(
            'general.unknownError'
        );
    });
});
