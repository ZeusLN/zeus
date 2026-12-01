import { isSameWallet } from './WalletIdentityUtils';

describe('isSameWallet', () => {
    const remote = {
        implementation: 'lnd',
        host: 'node.example',
        port: '8080',
        macaroonHex: 'ab'
    };

    it('matches the same wallet under another nickname', () => {
        expect(
            isSameWallet(
                { ...remote, nickname: 'a' },
                { ...remote, nickname: 'b' }
            )
        ).toBe(true);
    });

    it('compares only the secrets the first node has set', () => {
        // a secret added to the other config since does not make it another
        // wallet; one the first node has and the other lacks does
        expect(isSameWallet(remote, { ...remote, adminMacaroon: 'x' })).toBe(
            true
        );
        expect(isSameWallet({ ...remote, adminMacaroon: 'x' }, remote)).toBe(
            false
        );
    });

    it('compares seed words in order', () => {
        const embedded = {
            implementation: 'embedded-lnd',
            lndDir: 'a1',
            seedPhrase: ['a', 'b']
        };
        expect(isSameWallet(embedded, { ...embedded })).toBe(true);
        expect(
            isSameWallet(embedded, { ...embedded, seedPhrase: ['b', 'a'] })
        ).toBe(false);
    });

    it('is false for anything that is not a config object', () => {
        expect(isSameWallet(remote, null)).toBe(false);
        expect(isSameWallet(remote, 'node')).toBe(false);
        expect(isSameWallet(null, remote)).toBe(false);
        expect(isSameWallet(undefined, undefined)).toBe(false);
    });

    it('treats an empty secret as unset', () => {
        expect(
            isSameWallet(
                { implementation: 'lnd', host: 'h', macaroonHex: '' },
                { implementation: 'lnd', host: 'h', macaroonHex: '' }
            )
        ).toBe(false);
        expect(
            isSameWallet(
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'a1',
                    seedPhrase: []
                },
                {
                    implementation: 'embedded-lnd',
                    lndDir: 'a1',
                    seedPhrase: []
                }
            )
        ).toBe(false);
    });
});
