import isEqual from 'lodash/isEqual';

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
