// we  incorporate domains (incl. optional subdomains), IPv4, IPv6 and local hostnames ('localhost' etc.)
const HOST_REGEX =
    /^(([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}|\b(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\b|\[(?:(?:[0-9a-fA-F]{1,4}:){7}[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,7}:|(?:[0-9a-fA-F]{1,4}:){1,6}:[0-9a-fA-F]{1,4}|(?:[0-9a-fA-F]{1,4}:){1,5}(?::[0-9a-fA-F]{1,4}){1,2}|(?:[0-9a-fA-F]{1,4}:){1,4}(?::[0-9a-fA-F]{1,4}){1,3}|(?:[0-9a-fA-F]{1,4}:){1,3}(?::[0-9a-fA-F]{1,4}){1,4}|(?:[0-9a-fA-F]{1,4}:){1,2}(?::[0-9a-fA-F]{1,4}){1,5}|[0-9a-fA-F]{1,4}:(?:(?::[0-9a-fA-F]{1,4}){1,6})|:(?:(?::[0-9a-fA-F]{1,4}){1,7}|:))\]|[a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?)$/;
// in paths we have more allowed chars. One character class with no nested
// quantifier, so a path that does not match fails in linear time; empty
// segments (//) are rejected separately in isValidPath
const PATH_REGEX = /^\/[a-zA-Z0-9\-._~!$&'()*+,;=/]*$/;
// The path of a server address, and the path after a port: allowed
// characters only, and no empty segments
const isValidPath = (path: string): boolean =>
    PATH_REGEX.test(path) && !path.includes('//');
const PORT_REGEX = /^:\d+$/;
const NOSTR_WALLET_CONNECT_PREFIX = 'nostr+walletconnect://';
// @getalby/sdk checks both the wallet pubkey and secret against this pattern.
// React Native's URL polyfill does not case-fold hosts like Node's URL does.
const NWC_HEX64 = /^[0-9a-f]{64}$/;

interface ValidationOptions {
    requireHttps?: boolean;
    allowPort?: boolean;
    allowWebSocket?: boolean;
}

// Convert protocol (if present) to lowercase while preserving the rest of the URL
// This handles case-insensitive protocol matching (HTTPS:// -> https://)
const preprocessInput = (input: string): string => {
    const protocolMatch = input.match(/^(https?|wss?):\/\//i);
    if (protocolMatch) {
        return input.replace(protocolMatch[0], protocolMatch[0].toLowerCase());
    }
    return input;
};

const isValidServerAddress = (
    input: string,
    options: ValidationOptions = {}
): boolean => {
    try {
        const urlRegex = options.allowWebSocket
            ? options.allowPort
                ? /^((?:https?|wss?):\/\/)?([^/:]+|\[?[a-fA-F0-9:]+\]?)(:\d+)?(\/.*)?$/
                : /^((?:https?|wss?):\/\/)?([^/:]+|\[?[a-fA-F0-9:]+\]?)(\/.*)?$/
            : options.allowPort
            ? /^(https?:\/\/)?([^/:]+|\[?[a-fA-F0-9:]+\]?)(:\d+)?(\/.*)?$/
            : /^(https?:\/\/)?([^/:]+|\[?[a-fA-F0-9:]+\]?)(\/.*)?$/;

        input = preprocessInput(input);
        const match = input.match(urlRegex);
        if (!match) return false;

        const protocol = match[1];
        const host = match[2];
        const port = options.allowPort ? match[3] : null;
        const path = options.allowPort ? match[4] : match[3];

        if (options.requireHttps) {
            if (protocol && protocol !== 'https://') return false;
        } else if (
            protocol &&
            !(options.allowWebSocket
                ? /^(https?|wss?):\/\//.test(protocol)
                : /^https?:\/\//.test(protocol))
        ) {
            return false;
        }

        if (!HOST_REGEX.test(host)) return false;

        if (
            port &&
            (!PORT_REGEX.test(port) ||
                parseInt(port.slice(1)) < 1 ||
                parseInt(port.slice(1)) > 65535)
        )
            return false;

        if (path && !isValidPath(path)) return false;

        return true;
    } catch (error) {
        return false;
    }
};

// The backends append the port to the host as text, so anything after the
// digits must not change the host: '8080@example.com' would make the shown
// host URL userinfo. A path after a '/' leaves the host alone and is kept,
// since a port such as '8443/lnd' is the only way to give a path together
// with a port. The path follows the same rule as the path of a server
// address (isValidPath).
const PORT_WITH_PATH_REGEX = /^(\d+)(\/.*)?$/;

const isValidPort = (port: string): boolean => {
    const match = PORT_WITH_PATH_REGEX.exec(port);
    if (!match) return false;
    if (match[2] && !isValidPath(match[2])) return false;
    const portNum = parseInt(match[1], 10);
    return portNum >= 1 && portNum <= 65535;
};

const hasValidRuneChars = (rune: string): boolean => {
    return /^[A-Za-z0-9\-_=]+$/.test(rune);
};

const hasValidMacaroonChars = (macaroon: string): boolean => {
    return /^[0-9a-fA-F]+$/.test(macaroon);
};

const hasValidPairingPhraseCharsAndWordcount = (phrase: string): boolean => {
    const normalizedPhrase = phrase.trim().replace(/\s+/g, ' ');
    if (!/^[a-zA-Z\s]+$/.test(normalizedPhrase)) return false;
    return normalizedPhrase.split(' ').length === 10;
};

const isValidNwcRelayUrl = (relay: string): boolean => {
    if (typeof relay !== 'string') return false;
    try {
        const parsed = new URL(relay);
        // ws:// allowed for local/regtest relays; wss:// for production.
        return (
            (parsed.protocol === 'wss:' || parsed.protocol === 'ws:') &&
            !!parsed.host
        );
    } catch {
        return false;
    }
};

// Relay for a connection served by the wallet's own NWC service. Unlike the
// client relays above, wss:// is required; ws:// is accepted only for .onion
// hosts, where the onion address authenticates the relay.
const isValidNwcServiceRelayUrl = (relay: string): boolean => {
    if (typeof relay !== 'string' || /\s/.test(relay)) return false;
    // URL normalizes wss:relay.example.com and wss:/relay.example.com, but the
    // raw string is stored and nostr-tools only recognizes "://".
    if (!/^wss?:\/\/[^/\\]/i.test(relay)) return false;
    let parsed: URL;
    try {
        parsed = new URL(relay);
    } catch {
        return false;
    }
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname) return false;
    if (parsed.protocol === 'wss:') return true;
    return parsed.protocol === 'ws:' && /^[a-z0-9.-]+\.onion$/.test(hostname);
};

const isValidNostrWalletConnectUrl = (url: string): boolean => {
    if (!url || typeof url !== 'string') return false;
    const normalizedUrl = url.trim();
    if (!normalizedUrl.startsWith(NOSTR_WALLET_CONNECT_PREFIX)) return false;

    let parsed: URL;
    try {
        // Swap in a special scheme so the pubkey parses as a host, the way
        // NWCClient.parseWalletConnectUrl does in @getalby/sdk.
        // Relay values with unencoded ? or & in the outer query can confuse
        // URL parsing; wallets almost always percent-encode those.
        parsed = new URL(
            `http://${normalizedUrl.slice(NOSTR_WALLET_CONNECT_PREFIX.length)}`
        );
    } catch {
        return false;
    }

    // Check the raw pubkey as Node's URL lowercases hosts while React Native's
    // URL polyfill preserves their case.
    const pubkey = normalizedUrl
        .slice(NOSTR_WALLET_CONNECT_PREFIX.length)
        .split(/[/?#]/, 1)[0];
    if (!NWC_HEX64.test(pubkey)) return false;

    const relays = parsed.searchParams.getAll('relay');
    const secret = parsed.searchParams.get('secret');

    if (!secret || !NWC_HEX64.test(secret)) return false;
    if (relays.length === 0 || !relays.every(isValidNwcRelayUrl)) return false;

    return true;
};

const validateNodePubkey = (pubkey: string): boolean => {
    if (pubkey === '') return false;
    const pubkeyRegex = /^[a-fA-F0-9]{66}$/;
    return pubkeyRegex.test(pubkey);
};

const validateNodeHost = (host: string): boolean => {
    if (!host) return false;

    let portMatch = null;
    if (host.startsWith('[') && host.includes(']:')) {
        portMatch = host.match(/^(.+):(\d+)$/);
    } else if (!host.includes('::')) {
        portMatch = host.match(/^([^:]+):(\d+)$/);
    }

    if (portMatch) {
        const port = parseInt(portMatch[2]);
        if (port < 1 || port > 65535) return false;
        host = portMatch[1];
        if (!host) return false;
    }
    const ipv4Regex =
        /^(?:(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)\.){3}(?:25[0-5]|2[0-4][0-9]|[01]?[0-9][0-9]?)$/;
    const hostnameRegex = /^[a-zA-Z0-9]([a-zA-Z0-9.-]*[a-zA-Z0-9])?$/;

    if (host.startsWith('[') && host.endsWith(']')) {
        return isValidIPv6WithZone(host.slice(1, -1));
    }

    if (host.includes(':')) {
        return isValidIPv6WithZone(host);
    }

    return ipv4Regex.test(host) || hostnameRegex.test(host);
};

// No leading zeros: Go's net.ParseIP, which LND uses, rejects "001.002.003.004"
const IPV4_OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
const IPV4_REGEX = new RegExp(`^(?:${IPV4_OCTET}\\.){3}${IPV4_OCTET}$`);
const MAX_HOSTNAME_LENGTH = 253;
const HOSTNAME_LABEL_REGEX = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/;

// A neutrino peer: an IP address or a dotted domain name, with an optional
// port. validateNodeHost also accepts a bare word such as "dnodnod" or a
// number like 999.1.1.1 as a hostname, which LND can never connect to.
const validateNeutrinoPeer = (peer: string): boolean => {
    // The peer is written to lnd.conf as a line of its own, so no whitespace
    // or control characters, and an IPv6 zone ("%eth0") means nothing to a
    // remote peer
    if (!peer || /[\s\u0000-\u001f\u007f%]/.test(peer)) return false;
    if (!validateNodeHost(peer)) return false;

    // IPv6, bare or bracketed, is fully checked by validateNodeHost
    if (peer.startsWith('[') || peer.split(':').length > 2) return true;

    const host = peer.split(':')[0];
    // All digits and dots is an IPv4 address, or nothing
    if (/^[0-9.]+$/.test(host)) return IPV4_REGEX.test(host);

    const labels = host.split('.');
    return (
        host.length <= MAX_HOSTNAME_LENGTH &&
        labels.length > 1 &&
        labels.every((label) => HOSTNAME_LABEL_REGEX.test(label)) &&
        !/^[0-9]+$/.test(labels[labels.length - 1])
    );
};

// An IPv6 address with an optional single %zone, such as fe80::1%eth0
const isValidIPv6WithZone = (address: string): boolean => {
    const parts = address.split('%');
    if (parts.length > 2) return false;
    const [ipv6Part, zoneId] = parts;
    return (
        isValidIPv6(ipv6Part) &&
        (parts.length === 1 || /^[a-zA-Z0-9._-]+$/.test(zoneId))
    );
};

const isValidIPv6 = (ipv6: string): boolean => {
    if (!ipv6) return false;

    const parts = ipv6.split(':');
    if (parts.length < 3 || parts.length > 8) return false;

    const hasCompression = ipv6.includes('::');
    if (hasCompression && ipv6.split('::').length > 2) return false;

    if (hasCompression) {
        const [before, after] = ipv6.split('::');
        // an empty segment other than the "::" itself is not valid
        const beforeParts = before ? before.split(':') : [];
        const afterParts = after ? after.split(':') : [];

        if (beforeParts.length + afterParts.length > 6) return false;

        return beforeParts.every(isValidHex) && afterParts.every(isValidHex);
    } else {
        if (parts.length !== 8) return false;
        return parts.every(isValidHex);
    }
};

const isValidHex = (part: string): boolean => {
    if (!part) return false;
    if (part.length > 4) return false;
    return /^[0-9a-fA-F]+$/.test(part);
};

const ValidationUtils = {
    isValidServerAddress,
    isValidPort,
    hasValidRuneChars,
    hasValidMacaroonChars,
    hasValidPairingPhraseCharsAndWordcount,
    isValidNostrWalletConnectUrl,
    isValidNwcServiceRelayUrl,
    validateNodePubkey,
    validateNodeHost,
    validateNeutrinoPeer
};

export default ValidationUtils;
