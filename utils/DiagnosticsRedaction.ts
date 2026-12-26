import { CUSTODIAL_LNDHUBS } from './AddressUtils';

// Pure, dependency-light redaction logic for the diagnostics export. Kept in
// its own module (no store / native imports) so it can be unit-tested in
// isolation. See utils/DiagnosticsUtils.ts for the collectors that use it.

export const REDACTED = '[REDACTED]';
export const REDACTED_HOST = '[REDACTED_HOST]';

// Secret fields that must never leave the device. Matched case-insensitively
// against every key at any depth of the settings blob. Includes the three
// node fields (username, password, lndhubUrl) that are persisted but NOT
// declared on the `Node` interface in stores/SettingsStore.ts, so do not rely
// on that interface alone. Note: lndhubUrl is intentionally NOT in this list;
// it is handled by the host policy (kept for known custodial hosts).
export const SENSITIVE_KEYS: string[] = [
    'macaroonHex',
    'adminMacaroon',
    'rune',
    'accessKey',
    'password',
    'username',
    'pairingPhrase',
    'nostrWalletConnectUrl',
    'seedPhrase',
    'walletPassword',
    'ldkMnemonic',
    'ldkPassphrase',
    // top-level secrets
    'nostrPrivateKey', // Zaplocker signing key (settings.lightningAddress)
    'passphrase',
    'duressPassphrase',
    'pin',
    'duressPin',
    // salted PBKDF2 digests of the app-lock credentials. A short PIN is
    // brute-forced offline from salt + hash in minutes.
    'passphraseVerifier',
    'duressPassphraseVerifier',
    'pinVerifier',
    'duressPinVerifier',
    'lspAccessKey',
    'lsps1Token',
    'squareAccessToken',
    // stealth-unlock trigger configuration (privacy settings): revealing
    // the disguise app, tap count, or VPN country/server defeats stealth mode
    'stealthApp',
    'stealthPinLength',
    'stealthVpnCountry',
    'stealthVpnServer'
].map((k) => k.toLowerCase());

// User-identifying fields that are not secrets but identify the user, node,
// or merchant (BOLT12 offer/handle, POS merchant details, invoice receiver
// name). Redacted only when non-empty so unset defaults stay visibly empty.
export const IDENTITY_KEYS: string[] = [
    'localPart', // settings.bolt12Address
    'offer', // settings.bolt12Address (embeds node pubkey / blinded path)
    'squareLocationId', // settings.pos
    'merchantName', // settings.pos
    'receiverName' // settings.invoices
].map((k) => k.toLowerCase());

// User-configured endpoints that live OUTSIDE the nodes array. These identify
// user-run infrastructure just like a node host does, so they get the same
// treatment: masked wherever they appear. Values chosen from ZEUS's built-in
// lists (defaultBlockExplorer, mempoolInstance, feeEstimator, speedloader)
// are left intact since they carry diagnostic signal and identify nothing.
export const CUSTOM_ENDPOINT_KEYS: string[] = [
    'customBlockExplorer', // settings.privacy
    'customMempoolInstance', // settings.privacy
    'customFeeEstimator',
    'customSpeedloader',
    'customHost', // settings.swaps
    'neutrinoPeersMainnet', // may contain the user's own node IPs
    'neutrinoPeersTestnet',
    'zeroConfPeers', // trusted peer pubkeys
    'nostrRelays', // settings.lightningAddress
    'mintUrl', // settings.lightningAddress (Cashu mint)
    'initialMintUrls' // settings.ecash (user's configured mints)
].map((k) => k.toLowerCase());

// Built-in ZEUS LSP / LSPS1 defaults. Kept intact when equal to the default
// (useful diagnostic signal, identifies nothing) and masked as REDACTED_HOST
// when customized to a user-chosen server or pubkey.
const DEFAULT_LSP_VALUES: Record<string, string> = {
    lspmainnet: 'https://flow.zeuslsp.com',
    lsptestnet: 'https://flow.testnet.zeuslsp.com',
    lspmutinynet: 'https://flow.mutinynet.zeuslsp.com',
    lsps1restmainnet: 'https://lsps1.zeuslsp.com',
    lsps1resttestnet: 'https://lsps1.testnet.zeuslsp.com',
    lsps1restmutinynet: 'https://lsps1.mutinynet.zeuslsp.com',
    lsps1pubkeymainnet:
        '031b301307574bbe9b9ac7b79cbe1700e31e544513eae0b5d7497483083f99e581',
    lsps1pubkeytestnet:
        '03e84a109cd70e57864274932fc87c5e6434c59ebb8e6e7d28532219ba38f7f6df',
    lsps1pubkeymutinynet:
        '032ae843e4d7d177f151d021ac8044b0636ec72b1ce3ffcde5c04748db2517ab03',
    lsps1hostmainnet: '45.79.192.236:9735',
    lsps1hosttestnet: '139.144.22.237:9735',
    lsps1hostmutinynet: '45.79.201.241:9735'
};

// Connection endpoint fields. Redacted for remote nodes; dropped for local
// (embedded) nodes. lndhubUrl is special-cased (kept only for known custodial
// LNDHub hosts).
const HOST_KEYS: string[] = [
    'host',
    'port',
    'url',
    'lndhubUrl',
    'mailboxServer',
    'customMailboxServer',
    'ldkEsploraServer',
    'ldkRgsServer',
    'ldkScorerUrl',
    'ldkVssServer'
].map((k) => k.toLowerCase());

const isSensitiveKey = (key: string): boolean =>
    SENSITIVE_KEYS.includes(key.toLowerCase());

const isIdentityKey = (key: string): boolean =>
    IDENTITY_KEYS.includes(key.toLowerCase());

const isCustomEndpointKey = (key: string): boolean =>
    CUSTOM_ENDPOINT_KEYS.includes(key.toLowerCase());

// Recursively replace any sensitive value with a redaction marker and mask
// custom endpoints (scalar values and string arrays like neutrino peer lists).
const redactSecrets = (obj: any): void => {
    if (Array.isArray(obj)) {
        obj.forEach(redactSecrets);
        return;
    }
    if (obj && typeof obj === 'object') {
        for (const key of Object.keys(obj)) {
            const lower = key.toLowerCase();
            if (isSensitiveKey(key)) {
                obj[key] = REDACTED;
            } else if (isIdentityKey(key)) {
                if (obj[key]) {
                    obj[key] = REDACTED;
                }
            } else if (isCustomEndpointKey(key)) {
                if (Array.isArray(obj[key])) {
                    obj[key] = obj[key].map(() => REDACTED_HOST);
                } else if (obj[key]) {
                    obj[key] = REDACTED_HOST;
                }
            } else if (
                Object.prototype.hasOwnProperty.call(DEFAULT_LSP_VALUES, lower)
            ) {
                if (obj[key] && obj[key] !== DEFAULT_LSP_VALUES[lower]) {
                    obj[key] = REDACTED_HOST;
                }
            } else {
                redactSecrets(obj[key]);
            }
        }
    }
};

// Apply the connection-host policy to a single node object (mutates in place):
//  - embedded-lnd / ldk-node: local node, drop host/port/url entirely.
//  - lndhub: keep lndhubUrl only if it is a commonly-used custodial host.
//  - everything else (remote lnd / cln-rest / LNC / NWC): mask endpoints.
const redactNodeHosts = (node: any): void => {
    if (!node || typeof node !== 'object') return;

    const implementation = node.implementation;
    const isLocal =
        implementation === 'embedded-lnd' || implementation === 'ldk-node';

    Object.keys(node).forEach((key) => {
        const lower = key.toLowerCase();
        if (!HOST_KEYS.includes(lower)) return;

        // LNDHub host: keep only known custodial hosts; leave empty values
        // untouched so non-LNDHub nodes do not show [REDACTED_HOST].
        if (lower === 'lndhuburl') {
            if (node[key] && !CUSTODIAL_LNDHUBS.includes(node[key])) {
                node[key] = REDACTED_HOST;
            }
            return;
        }

        // Local nodes have no meaningful remote endpoint, so drop it.
        if (isLocal && ['host', 'port', 'url'].includes(lower)) {
            delete node[key];
            return;
        }

        if (node[key]) node[key] = REDACTED_HOST;
    });
};

/**
 * Produce a privacy-safe copy of the settings blob: secrets removed and
 * connection hosts masked/dropped per the host policy. Pure: takes a settings
 * object and returns a new redacted object without touching the original.
 */
export const redactSettings = (settings: any): any => {
    const clone = JSON.parse(JSON.stringify(settings ?? {}));

    redactSecrets(clone);

    if (Array.isArray(clone.nodes)) {
        clone.nodes.forEach(redactNodeHosts);
    }

    return clone;
};
