import { Buffer } from 'buffer';

export interface ParsedLNSocketHost {
    host: string;
    port: number;
    pubkey?: string;
    useWebSocket: boolean;
    wsProtocol?: 'ws:' | 'wss:';
}

export interface ReactNativeTcpSocketLike {
    on(event: string, listener: (...args: any[]) => void): any;
    write(data: any): any;
    end(): any;
    destroy?: () => any;
    removeAllListeners?: (event?: string) => any;
}

export interface ReactNativeTcpSocketModule {
    createConnection(
        options: { port: number; host?: string },
        callback?: () => void
    ): ReactNativeTcpSocketLike;
}

const PUBKEY_REGEX = /^0[23][0-9a-fA-F]{64}$/;

const toValidPort = (value: string | number | undefined): number | null => {
    if (value === undefined || value === null || value === '') {
        return null;
    }
    const parsed =
        typeof value === 'number' ? value : parseInt(String(value).trim(), 10);
    if (Number.isInteger(parsed) && parsed >= 1 && parsed <= 65535) {
        return parsed;
    }
    return null;
};

export const parseLNSocketHost = (
    hostInput: string,
    explicitPort?: string | number,
    defaultPort: number = 9735
): ParsedLNSocketHost => {
    const fallbackPort = toValidPort(explicitPort) ?? defaultPort;

    if (!hostInput || !hostInput.trim()) {
        return {
            host: '',
            port: fallbackPort,
            useWebSocket: false
        };
    }

    let normalized = hostInput.trim();
    let pubkey: string | undefined;

    let useWebSocket = false;
    let wsProtocol: 'ws:' | 'wss:' | undefined;

    const schemeMatch = normalized.match(/^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//);
    if (schemeMatch) {
        const scheme = schemeMatch[1].toLowerCase();
        if (scheme === 'ws' || scheme === 'wss') {
            useWebSocket = true;
            wsProtocol = scheme === 'ws' ? 'ws:' : 'wss:';
        }
        normalized = normalized.slice(schemeMatch[0].length);
    }

    const atIndex = normalized.lastIndexOf('@');
    if (atIndex !== -1) {
        const prefix = normalized.slice(0, atIndex).trim();
        if (PUBKEY_REGEX.test(prefix)) {
            pubkey = prefix.toLowerCase();
        }
        normalized = normalized.slice(atIndex + 1);
    }

    const queryIndex = normalized.indexOf('?');
    if (queryIndex !== -1) {
        normalized = normalized.slice(0, queryIndex);
    }

    const slashIndex = normalized.indexOf('/');
    if (slashIndex !== -1) {
        normalized = normalized.slice(0, slashIndex);
    }

    const bracketedIpv6 = normalized.match(/^\[([^\]]+)\](?::(\d+))?$/);
    if (bracketedIpv6) {
        return {
            host: bracketedIpv6[1],
            port: toValidPort(bracketedIpv6[2]) ?? fallbackPort,
            pubkey,
            useWebSocket,
            wsProtocol
        };
    }

    const colonCount = (normalized.match(/:/g) || []).length;
    if (colonCount === 1) {
        const [parsedHost, parsedPortText] = normalized.split(':');
        return {
            host: parsedHost.trim(),
            port: toValidPort(parsedPortText) ?? fallbackPort,
            pubkey,
            useWebSocket,
            wsProtocol
        };
    }

    return {
        host: normalized.trim(),
        port: fallbackPort,
        pubkey,
        useWebSocket,
        wsProtocol
    };
};

// Adapts react-native-tcp-socket to the net.Socket interface expected by
// lnmessage's SocketWrapper (deferred connect(port, host), Buffer data, and
// safe listener teardown across reconnects).
export const createReactNativeTcpSocket = (
    tcpSocketModule: ReactNativeTcpSocketModule,
    fallbackTarget?: { host: string; port: number }
) => {
    const listeners = new Map<string, Set<(...args: any[]) => void>>();
    let socket: ReactNativeTcpSocketLike | null = null;
    let generation = 0;

    const emit = (event: string, ...args: any[]) => {
        const handlers = listeners.get(event);
        if (!handlers) return;
        Array.from(handlers).forEach((handler) => {
            handler(...args);
        });
    };

    const cleanupSocket = () => {
        if (!socket) return;
        const prev = socket;
        socket = null;
        try {
            prev.removeAllListeners?.();
        } catch (_e) {
            // ignore cleanup errors
        }
        try {
            if (prev.destroy) {
                prev.destroy();
            } else {
                prev.end();
            }
        } catch (_e) {
            // ignore cleanup errors
        }
    };

    const adapter = {
        on(event: string, listener: (...args: any[]) => void) {
            let set = listeners.get(event);
            if (!set) {
                set = new Set();
                listeners.set(event, set);
            }
            set.add(listener);
            return adapter;
        },

        once(event: string, listener: (...args: any[]) => void) {
            const wrapped = (...args: any[]) => {
                adapter.off(event, wrapped);
                listener(...args);
            };
            return adapter.on(event, wrapped);
        },

        off(event: string, listener: (...args: any[]) => void) {
            listeners.get(event)?.delete(listener);
            return adapter;
        },

        removeAllListeners(event?: string) {
            if (event) {
                listeners.delete(event);
            } else {
                listeners.clear();
            }
            return adapter;
        },

        connect(port: number, host: string) {
            cleanupSocket();
            const currentGen = ++generation;

            const targetPort =
                toValidPort(port) ?? fallbackTarget?.port ?? 9735;
            const targetHost =
                host && host !== '['
                    ? host
                    : fallbackTarget?.host || host || '';

            const conn = tcpSocketModule.createConnection(
                { port: targetPort, host: targetHost },
                () => {}
            );
            socket = conn;

            conn.on('connect', () => {
                if (currentGen !== generation) return;
                emit('connect');
            });

            conn.on('data', (data: Buffer | Uint8Array | string) => {
                if (currentGen !== generation) return;
                const buf = Buffer.isBuffer(data)
                    ? data
                    : typeof data === 'string'
                    ? Buffer.from(data, 'binary')
                    : Buffer.from(data);
                emit('data', buf);
            });

            conn.on('error', (error: any) => {
                if (currentGen !== generation) return;
                emit('error', error);
            });

            conn.on('close', (hadError?: boolean) => {
                if (currentGen !== generation) return;
                if (socket === conn) {
                    socket = null;
                }
                emit('close', hadError);
            });

            return adapter;
        },

        write(data: Buffer | Uint8Array | string) {
            if (!socket) {
                throw new Error('TCP socket is not connected');
            }
            const payload =
                Buffer.isBuffer(data) || typeof data === 'string'
                    ? data
                    : Buffer.from(data);
            return socket.write(payload);
        },

        end() {
            const current = socket;
            socket = null;
            if (!current) return;
            try {
                current.end();
            } catch (_e) {
                try {
                    current.destroy?.();
                } catch (_err) {
                    // ignore
                }
            }
        },

        destroy() {
            generation++;
            cleanupSocket();
        }
    };

    return adapter;
};

const PRIVKEY_REGEX = /^[0-9a-fA-F]{64}$/;
const SECP256K1_N = BigInt(
    '0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141'
);

export const isValidSecp256k1PrivateKey = (hex: string): boolean => {
    if (!PRIVKEY_REGEX.test(hex)) return false;
    const value = BigInt('0x' + hex);
    return value > 0n && value < SECP256K1_N;
};

export const generateLNSocketPrivateKey = (): string => {
    for (let attempt = 0; attempt < 16; attempt++) {
        const bytes = new Uint8Array(32);
        globalThis.crypto.getRandomValues(bytes);
        const candidate = Buffer.from(bytes).toString('hex');
        if (isValidSecp256k1PrivateKey(candidate)) {
            return candidate;
        }
    }
    throw new Error('Failed to generate a valid LNSocket private key');
};
