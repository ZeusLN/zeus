import { Buffer } from 'buffer';

// Helpers for the Core Lightning Commando (LNSocket) connection.
// Kept free of React Native imports so the parsing and socket adapter can be
// unit tested directly.

export interface ParsedLNSocketTarget {
    host: string;
    port: number;
    pubkey?: string;
    // true when the user asked for a WebSocket (ws:// or wss://), e.g. a
    // WebSocket proxy in front of the node
    useWebSocket: boolean;
    wsProtocol: 'ws:' | 'wss:';
}

export const CLN_PUBKEY_REGEX = /^0[23][0-9a-fA-F]{64}$/;

export const isValidCLNPubkey = (value: string | undefined | null): boolean =>
    typeof value === 'string' && CLN_PUBKEY_REGEX.test(value.trim());

const parsePort = (
    value: string | number | undefined | null
): number | null => {
    if (value === undefined || value === null || value === '') return null;
    const text = String(value).trim();
    if (!/^\d+$/.test(text)) return null;
    const port = Number(text);
    return port >= 1 && port <= 65535 ? port : null;
};

// Accepts the shapes a user may paste into the host field:
//   host, host:port, pubkey@host:port, [ipv6]:port, ipv6,
//   tcp://host:port, ws://host:port, wss://host:port
// An explicit port in the host wins over the separate port field.
export const parseLNSocketTarget = (
    hostInput: string | undefined | null,
    portInput?: string | number | null,
    defaultPort: number = 9735
): ParsedLNSocketTarget => {
    const fallbackPort = parsePort(portInput) ?? defaultPort;
    let rest = (hostInput || '').trim();
    let useWebSocket = false;
    let wsProtocol: 'ws:' | 'wss:' = 'wss:';
    let pubkey: string | undefined;

    const scheme = rest.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
    if (scheme) {
        const name = scheme[1].toLowerCase();
        if (name === 'ws' || name === 'wss') {
            useWebSocket = true;
            wsProtocol = name === 'ws' ? 'ws:' : 'wss:';
        }
        rest = rest.slice(scheme[0].length);
    }

    const at = rest.lastIndexOf('@');
    if (at !== -1) {
        const candidate = rest.slice(0, at).trim();
        if (isValidCLNPubkey(candidate)) pubkey = candidate.toLowerCase();
        rest = rest.slice(at + 1);
    }

    rest = rest.split('?')[0].split('/')[0].trim();

    let host = rest;
    let port = fallbackPort;

    const bracketed = rest.match(/^\[([^\]]+)\](?::(.*))?$/);
    if (bracketed) {
        host = bracketed[1];
        port = parsePort(bracketed[2]) ?? fallbackPort;
    } else {
        const colons = (rest.match(/:/g) || []).length;
        if (colons === 1) {
            const [h, p] = rest.split(':');
            host = h.trim();
            port = parsePort(p) ?? fallbackPort;
        } else if (colons > 1) {
            // bare IPv6 literal, no port
            host = rest;
        }
    }

    return { host: host.trim(), port, pubkey, useWebSocket, wsProtocol };
};

// Parses a scanned or pasted connection string:
//   clncommando://<pubkey>@<host>:<port>?rune=<rune>
//   commando://... and lnsocket://... are accepted as aliases
//   the rune may also be given as ?rune= or &rune=
export const parseLNSocketConnectUrl = (input: string) => {
    let value = (input || '').trim();
    value = value.replace(/^(clncommando|commando|lnsocket):\/\//i, '');

    const qIndex = value.indexOf('?');
    const main = qIndex === -1 ? value : value.slice(0, qIndex);
    const query = qIndex === -1 ? '' : value.slice(qIndex + 1);
    const params: Record<string, string> = {};
    query.split('&').forEach((pair) => {
        if (!pair) return;
        const eq = pair.indexOf('=');
        const key = eq === -1 ? pair : pair.slice(0, eq);
        const raw = eq === -1 ? '' : pair.slice(eq + 1);
        try {
            params[key.toLowerCase()] = decodeURIComponent(raw);
        } catch (_e) {
            params[key.toLowerCase()] = raw;
        }
    });

    const target = parseLNSocketTarget(main, undefined, 9735);
    const pubkey = (
        params.pubkey ||
        params.nodeid ||
        params.id ||
        target.pubkey ||
        ''
    )
        .trim()
        .toLowerCase();

    return {
        pubkey,
        host: target.host,
        port: String(target.port),
        rune: (params.rune || '').trim(),
        implementation: 'lnsocket' as const
    };
};

export const isLNSocketConnectUrl = (value: string): boolean =>
    /^(clncommando|commando|lnsocket):\/\//i.test((value || '').trim());

const PRIVATE_KEY_REGEX = /^[0-9a-fA-F]{64}$/;
const SECP256K1_ORDER = BigInt(
    '0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141'
);

export const isValidLNSocketPrivateKey = (
    value: string | undefined | null
): boolean => {
    if (typeof value !== 'string' || !PRIVATE_KEY_REGEX.test(value)) {
        return false;
    }
    const n = BigInt('0x' + value);
    return n > 0n && n < SECP256K1_ORDER;
};

// Random 32-byte secp256k1 private key, hex encoded. Uses the platform CSPRNG
// (react-native-get-random-values installs it in the app).
export const generateLNSocketPrivateKey = (): string => {
    const source = globalThis.crypto;
    if (!source || typeof source.getRandomValues !== 'function') {
        throw new Error('No secure random number generator available');
    }
    for (let i = 0; i < 32; i++) {
        const bytes = new Uint8Array(32);
        source.getRandomValues(bytes);
        const hex = Buffer.from(bytes).toString('hex');
        if (isValidLNSocketPrivateKey(hex)) return hex;
    }
    throw new Error('Could not generate an LNSocket private key');
};

export interface TcpSocketLike {
    on(event: string, listener: (...args: any[]) => void): any;
    write(data: any): any;
    end(): any;
    destroy?: () => any;
}

export interface TcpSocketModuleLike {
    createConnection(
        options: { port: number; host: string },
        callback?: () => void
    ): TcpSocketLike;
}

// lnmessage wraps a Node net.Socket: it registers 'connect' | 'data' |
// 'error' | 'close', then calls socket.connect(port, host) and later
// socket.write()/socket.end(). react-native-tcp-socket connects when the
// socket is created, so this adapter defers creation until connect() and
// always dials the configured target.
//
// The target is taken from our own configuration rather than from the
// arguments lnmessage passes, because lnmessage derives them by splitting
// "host:port" on ':' and that breaks for IPv6 literals.
export const createTcpSocketAdapter = (
    module: TcpSocketModuleLike,
    target: { host: string; port: number }
) => {
    const listeners = new Map<string, Array<(...args: any[]) => void>>();
    let current: TcpSocketLike | null = null;
    let generation = 0;

    const emit = (event: string, ...args: any[]) => {
        (listeners.get(event) || []).slice().forEach((fn) => fn(...args));
    };

    const closeCurrent = () => {
        const socket = current;
        current = null;
        if (!socket) return;
        try {
            if (socket.destroy) socket.destroy();
            else socket.end();
        } catch (_e) {
            // already closed
        }
    };

    const adapter = {
        on(event: string, listener: (...args: any[]) => void) {
            const list = listeners.get(event) || [];
            list.push(listener);
            listeners.set(event, list);
            return adapter;
        },
        removeListener(event: string, listener: (...args: any[]) => void) {
            const list = listeners.get(event) || [];
            listeners.set(
                event,
                list.filter((fn) => fn !== listener)
            );
            return adapter;
        },
        removeAllListeners(event?: string) {
            if (event) listeners.delete(event);
            else listeners.clear();
            return adapter;
        },
        connect(_port?: number, _host?: string) {
            closeCurrent();
            const gen = ++generation;
            let socket: TcpSocketLike;
            try {
                socket = module.createConnection(
                    { port: target.port, host: target.host },
                    () => undefined
                );
            } catch (error) {
                setTimeout(() => {
                    if (gen === generation) emit('error', error);
                }, 0);
                return adapter;
            }
            current = socket;
            socket.on('connect', () => {
                if (gen === generation) emit('connect');
            });
            socket.on('data', (data: any) => {
                if (gen !== generation) return;
                const buf = Buffer.isBuffer(data)
                    ? data
                    : typeof data === 'string'
                    ? Buffer.from(data, 'binary')
                    : Buffer.from(data);
                emit('data', buf);
            });
            socket.on('error', (error: any) => {
                if (gen === generation) emit('error', error);
            });
            socket.on('close', (hadError?: boolean) => {
                if (gen !== generation) return;
                if (current === socket) current = null;
                emit('close', hadError);
            });
            return adapter;
        },
        write(data: any) {
            if (!current) throw new Error('LNSocket TCP socket is not open');
            return current.write(data);
        },
        end() {
            const socket = current;
            current = null;
            generation++;
            if (!socket) return;
            try {
                socket.end();
            } catch (_e) {
                // ignore
            }
        },
        destroy() {
            generation++;
            closeCurrent();
        }
    };

    return adapter;
};
