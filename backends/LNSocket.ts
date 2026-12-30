import { Platform } from 'react-native';
import Lnmessage from 'lnmessage';
import { settingsStore } from '../stores/Stores';
import CLNRest from './CLNRest';
import {
    createTcpSocketAdapter,
    generateLNSocketPrivateKey,
    isValidCLNPubkey,
    isValidLNSocketPrivateKey,
    parseLNSocketTarget
} from '../utils/LNSocketUtils';
import {
    markJsonRpcCode,
    markRequestNotSent
} from '../utils/PaymentLookupUtils';

const CONNECT_TIMEOUT_MS = 30000;
const RPC_TIMEOUT_MS = 30000;

interface ConnectionConfig {
    pubkey: string;
    host: string;
    port: number;
    useWebSocket: boolean;
    wsProtocol: 'ws:' | 'wss:';
    privateKey: string;
    key: string;
}

const stripUndefined = (params: any): Record<string, any> => {
    if (!params || typeof params !== 'object' || Array.isArray(params)) {
        return params ?? {};
    }
    const cleaned: Record<string, any> = {};
    Object.keys(params).forEach((k) => {
        if (params[k] !== undefined) cleaned[k] = params[k];
    });
    return cleaned;
};

// '/v1/listfunds' -> 'listfunds'; a query string, if any, is dropped
export const routeToRpcMethod = (route: string): string =>
    route
        .split('?')[0]
        .replace(/^\/?v1\//, '')
        .replace(/^\//, '');

// Core Lightning connection over the Lightning network protocol itself
// (BOLT 8 handshake) using Commando RPC, so no REST plugin, TLS certificate
// or HTTP port is needed. Every CLNRest method funnels through postRequest,
// which is replaced here by a Commando call carrying the same method name
// and parameters.
export default class LNSocket extends CLNRest {
    ln: any = null;
    private connectionKey: string | null = null;
    private sessionPrivateKey: string | null = null;
    private connecting: Promise<void> | null = null;

    private getConfig = (): ConnectionConfig => {
        const settings: any = settingsStore;
        const target = parseLNSocketTarget(settings.host, settings.port, 9735);
        const pubkey = String(settings.pubkey || target.pubkey || '')
            .trim()
            .toLowerCase();

        if (!isValidCLNPubkey(pubkey)) {
            throw markRequestNotSent(
                new Error(
                    'Invalid or missing Core Lightning node public key for the LNSocket connection'
                )
            );
        }
        if (!target.host) {
            throw markRequestNotSent(
                new Error('Missing Core Lightning node host')
            );
        }

        // A stable local identity per wallet: generated once and kept in
        // memory for the lifetime of this backend instance.
        let privateKey: string;
        if (isValidLNSocketPrivateKey(settings.lnsocketPrivateKey)) {
            privateKey = settings.lnsocketPrivateKey;
        } else {
            if (!this.sessionPrivateKey) {
                this.sessionPrivateKey = generateLNSocketPrivateKey();
            }
            privateKey = this.sessionPrivateKey;
        }

        const transport = target.useWebSocket ? target.wsProtocol : 'tcp';
        return {
            pubkey,
            host: target.host,
            port: target.port,
            useWebSocket: target.useWebSocket,
            wsProtocol: target.wsProtocol,
            privateKey,
            key: `${pubkey}@${target.host}:${target.port}:${transport}:${privateKey}`
        };
    };

    private status = (): string =>
        this.ln?.connectionStatus$?.value ?? 'disconnected';

    private buildClient = (config: ConnectionConfig) => {
        let tcpSocket: any;
        // React Native has no Node net.Socket, so raw TCP goes through
        // react-native-tcp-socket. Node (tests) can use lnmessage's own socket.
        if (!config.useWebSocket && Platform.OS !== 'web') {
            const mod = require('react-native-tcp-socket');
            tcpSocket = createTcpSocketAdapter(mod.default || mod, {
                host: config.host,
                port: config.port
            });
        }
        // lnmessage builds "wss://<ip>:<port>"; an IPv6 literal needs brackets
        const ip = config.host.includes(':') ? `[${config.host}]` : config.host;
        return new Lnmessage({
            remoteNodePublicKey: config.pubkey,
            ip,
            port: config.port,
            wsProtocol: config.wsProtocol,
            privateKey: config.privateKey,
            ...(tcpSocket ? { tcpSocket } : {})
        } as any);
    };

    initLNSocket = async () => {
        const config = this.getConfig();
        if (this.ln && this.connectionKey === config.key) return this.ln;
        await this.disconnect();
        this.ln = this.buildClient(config);
        this.connectionKey = config.key;
        return this.ln;
    };

    isConnected = async (): Promise<boolean> => this.status() === 'connected';

    connect = async (
        timeoutMs: number = CONNECT_TIMEOUT_MS
    ): Promise<boolean> => {
        const client = await this.initLNSocket();
        if (this.status() === 'connected') return true;
        if (this.connecting) {
            await this.connecting;
            return this.status() === 'connected';
        }

        let timer: any;
        const attempt = (async () => {
            const timeout = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(
                    () => reject(new Error('LNSocket connection timed out')),
                    timeoutMs
                );
            });
            // no automatic reconnect loop: a failed attempt should surface
            const ok = await Promise.race([client.connect(false), timeout]);
            if (!ok) throw new Error('LNSocket connection failed');
        })();

        this.connecting = attempt;
        try {
            await attempt;
            return true;
        } catch (error) {
            if (this.ln === client) {
                try {
                    client.disconnect();
                } catch (_e) {
                    // ignore
                }
            }
            throw error;
        } finally {
            clearTimeout(timer);
            if (this.connecting === attempt) this.connecting = null;
        }
    };

    disconnect = async (): Promise<void> => {
        this.clearCachedCalls();
        const client = this.ln;
        this.ln = null;
        this.connectionKey = null;
        this.connecting = null;
        if (!client) return;
        try {
            client.disconnect();
        } catch (_e) {
            // ignore
        }
    };

    rpc = async (
        method: string,
        params: any = {},
        timeout: number = RPC_TIMEOUT_MS
    ): Promise<any> => {
        const rune = String((settingsStore as any).rune || '').trim();
        if (!rune) {
            throw markRequestNotSent(
                new Error('Missing Core Lightning Commando rune')
            );
        }

        try {
            await this.connect();
        } catch (error) {
            throw markRequestNotSent(
                error instanceof Error ? error : new Error(String(error))
            );
        }
        const client = this.ln;
        if (!client) {
            throw markRequestNotSent(new Error('LNSocket is not connected'));
        }

        let timer: any;
        let sub: { unsubscribe: () => void } | undefined;
        try {
            const call = client.commando({
                method,
                params: stripUndefined(params),
                rune
            });
            // a late rejection after the race settled must not be unhandled
            call.catch(() => undefined);

            const timedOut = new Promise<never>((_resolve, reject) => {
                timer = setTimeout(
                    () =>
                        reject(new Error(`LNSocket RPC "${method}" timed out`)),
                    timeout
                );
            });
            const dropped = new Promise<never>((_resolve, reject) => {
                const subject = client.connectionStatus$;
                if (!subject?.subscribe) return;
                sub = subject.subscribe((status: string) => {
                    if (status === 'disconnected' || status === 'failed') {
                        reject(
                            new Error(
                                `LNSocket disconnected during "${method}"`
                            )
                        );
                    }
                });
            });

            return await Promise.race([call, timedOut, dropped]);
        } catch (error: any) {
            if (error instanceof Error) throw error;
            // Commando errors arrive as { code, message }
            const message =
                (typeof error?.message === 'string' && error.message) ||
                (typeof error === 'string' && error) ||
                `LNSocket RPC "${method}" failed`;
            throw markJsonRpcCode(new Error(message), error);
        } finally {
            clearTimeout(timer);
            sub?.unsubscribe();
        }
    };

    postRequest = (route: string, data?: any, timeout?: number) =>
        this.rpc(routeToRpcMethod(route), data ?? {}, timeout);

    request = (
        route: string,
        _method: string,
        data?: any,
        _params?: any,
        timeout?: number
    ) => this.rpc(routeToRpcMethod(route), data ?? {}, timeout);
}
