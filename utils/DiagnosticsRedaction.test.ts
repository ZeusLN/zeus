// AddressUtils (source of CUSTODIAL_LNDHUBS) transitively imports the store
// graph and protobufs; stub them so this stays a fast, isolated unit test.
jest.mock('../stores/Stores', () => ({ nodeInfoStore: {} }));

import { CUSTODIAL_LNDHUBS } from './AddressUtils';
import {
    redactSettings,
    REDACTED,
    REDACTED_HOST
} from './DiagnosticsRedaction';

const CUSTODIAL_HOST = CUSTODIAL_LNDHUBS[0];

describe('redactSettings', () => {
    const buildSettings = () => ({
        passphrase: 'super-secret-pin-phrase',
        duressPin: '0000',
        lspAccessKey: 'lsp-key',
        pos: { squareAccessToken: 'sq-token' },
        lightningAddress: {
            enabled: true,
            nostrPrivateKey: 'nsec-hex-zaplocker-key'
        },
        privacy: {
            defaultBlockExplorer: 'mempool.space',
            customBlockExplorer: 'https://my-explorer.example.com',
            customMempoolInstance: 'https://my-mempool.example.com',
            stealthMode: true,
            stealthVpnCountry: 'Iceland',
            stealthVpnServer: 'is-rey-wg-001'
        },
        swaps: {
            hostMainnet: 'https://api.boltz.exchange',
            customHost: 'https://my-boltz.example.com',
            proEnabled: false
        },
        feeEstimator: 'Custom',
        customFeeEstimator: 'https://my-fees.example.com',
        customSpeedloader: 'https://my-speedloader.example.com',
        neutrinoPeersMainnet: [
            'btcd-mainnet.lightning.computer',
            'my-own-node.example.com'
        ],
        fiatEnabled: true,
        selectedNode: 0,
        nodes: [
            {
                implementation: 'lnd',
                host: 'my-private-node.example.com',
                port: '8080',
                macaroonHex: 'deadbeef',
                certVerification: true,
                nickname: 'home'
            },
            {
                implementation: 'lndhub',
                lndhubUrl: CUSTODIAL_HOST,
                username: 'alice',
                password: 'hunter2',
                accessKey: 'ak'
            },
            {
                implementation: 'lndhub',
                lndhubUrl: 'https://my-private-lndhub.example.com',
                username: 'bob',
                password: 'hunter2'
            },
            {
                implementation: 'embedded-lnd',
                host: 'localhost',
                port: '10009',
                seedPhrase: ['word1', 'word2', 'word3'],
                walletPassword: 'wallet-pw',
                embeddedLndNetwork: 'Mainnet'
            },
            {
                implementation: 'lightning-node-connect',
                pairingPhrase: 'a b c d',
                mailboxServer: 'mailbox.example.com'
            },
            {
                implementation: 'nostr-wallet-connect',
                nostrWalletConnectUrl:
                    'nostr+walletconnect://pubkey?secret=deadbeef'
            }
        ]
    });

    it('removes every secret value from the whole blob', () => {
        const out = redactSettings(buildSettings());

        expect(out.passphrase).toBe(REDACTED);
        expect(out.duressPin).toBe(REDACTED);
        expect(out.lspAccessKey).toBe(REDACTED);
        expect(out.pos.squareAccessToken).toBe(REDACTED);
        expect(out.lightningAddress.nostrPrivateKey).toBe(REDACTED);
        expect(out.lightningAddress.enabled).toBe(true);

        expect(out.nodes[0].macaroonHex).toBe(REDACTED);
        expect(out.nodes[1].username).toBe(REDACTED);
        expect(out.nodes[1].password).toBe(REDACTED);
        expect(out.nodes[1].accessKey).toBe(REDACTED);
        expect(out.nodes[3].seedPhrase).toBe(REDACTED);
        expect(out.nodes[3].walletPassword).toBe(REDACTED);
        expect(out.nodes[4].pairingPhrase).toBe(REDACTED);
        expect(out.nodes[5].nostrWalletConnectUrl).toBe(REDACTED);
    });

    it('redacts the app-lock verifier records', () => {
        const verifier = (salt: string, hash: string) => ({
            v: 1,
            kdf: 'pbkdf2-sha256',
            iterations: 100000,
            salt,
            hash
        });
        const out = redactSettings({
            pinVerifier: verifier('aa01', 'bb01'),
            duressPinVerifier: verifier('aa02', 'bb02'),
            passphraseVerifier: verifier('aa03', 'bb03'),
            duressPassphraseVerifier: verifier('aa04', 'bb04'),
            scramblePin: true
        });

        expect(out.pinVerifier).toBe(REDACTED);
        expect(out.duressPinVerifier).toBe(REDACTED);
        expect(out.passphraseVerifier).toBe(REDACTED);
        expect(out.duressPassphraseVerifier).toBe(REDACTED);
        expect(out.scramblePin).toBe(true);
    });

    it('masks a remote node host and keeps non-sensitive metadata', () => {
        const out = redactSettings(buildSettings());

        expect(out.nodes[0].host).toBe(REDACTED_HOST);
        expect(out.nodes[0].port).toBe(REDACTED_HOST);
        expect(out.nodes[0].nickname).toBe('home');
        expect(out.nodes[0].certVerification).toBe(true);
    });

    it('keeps a known custodial LNDHub host but redacts a private one', () => {
        const out = redactSettings(buildSettings());

        expect(out.nodes[1].lndhubUrl).toBe(CUSTODIAL_HOST);
        expect(out.nodes[2].lndhubUrl).toBe(REDACTED_HOST);
    });

    it('drops host/port for local embedded nodes', () => {
        const out = redactSettings(buildSettings());

        expect(out.nodes[3].host).toBeUndefined();
        expect(out.nodes[3].port).toBeUndefined();
        expect(out.nodes[3].embeddedLndNetwork).toBe('Mainnet');
    });

    it('masks LNC / NWC connection endpoints', () => {
        const out = redactSettings(buildSettings());

        expect(out.nodes[4].mailboxServer).toBe(REDACTED_HOST);
    });

    it('masks custom endpoints outside the nodes array', () => {
        const out = redactSettings(buildSettings());

        expect(out.privacy.customBlockExplorer).toBe(REDACTED_HOST);
        expect(out.privacy.customMempoolInstance).toBe(REDACTED_HOST);
        expect(out.swaps.customHost).toBe(REDACTED_HOST);
        expect(out.customFeeEstimator).toBe(REDACTED_HOST);
        expect(out.customSpeedloader).toBe(REDACTED_HOST);

        // built-in picks stay intact: they carry signal and identify nothing
        expect(out.privacy.defaultBlockExplorer).toBe('mempool.space');
        expect(out.swaps.hostMainnet).toBe('https://api.boltz.exchange');
        expect(out.feeEstimator).toBe('Custom');
    });

    it('masks neutrino peer entries but keeps the count', () => {
        const out = redactSettings(buildSettings());

        expect(out.neutrinoPeersMainnet).toEqual([
            REDACTED_HOST,
            REDACTED_HOST
        ]);
    });

    it('redacts the stealth-unlock VPN trigger configuration', () => {
        const out = redactSettings(buildSettings());

        expect(out.privacy.stealthVpnCountry).toBe(REDACTED);
        expect(out.privacy.stealthVpnServer).toBe(REDACTED);
        expect(out.privacy.stealthMode).toBe(true);
    });

    it('redacts stealthApp and stealthPinLength', () => {
        const out = redactSettings({
            privacy: {
                stealthMode: true,
                stealthApp: 'calculator',
                stealthPinLength: 7
            }
        });

        expect(out.privacy.stealthApp).toBe(REDACTED);
        expect(out.privacy.stealthPinLength).toBe(REDACTED);
        expect(out.privacy.stealthMode).toBe(true);
    });

    it('masks lightningAddress.mintUrl and ecash.initialMintUrls', () => {
        const out = redactSettings({
            lightningAddress: {
                enabled: true,
                mintUrl: 'https://my-private-mint.example.com'
            },
            ecash: {
                enableCashu: true,
                initialMintUrls: [
                    'https://mint1.example.com',
                    'https://mint2.example.com'
                ]
            }
        });

        expect(out.lightningAddress.mintUrl).toBe(REDACTED_HOST);
        expect(out.ecash.initialMintUrls).toEqual([
            REDACTED_HOST,
            REDACTED_HOST
        ]);
    });

    it('leaves empty lndhubUrl untouched on non-LNDHub nodes', () => {
        const out = redactSettings({
            nodes: [
                {
                    implementation: 'embedded-lnd',
                    lndhubUrl: '',
                    host: 'localhost',
                    port: '10009'
                },
                {
                    implementation: 'lnd',
                    host: 'remote.example.com',
                    lndhubUrl: ''
                }
            ]
        });

        expect(out.nodes[0].lndhubUrl).toBe('');
        expect(out.nodes[1].lndhubUrl).toBe('');
        expect(out.nodes[1].host).toBe(REDACTED_HOST);
    });

    it('redacts ldk-node secrets and custom server endpoints', () => {
        const out = redactSettings({
            nodes: [
                {
                    implementation: 'ldk-node',
                    host: 'localhost',
                    port: '9735',
                    ldkNetwork: 'mainnet',
                    ldkMnemonic: 'abandon abandon abandon',
                    ldkPassphrase: 'my-passphrase',
                    ldkEsploraServer: 'https://my-esplora.example.com',
                    ldkRgsServer: 'https://my-rgs.example.com',
                    ldkScorerUrl: 'https://my-scorer.example.com',
                    ldkVssServer: 'https://my-vss.example.com'
                }
            ]
        });

        expect(out.nodes[0].host).toBeUndefined();
        expect(out.nodes[0].port).toBeUndefined();
        expect(out.nodes[0].ldkNetwork).toBe('mainnet');
        expect(out.nodes[0].ldkMnemonic).toBe(REDACTED);
        expect(out.nodes[0].ldkPassphrase).toBe(REDACTED);
        expect(out.nodes[0].ldkEsploraServer).toBe(REDACTED_HOST);
        expect(out.nodes[0].ldkRgsServer).toBe(REDACTED_HOST);
        expect(out.nodes[0].ldkScorerUrl).toBe(REDACTED_HOST);
        expect(out.nodes[0].ldkVssServer).toBe(REDACTED_HOST);
    });

    it('redacts BOLT12, POS merchant, and invoice receiver identifiers when set', () => {
        const out = redactSettings({
            bolt12Address: {
                localPart: 'alice',
                offer: 'lno1qgsqvgnwgcg35z6ee2h3yczraddm72xrfua9uve2rlrm9deu7xyfzrcgqgn3qzsyvnmxcpltra'
            },
            pos: {
                squareLocationId: 'LOC123',
                merchantName: 'Alice Coffee',
                enablePrinter: true
            },
            invoices: {
                receiverName: 'Alice',
                blindedPaths: true
            }
        });

        expect(out.bolt12Address.localPart).toBe(REDACTED);
        expect(out.bolt12Address.offer).toBe(REDACTED);
        expect(out.pos.squareLocationId).toBe(REDACTED);
        expect(out.pos.merchantName).toBe(REDACTED);
        expect(out.pos.enablePrinter).toBe(true);
        expect(out.invoices.receiverName).toBe(REDACTED);
        expect(out.invoices.blindedPaths).toBe(true);
    });

    it('leaves unset identity fields empty so defaults stay distinguishable', () => {
        const out = redactSettings({
            bolt12Address: { localPart: '', offer: '' },
            pos: { squareLocationId: '', merchantName: '' },
            invoices: { receiverName: '' }
        });

        expect(out.bolt12Address.localPart).toBe('');
        expect(out.bolt12Address.offer).toBe('');
        expect(out.pos.squareLocationId).toBe('');
        expect(out.pos.merchantName).toBe('');
        expect(out.invoices.receiverName).toBe('');
    });

    it('masks zero-conf peers and nostr relays while keeping counts', () => {
        const out = redactSettings({
            zeroConfPeers: ['02abc...', '03def...'],
            lightningAddress: {
                enabled: true,
                nostrRelays: ['wss://relay.example.com']
            }
        });

        expect(out.zeroConfPeers).toEqual([REDACTED_HOST, REDACTED_HOST]);
        expect(out.lightningAddress.nostrRelays).toEqual([REDACTED_HOST]);
    });

    it('keeps default ZEUS LSP/LSPS1 endpoints but masks custom ones', () => {
        const out = redactSettings({
            lspMainnet: 'https://flow.zeuslsp.com',
            lspTestnet: 'https://custom-lsp.example.com',
            lsps1RestMainnet: 'https://lsps1.zeuslsp.com',
            lsps1RestTestnet: 'https://custom-lsps1.example.com',
            lsps1HostMainnet: '45.79.192.236:9735',
            lsps1HostTestnet: '10.0.0.1:9735',
            lsps1PubkeyMainnet:
                '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581',
            lsps1PubkeyTestnet:
                '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
        });

        expect(out.lspMainnet).toBe('https://flow.zeuslsp.com');
        expect(out.lspTestnet).toBe(REDACTED_HOST);
        expect(out.lsps1RestMainnet).toBe('https://lsps1.zeuslsp.com');
        expect(out.lsps1RestTestnet).toBe(REDACTED_HOST);
        expect(out.lsps1HostMainnet).toBe('45.79.192.236:9735');
        expect(out.lsps1HostTestnet).toBe(REDACTED_HOST);
        expect(out.lsps1PubkeyMainnet).toBe(
            '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581'
        );
        expect(out.lsps1PubkeyTestnet).toBe(REDACTED_HOST);
    });

    it('does not mutate the original settings object', () => {
        const original = buildSettings();
        redactSettings(original);

        expect(original.nodes[0].macaroonHex).toBe('deadbeef');
        expect(original.passphrase).toBe('super-secret-pin-phrase');
    });

    it('handles undefined / empty input safely', () => {
        expect(redactSettings(undefined)).toEqual({});
        expect(redactSettings({})).toEqual({});
    });
});
