jest.mock('./LdkNodeUtils', () => ({
    DEFAULT_VSS_SERVER: 'https://vss.default'
}));

import {
    WALLET_FORM_FIELDS,
    WalletFormValues,
    isWalletFormUnchanged,
    normalizeWalletForm
} from './WalletFormUtils';

const STORED: Required<WalletFormValues> = {
    nickname: 'Home',
    dismissCustodialWarning: false,
    implementation: 'lnd',
    host: 'https://node.example.com',
    port: '8080',
    macaroonHex: 'deadbeef',
    rune: 'rune',
    certVerification: true,
    enableTor: false,
    photo: 'preset://a',
    lndhubUrl: 'https://lndhub.example.com',
    existingAccount: true,
    username: 'alice',
    password: 'secret',
    pairingPhrase: 'cherry truth',
    mailboxServer: 'mailbox.example.com:443',
    customMailboxServer: 'custom.example.com:443',
    nostrWalletConnectUrl: 'nostr+walletconnect://a',
    seedPhrase: ['abandon', 'ability'],
    walletPassword: 'walletpw',
    adminMacaroon: 'beef',
    embeddedLndNetwork: 'mainnet',
    lndDir: 'lnd-dir',
    isSqlite: false,
    ldkMnemonic: 'legal winner',
    ldkPassphrase: 'pass',
    ldkNodeDir: 'ldk-dir',
    ldkNetwork: 'mainnet',
    ldkEsploraServer: 'https://esplora.example.com',
    ldkRgsServer: 'https://rgs.example.com',
    ldkScorerUrl: 'https://scorer.example.com',
    ldkVssServer: 'https://vss.example.com'
};

// Typed so that a new field needs an edited value here
const EDITED: Required<WalletFormValues> = {
    nickname: 'Work',
    dismissCustodialWarning: true,
    implementation: 'cln-rest',
    host: 'https://other.example.com',
    port: '8081',
    macaroonHex: 'deadbeee',
    rune: 'rune2',
    certVerification: false,
    enableTor: true,
    photo: '',
    lndhubUrl: 'https://other.example.com',
    existingAccount: false,
    username: 'bob',
    password: 'Secret',
    pairingPhrase: 'truth cherry',
    mailboxServer: 'custom-defined',
    customMailboxServer: '',
    nostrWalletConnectUrl: 'nostr+walletconnect://b',
    seedPhrase: ['ability', 'abandon'],
    walletPassword: '',
    adminMacaroon: '',
    embeddedLndNetwork: 'testnet',
    lndDir: 'other-dir',
    isSqlite: true,
    ldkMnemonic: 'winner legal',
    ldkPassphrase: '',
    ldkNodeDir: 'other-dir',
    ldkNetwork: 'signet',
    ldkEsploraServer: '',
    ldkRgsServer: '',
    ldkScorerUrl: '',
    ldkVssServer: ''
};

describe('WalletFormUtils', () => {
    const stored = normalizeWalletForm(STORED);

    it('is unchanged for an equal form', () => {
        expect(
            isWalletFormUnchanged(stored, {
                ...STORED,
                seedPhrase: [...STORED.seedPhrase]
            })
        ).toBe(true);
    });

    it('is never unchanged without a stored wallet', () => {
        expect(isWalletFormUnchanged(null, STORED)).toBe(false);
    });

    it('compares every form field', () => {
        expect([...WALLET_FORM_FIELDS].sort()).toEqual(
            Object.keys(EDITED).sort()
        );
    });

    it.each(Object.keys(EDITED) as Array<keyof WalletFormValues>)(
        'sees an edit of %s',
        (field) => {
            expect(
                isWalletFormUnchanged(stored, {
                    ...STORED,
                    [field]: EDITED[field]
                })
            ).toBe(false);
        }
    );

    it('treats unset fields like the values the form gives them', () => {
        const sparse = normalizeWalletForm({} as WalletFormValues);

        expect(
            isWalletFormUnchanged(sparse, {
                nickname: '',
                dismissCustodialWarning: false,
                implementation: 'lnd',
                host: '',
                port: '',
                macaroonHex: '',
                rune: '',
                certVerification: false,
                enableTor: false,
                photo: '',
                lndhubUrl: '',
                existingAccount: false,
                username: '',
                password: '',
                pairingPhrase: '',
                mailboxServer: '',
                customMailboxServer: '',
                nostrWalletConnectUrl: '',
                seedPhrase: [],
                walletPassword: '',
                adminMacaroon: '',
                embeddedLndNetwork: 'mainnet',
                lndDir: '',
                isSqlite: false,
                ldkMnemonic: '',
                ldkPassphrase: '',
                ldkNodeDir: '',
                ldkNetwork: 'mainnet',
                ldkEsploraServer: '',
                ldkRgsServer: '',
                ldkScorerUrl: undefined,
                ldkVssServer: 'https://vss.default'
            })
        ).toBe(true);
    });

    it('tells an unset scorer URL from an empty one', () => {
        const unset = { ...STORED, ldkScorerUrl: undefined };

        expect(
            isWalletFormUnchanged(normalizeWalletForm(unset), {
                ...unset,
                ldkScorerUrl: ''
            })
        ).toBe(false);
    });

    it('does not follow later changes of the config it was made from', () => {
        const config = { ...STORED, seedPhrase: [...STORED.seedPhrase] };
        const snapshot = normalizeWalletForm(config);
        config.photo = '';
        config.seedPhrase.push('able');

        expect(snapshot).toEqual(stored);
    });
});
