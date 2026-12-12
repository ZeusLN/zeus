import {
    isSameStoredConfig,
    isSameWallet,
    resolveWalletIndex
} from './WalletIdentityUtils';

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
                {
                    implementation: 'lnd',
                    host: 'h',
                    macaroonHex: '',
                    nickname: 'x'
                }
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
                    seedPhrase: [],
                    nickname: 'x'
                }
            )
        ).toBe(false);
    });

    // Deleting or hiding a legacy copy of an identical config loses nothing,
    // even when nothing else could show the two are the same wallet
    it.each([
        ['without secrets', { implementation: 'lnd', host: 'h', port: '8080' }],
        [
            'of an implementation with no known identity',
            { implementation: 'eclair', host: 'x', password: 'p' }
        ]
    ])('matches an identical config %s', (_, node) => {
        expect(isSameWallet(node, { ...node })).toBe(true);
        expect(isSameWallet(node, { ...node, nickname: 'x' })).toBe(false);
    });

    it('does not match a config of an implementation with no known identity that differs', () => {
        expect(
            isSameWallet(
                { implementation: 'eclair', host: 'x', password: 'p' },
                { implementation: 'eclair', host: 'x', password: 'q' }
            )
        ).toBe(false);
    });
});

const HOME: any = {
    implementation: 'lnd',
    nickname: 'Home',
    host: 'https://home.example.com',
    port: '8080',
    macaroonHex: 'aa'
};
const WORK: any = { ...HOME, nickname: 'Work', host: 'https://work.example' };
const EMBEDDED: any = {
    implementation: 'embedded-lnd',
    nickname: 'ZEUS Wallet',
    lndDir: 'lnd-1'
};
const SPENDING: any = {
    implementation: 'ldk-node',
    nickname: 'Spending',
    ldkNodeDir: 'dir-1',
    ldkMnemonic: 'one'
};
const SAVINGS: any = {
    implementation: 'ldk-node',
    nickname: 'Savings',
    ldkNodeDir: 'dir-2',
    ldkMnemonic: 'two'
};

describe('WalletIdentityUtils', () => {
    describe('isSameStoredConfig', () => {
        it('matches a config with itself and with a copy', () => {
            expect(isSameStoredConfig(HOME, HOME)).toBe(true);
            expect(isSameStoredConfig(HOME, { ...HOME })).toBe(true);
        });

        it('tells different wallets apart', () => {
            expect(isSameStoredConfig(HOME, WORK)).toBe(false);
            expect(isSameStoredConfig(SPENDING, SAVINGS)).toBe(false);
            expect(
                isSameStoredConfig(SPENDING, { ...SPENDING, ldkNodeDir: 'x' })
            ).toBe(false);
            expect(
                isSameStoredConfig(EMBEDDED, { ...EMBEDDED, lndDir: 'lnd-2' })
            ).toBe(false);
            expect(
                isSameStoredConfig(HOME, { ...HOME, nickname: 'Home copy' })
            ).toBe(false);
            expect(
                isSameStoredConfig(HOME, { ...HOME, macaroonHex: 'bb' })
            ).toBe(false);
        });

        it('treats missing, null and empty fields alike', () => {
            expect(isSameStoredConfig({ ...HOME, rune: undefined }, HOME)).toBe(
                true
            );
            expect(isSameStoredConfig({ ...HOME, rune: null }, HOME)).toBe(
                true
            );
            expect(isSameStoredConfig({ ...HOME, rune: '' }, HOME)).toBe(true);
        });

        it('ignores fields the per-wallet settings screens change', () => {
            expect(
                isSameStoredConfig(SPENDING, {
                    ...SPENDING,
                    ldkEsploraServer: 'https://esplora.example',
                    ldkRgsServer: 'https://rgs.example',
                    ldkScorerUrl: 'https://scorer.example',
                    ldkVssServer: 'https://vss.example',
                    dismissCustodialWarning: true,
                    photo: 'photo.png'
                })
            ).toBe(true);
        });

        it('matches nothing when either side is missing', () => {
            expect(isSameStoredConfig(undefined, HOME)).toBe(false);
            expect(isSameStoredConfig(HOME, null)).toBe(false);
            expect(isSameStoredConfig(undefined, undefined)).toBe(false);
        });
    });

    describe('resolveWalletIndex', () => {
        it('keeps the given index while it holds the wallet', () => {
            expect(resolveWalletIndex([HOME, WORK], WORK, 1)).toBe(1);
        });

        it('finds a wallet that moved', () => {
            expect(resolveWalletIndex([WORK, HOME], HOME, 0)).toBe(1);
            expect(resolveWalletIndex([WORK, HOME], HOME)).toBe(1);
        });

        it('returns -1 when the wallet is no longer stored', () => {
            // Spending was deleted and Savings moved into its index
            expect(resolveWalletIndex([SAVINGS], SPENDING, 0)).toBe(-1);
            expect(resolveWalletIndex([], SPENDING, 0)).toBe(-1);
            expect(resolveWalletIndex(undefined, SPENDING, 0)).toBe(-1);
        });

        it('returns -1 when several configs match and the index does not', () => {
            expect(resolveWalletIndex([HOME, HOME, WORK], HOME, 2)).toBe(-1);
        });

        it('uses the index among identical configs', () => {
            expect(resolveWalletIndex([HOME, HOME], HOME, 1)).toBe(1);
        });
    });
});
