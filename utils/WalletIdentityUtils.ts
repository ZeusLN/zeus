import isEqual from 'lodash/isEqual';
import type { Node } from '../stores/SettingsStore';

// Whether two wallet configs (settings nodes) are the same wallet. Shared by
// the keychain purge, which deletes a legacy settings blob only when the live
// settings hold every wallet in it, and the legacy restore, which does not
// offer a wallet that is already configured.

// The node fields that nothing else on the device can rebuild
const WALLET_SECRET_FIELDS = [
    'seedPhrase',
    'walletPassword',
    'adminMacaroon',
    'ldkMnemonic',
    'ldkPassphrase',
    'macaroonHex',
    'rune',
    'accessKey',
    'username',
    'password',
    'pairingPhrase',
    'nostrWalletConnectUrl'
];

const hasValue = (value: any): boolean =>
    value !== undefined &&
    value !== null &&
    value !== '' &&
    !(Array.isArray(value) && value.length === 0);

// Missing values default the same way SettingsStore.updateNodeProperties does
const nodeImplementation = (node: any): string => node?.implementation || 'lnd';

/**
 * The node fields, besides its secrets, that tell one wallet of an
 * implementation from another. LNC and NWC have none: the pairing phrase
 * and the connection URL are the identity. An implementation not listed
 * here has no known identity, so its nodes never match.
 */
const walletIdentity = (node: any): any[] | null => {
    switch (nodeImplementation(node)) {
        case 'lndhub':
            return [node.lndhubUrl];
        case 'lnd':
        case 'cln-rest':
            return [node.host, node.port];
        case 'lnsocket':
            return [node.pubkey, node.host, node.port];
        case 'embedded-lnd':
            return [node.lndDir || 'lnd'];
        case 'ldk-node':
            return [node.ldkNodeDir];
        case 'lightning-node-connect':
        case 'nostr-wallet-connect':
            return [];
        default:
            return null;
    }
};

const sameValue = (a: any, b: any): boolean =>
    JSON.stringify(a) === JSON.stringify(b);

/**
 * Whether `other` is the same wallet as `node`. An identical config always
 * is, whatever its implementation. Otherwise it needs the same
 * implementation, the same identity fields (see walletIdentity) and the
 * same value for every secret field `node` has set; nickname and other
 * settings may differ. A node with no secrets, or of an implementation
 * with no known identity, then never matches, since there is nothing to
 * show the other node is the same wallet.
 */
export const isSameWallet = (node: any, other: any): boolean => {
    if (!node || typeof node !== 'object') return false;
    if (!other || typeof other !== 'object') return false;
    if (isEqual(node, other)) return true;
    const secrets = WALLET_SECRET_FIELDS.filter((field) =>
        hasValue(node[field])
    );
    if (secrets.length === 0) return false;
    const identity = walletIdentity(node);
    if (identity === null) return false;
    return (
        nodeImplementation(other) === nodeImplementation(node) &&
        sameValue(walletIdentity(other), identity) &&
        secrets.every((field) => sameValue(other[field], node[field]))
    );
};

// Wallet configs carry no id of their own. isSameWallet above answers
// whether two configs hold the same wallet, whatever their nickname or
// settings. Finding where a config is stored needs a stricter test, since
// two stored configs can hold the same wallet under different nicknames.
// These fields tell two stored configs apart and are not changed by the per-wallet settings screens
// (Esplora, RGS, scorer, VSS, custodial warning) or by the picture picker.
// The data directories of embedded wallets are random UUIDs.
const IDENTITY_FIELDS: string[] = [
    'implementation',
    'nickname',
    'host',
    'port',
    'pubkey',
    'url',
    'macaroonHex',
    'rune',
    'accessKey',
    'lndhubUrl',
    'username',
    'pairingPhrase',
    'nostrWalletConnectUrl',
    'lndDir',
    'ldkNodeDir'
];

// Missing, null and empty fields are the same: a config read back from
// storage has lost its undefined keys, and the form saves cleared fields
// as ''.
const fieldValue = (node: any, field: string) => {
    const value = node?.[field];
    return value == null || value === '' ? '' : String(value);
};

export const isSameStoredConfig = (
    a?: Node | null,
    b?: Node | null
): boolean => {
    if (!a || !b) return false;
    return IDENTITY_FIELDS.every(
        (field) => fieldValue(a, field) === fieldValue(b, field)
    );
};

// Where `node` is stored in `nodes` now, or -1. A list index taken earlier
// can be stale (the list changed since it was read), so `hintIndex` is only
// used while it still holds `node`. Otherwise the config is looked up, and
// -1 is returned when it is gone or when several stored configs match.
export const resolveWalletIndex = (
    nodes: Array<Node> | undefined | null,
    node?: Node | null,
    hintIndex?: number | null
): number => {
    const list = nodes || [];
    if (hintIndex != null && isSameStoredConfig(list[hintIndex], node)) {
        return hintIndex;
    }
    const matches = list
        .map((stored, i) => (isSameStoredConfig(stored, node) ? i : -1))
        .filter((i) => i !== -1);
    return matches.length === 1 ? matches[0] : -1;
};
