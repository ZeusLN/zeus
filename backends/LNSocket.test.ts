// LNSocket talks to Core Lightning over the Lightning protocol with Commando.
// lnmessage and the native TCP module are mocked; the tests check that the
// CLNRest RPC surface is carried over Commando unchanged.

const mockSettings: any = {};
const mockNodeInfo: any = { nodeInfo: {} };
jest.mock('../stores/Stores', () => ({
    get settingsStore() {
        return mockSettings;
    },
    get nodeInfoStore() {
        return mockNodeInfo;
    }
}));

jest.mock('react-native-blob-util', () => ({
    __esModule: true,
    default: { config: () => ({ fetch: jest.fn() }) }
}));
jest.mock('../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    isOnionHttpsUrl: () => false,
    RequestMethod: {}
}));
jest.mock('../utils/LocaleUtils');

const mockClients: any[] = [];
jest.mock('lnmessage', () => {
    class FakeLnmessage {
        options: any;
        status = 'disconnected';
        calls: any[] = [];
        listeners: Array<(s: string) => void> = [];
        connectionStatus$: any;
        connectResult: any = true;
        commandoImpl: (req: any) => Promise<any> = async () => ({ ok: true });
        disconnected = false;
        constructor(options: any) {
            this.options = options;
            this.connectionStatus$ = {
                value: 'disconnected',
                subscribe: (fn: (s: string) => void) => {
                    this.listeners.push(fn);
                    return {
                        unsubscribe: () => {
                            const index = this.listeners.indexOf(fn);
                            if (index !== -1) this.listeners.splice(index, 1);
                        }
                    };
                }
            };
            mockClients.push(this);
        }
        setStatus(s: string) {
            this.status = s;
            this.connectionStatus$.value = s;
            this.listeners.slice().forEach((l) => l(s));
        }
        async connect() {
            if (this.connectResult instanceof Error) throw this.connectResult;
            if (this.connectResult) this.setStatus('connected');
            return this.connectResult;
        }
        disconnect() {
            this.disconnected = true;
            this.setStatus('disconnected');
        }
        commando(req: any) {
            this.calls.push(req);
            return this.commandoImpl(req);
        }
    }
    return { __esModule: true, default: FakeLnmessage };
});

jest.mock('react-native-tcp-socket', () => ({
    __esModule: true,
    default: {
        createConnection: jest.fn(() => ({
            on: jest.fn(),
            write: jest.fn(),
            end: jest.fn(),
            destroy: jest.fn()
        }))
    }
}));

import LNSocket, { routeToRpcMethod } from './LNSocket';

const PUBKEY =
    '02a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

const configure = (overrides: any = {}) => {
    Object.keys(mockSettings).forEach((k) => delete mockSettings[k]);
    Object.assign(
        mockSettings,
        {
            host: 'node.example.com',
            port: '9735',
            pubkey: PUBKEY,
            rune: 'RUNE123',
            implementation: 'lnsocket'
        },
        overrides
    );
};

describe('routeToRpcMethod', () => {
    it('maps REST routes to Commando method names', () => {
        expect(routeToRpcMethod('/v1/listfunds')).toBe('listfunds');
        expect(routeToRpcMethod('/v1/sql')).toBe('sql');
        expect(routeToRpcMethod('v1/getinfo')).toBe('getinfo');
        expect(routeToRpcMethod('/v1/decode?string=abc')).toBe('decode');
    });
});

describe('LNSocket', () => {
    beforeEach(() => {
        mockClients.length = 0;
        configure();
    });

    it('connects with the node id, host and port and a TCP socket', async () => {
        const backend = new LNSocket();
        await backend.getMyNodeInfo();
        expect(mockClients).toHaveLength(1);
        const opts = mockClients[0].options;
        expect(opts.remoteNodePublicKey).toBe(PUBKEY);
        expect(opts.ip).toBe('node.example.com');
        expect(opts.port).toBe(9735);
        expect(opts.tcpSocket).toBeDefined();
        expect(opts.privateKey).toMatch(/^[0-9a-f]{64}$/);
    });

    it('sends CLNRest calls as Commando RPC with the rune', async () => {
        const backend = new LNSocket();
        mockClients.length = 0;
        const p = backend.postRequest('/v1/listfunds', { spent: false });
        await p;
        expect(mockClients[0].calls).toEqual([
            { method: 'listfunds', params: { spent: false }, rune: 'RUNE123' }
        ]);
    });

    it('drops undefined params and reuses one connection', async () => {
        const backend = new LNSocket();
        await backend.postRequest('/v1/invoice', {
            amount_msat: 1000,
            description: undefined
        });
        await backend.postRequest('/v1/getinfo');
        expect(mockClients).toHaveLength(1);
        expect(mockClients[0].calls[0].params).toEqual({ amount_msat: 1000 });
        expect(mockClients[0].calls[1]).toEqual({
            method: 'getinfo',
            params: {},
            rune: 'RUNE123'
        });
    });

    it('routes inherited CLN methods and helper lookups over Commando', async () => {
        const backend = new LNSocket();
        await backend.initLNSocket();
        mockClients[0].commandoImpl = async (req: any) => {
            if (req.method === 'listpeerchannels') {
                return {
                    channels: [
                        {
                            peer_id: PUBKEY,
                            state: 'CHANNELD_NORMAL',
                            short_channel_id: '1x1x1',
                            channel_id: 'ab',
                            total_msat: 1000,
                            spendable_msat: 500,
                            receivable_msat: 500
                        }
                    ]
                };
            }
            return { nodes: [{ alias: 'peer' }] };
        };
        await backend.getChannels().catch(() => undefined);
        const seen = mockClients[0].calls.map((c: any) => c.method);
        expect(seen).toContain('listpeerchannels');
        expect(seen).toContain('listnodes');
    });

    it('uses a websocket without a TCP socket when asked', async () => {
        configure({ host: 'wss://proxy.example.com:443' });
        const backend = new LNSocket();
        await backend.postRequest('/v1/getinfo');
        expect(mockClients[0].options.tcpSocket).toBeUndefined();
        expect(mockClients[0].options.wsProtocol).toBe('wss:');
        expect(mockClients[0].options.port).toBe(443);
    });

    it('brackets IPv6 literals', async () => {
        configure({ host: '[2001:db8::1]:9735' });
        const backend = new LNSocket();
        await backend.postRequest('/v1/getinfo');
        expect(mockClients[0].options.ip).toBe('[2001:db8::1]');
    });

    it('reconnects when the wallet settings change', async () => {
        const backend = new LNSocket();
        await backend.postRequest('/v1/getinfo');
        configure({ host: 'other.example.com' });
        await backend.postRequest('/v1/getinfo');
        expect(mockClients).toHaveLength(2);
        expect(mockClients[0].disconnected).toBe(true);
        expect(mockClients[1].options.ip).toBe('other.example.com');
    });

    it('rejects a missing rune before connecting', async () => {
        configure({ rune: '' });
        const backend = new LNSocket();
        await expect(backend.postRequest('/v1/getinfo')).rejects.toThrow(
            /rune/i
        );
        expect(mockClients).toHaveLength(0);
    });

    it('rejects an invalid node public key', async () => {
        configure({ pubkey: 'not-a-key' });
        const backend = new LNSocket();
        await expect(backend.postRequest('/v1/getinfo')).rejects.toThrow(
            /public key/i
        );
    });

    it('turns Commando error objects into Error with the message', async () => {
        const backend = new LNSocket();
        await backend.postRequest('/v1/getinfo');
        mockClients[0].commandoImpl = async () => {
            throw { code: -32602, message: 'unknown parameter' };
        };
        await expect(backend.postRequest('/v1/pay')).rejects.toThrow(
            'unknown parameter'
        );
    });

    it('fails the call when the connection drops mid-request', async () => {
        const backend = new LNSocket();
        await backend.postRequest('/v1/getinfo');
        mockClients[0].commandoImpl = () => new Promise(() => undefined);
        const pending = backend.postRequest('/v1/waitsendpay');
        await new Promise((r) => setTimeout(r, 0));
        mockClients[0].setStatus('disconnected');
        await expect(pending).rejects.toThrow(/disconnected/);
    });

    it('reports connection failure', async () => {
        const backend = new LNSocket();
        await backend.initLNSocket();
        mockClients[0].connectResult = false;
        await expect(backend.connect()).rejects.toThrow(/failed/);
        expect(await backend.isConnected()).toBe(false);
    });

    it('disconnect clears the client', async () => {
        const backend = new LNSocket();
        await backend.postRequest('/v1/getinfo');
        expect(await backend.isConnected()).toBe(true);
        await backend.disconnect();
        expect(mockClients[0].disconnected).toBe(true);
        expect(await backend.isConnected()).toBe(false);
    });
});
