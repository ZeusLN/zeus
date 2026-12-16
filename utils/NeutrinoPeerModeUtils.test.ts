import {
    dontAllowOtherPeersKey,
    getDontAllowOtherPeers
} from './NeutrinoPeerModeUtils';

describe('getDontAllowOtherPeers', () => {
    it('reads each network its own flag', () => {
        const settings = {
            dontAllowOtherPeers: false,
            dontAllowOtherPeersMainnet: true,
            dontAllowOtherPeersTestnet: false
        };
        expect(getDontAllowOtherPeers(settings, false)).toBe(true);
        expect(getDontAllowOtherPeers(settings, true)).toBe(false);
    });

    it('falls back to the shared flag of older settings', () => {
        expect(
            getDontAllowOtherPeers({ dontAllowOtherPeers: true }, true)
        ).toBe(true);
        expect(
            getDontAllowOtherPeers(
                {
                    dontAllowOtherPeers: true,
                    dontAllowOtherPeersMainnet: false
                },
                true
            )
        ).toBe(true);
    });

    it('allows other peers when nothing is set', () => {
        expect(getDontAllowOtherPeers(undefined, false)).toBe(false);
        expect(getDontAllowOtherPeers({}, true)).toBe(false);
    });
});

describe('dontAllowOtherPeersKey', () => {
    it('names the flag of the network', () => {
        expect(dontAllowOtherPeersKey(false)).toBe(
            'dontAllowOtherPeersMainnet'
        );
        expect(dontAllowOtherPeersKey(true)).toBe('dontAllowOtherPeersTestnet');
    });
});
