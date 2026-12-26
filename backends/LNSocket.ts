import { Platform } from 'react-native';
import Lnmessage from 'lnmessage';
import { settingsStore } from '../stores/Stores';
import CLNRest from './CLNRest';
import {
    createReactNativeTcpSocket,
    generateLNSocketPrivateKey,
    isValidSecp256k1PrivateKey,
    parseLNSocketHost
} from '../utils/ReactNativeTcpSocket';

export { generateLNSocketPrivateKey, isValidSecp256k1PrivateKey };
import {
    markJsonRpcCode,
    markRequestNotSent
} from '../utils/PaymentLookupUtils';

const PUBKEY_REGEX = /^0[23][0-9a-fA-F]{64}$/;
const DEFAULT_CONNECT_TIMEOUT_MS = 30000;
const DEFAULT_RPC_TIMEOUT_MS = 30000;
const stripUndefined = (params: Record<string, any>): Record<string, any> => {
    const cleaned: Record<string, any> = {};
    Object.keys(params).forEach((key) => {
        if (params[key] !== undefined) {
            cleaned[key] = params[key];
        }
    });
    return cleaned;
};

const routeToRpcMethod = (route: string): string => {
    const withoutQuery = route.split('?')[0];
    return withoutQuery.replace(/^\/?v1\//, '').replace(/^\//, '');
};

export default class LNSocket extends CLNRest {
    ln: Lnmessage | null = null;
    private connectionKey: string | null = null;
    private fallbackPrivateKey: string | null = null;
    private connectPromise: Promise<boolean> | null = null;

    private getConnectionConfig = () => {
        const {
            pubkey: configuredPubkey,
            host: rawHost,
            port: rawPort,
            lnsocketPrivateKey
        } = settingsStore;

        const parsed = parseLNSocketHost(rawHost || '', rawPort, 9735);
        const pubkey = (configuredPubkey || parsed.pubkey || '').trim();

        if (!PUBKEY_REGEX.test(pubkey)) {
            throw markRequestNotSent(
                new Error('Invalid or missing Core Lightning node public key')
            );
        }

        if (!parsed.host) {
            throw markRequestNotSent(
                new Error('Missing Core Lightning node host')
            );
        }

        let privateKey: string;
        if (
            lnsocketPrivateKey &&
            isValidSecp256k1PrivateKey(lnsocketPrivateKey)
        ) {
            privateKey = lnsocketPrivateKey;
        } else {
            if (!this.fallbackPrivateKey) {
                this.fallbackPrivateKey = generateLNSocketPrivateKey();
            }
            privateKey = this.fallbackPrivateKey;
        }

        return {
            pubkey,
            host: parsed.host,
            port: parsed.port,
            useWebSocket: parsed.useWebSocket,
            wsProtocol: parsed.wsProtocol,
            privateKey,
            key: `${pubkey}@${parsed.host}:${parsed.port}:${
                parsed.useWebSocket ? parsed.wsProtocol : 'tcp'
            }:${privateKey}`
        };
    };

    init = async () => {
        const config = this.getConnectionConfig();

        if (this.ln && this.connectionKey === config.key) {
            return this.ln;
        }

        await this.disconnect();

        const useTcp = !config.useWebSocket && Platform.OS !== 'web';
        let tcpSocket;
        if (useTcp) {
            const tcpMod = require('react-native-tcp-socket');
            const TcpSocket = tcpMod.default || tcpMod;
            tcpSocket = createReactNativeTcpSocket(TcpSocket, {
                host: config.host,
                port: config.port
            });
        }

        this.ln = new Lnmessage({
            remoteNodePublicKey: config.pubkey,
            ip: config.host,
            port: config.port,
            wsProtocol: config.wsProtocol,
            tcpSocket: tcpSocket as any,
            privateKey: config.privateKey
        });
        this.connectionKey = config.key;

        return this.ln;
    };

    initLNSocket = async () => this.init();

    isConnected = async (): Promise<boolean> => {
        return this.ln?.connectionStatus$?.value === 'connected';
    };

    connect = async (
        timeoutMs: number = DEFAULT_CONNECT_TIMEOUT_MS
    ): Promise<boolean> => {
        const client = await this.init();

        if (client.connectionStatus$?.value === 'connected') {
            return true;
        }

        if (this.connectPromise) {
            return this.connectPromise;
        }

        let timer: ReturnType<typeof setTimeout> | undefined;

        const attempt = Promise.race<boolean>([
            client.connect(false),
            new Promise<boolean>((_resolve, reject) => {
                timer = setTimeout(() => {
                    reject(new Error('LNSocket connection timed out'));
                }, timeoutMs);
            })
        ])
            .then((connected) => {
                if (!connected) {
                    throw new Error('LNSocket connection failed');
                }
                return true;
            })
            .catch((error) => {
                // Clean up a stalled socket if connect timed out or failed
                if (this.ln === client) {
                    try {
                        client.disconnect();
                    } catch (_e) {
                        // ignore disconnect errors
                    }
                }
                throw error;
            })
            .finally(() => {
                if (timer) clearTimeout(timer);
                this.connectPromise = null;
            });

        this.connectPromise = attempt;
        return attempt;
    };

    disconnect = async (): Promise<void> => {
        this.clearCachedCalls();
        this.connectPromise = null;
        this.connectionKey = null;

        const client = this.ln;
        this.ln = null;

        if (!client) return;

        try {
            client.disconnect();
        } catch (_e) {
            // ignore disconnect errors
        }
    };

    rpc = async (
        method: string,
        params: Record<string, any> = {},
        timeout: number = DEFAULT_RPC_TIMEOUT_MS
    ): Promise<any> => {
        const { rune } = settingsStore;
        if (!rune || !rune.trim()) {
            throw markRequestNotSent(
                new Error('Missing Core Lightning Commando rune')
            );
        }

        const config = this.getConnectionConfig();
        if (
            !this.ln ||
            this.connectionKey !== config.key ||
            this.ln.connectionStatus$?.value !== 'connected'
        ) {
            try {
                await this.connect();
            } catch (error) {
                throw markRequestNotSent(error);
            }
        }

        const client = this.ln;
        if (!client) {
            throw markRequestNotSent(new Error('LNSocket is not connected'));
        }

        const cleanParams =
            params && typeof params === 'object' ? stripUndefined(params) : {};

        let timer: ReturnType<typeof setTimeout> | undefined;
        let statusSub: { unsubscribe: () => void } | undefined;

        try {
            const rpcPromise = client.commando({
                method,
                params: cleanParams,
                rune: rune.trim()
            });

            const timeoutPromise = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(() => {
                    reject(new Error(`LNSocket RPC "${method}" timed out`));
                }, timeout);
            });

            const disconnectPromise = new Promise<never>((_resolve, reject) => {
                if (client.connectionStatus$?.subscribe) {
                    statusSub = client.connectionStatus$.subscribe(
                        (status: string) => {
                            if (
                                status === 'disconnected' ||
                                status === 'failed'
                            ) {
                                reject(
                                    new Error(
                                        `LNSocket disconnected during "${method}"`
                                    )
                                );
                            }
                        }
                    );
                }
            });

            return await Promise.race([
                rpcPromise,
                timeoutPromise,
                disconnectPromise
            ]);
        } catch (error: any) {
            if (error instanceof Error) {
                throw markJsonRpcCode(error, error);
            }
            const message =
                (typeof error?.message === 'string' && error.message) ||
                (typeof error === 'string' && error) ||
                `LNSocket RPC "${method}" failed`;
            throw markJsonRpcCode(new Error(message), error);
        } finally {
            if (timer) clearTimeout(timer);
            statusSub?.unsubscribe();
        }
    };

    postRequest = (route: string, data?: any, timeout?: number) => {
        const method = routeToRpcMethod(route);
        return this.rpc(method, data || {}, timeout);
    };
}
