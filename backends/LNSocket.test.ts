import { BehaviorSubject } from 'rxjs';
import Lnmessage from 'lnmessage';
import { settingsStore, nodeInfoStore } from '../stores/Stores';
import LNSocket, {
    generateLNSocketPrivateKey,
    isValidSecp256k1PrivateKey
} from './LNSocket';
import ConnectionFormatUtils from '../utils/ConnectionFormatUtils';
import { isSameWallet } from '../utils/WalletIdentityUtils';
import { isNodeAnswer, mayHaveBeenSent } from '../utils/OnchainSendUtils';
import { isRequestNotSent } from '../utils/PaymentLookupUtils';

jest.mock('react-native-randombytes', () => ({
    randomBytes: jest.fn()
}));
jest.mock('lnmessage');
jest.mock('../utils/RestClientUtils', () => ({
    executeRestRequest: jest.fn()
}));
jest.mock('../stores/Stores', () => ({
    settingsStore: {
        implementation: 'lnsocket',
        pubkey: '',
        host: '',
        port: '',
        rune: '',
        lnsocketPrivateKey: ''
    },
    nodeInfoStore: {
        nodeInfo: {
            version: 'v25.12',
            api_version: ''
        }
    }
}));
jest.mock('react-native-tcp-socket', () => ({
    __esModule: true,
    default: {
        createConnection: jest.fn()
    }
}));

const VALID_PUBKEY =
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
const VALID_PRIVKEY =
    '0000000000000000000000000000000000000000000000000000000000000001';
const VALID_RUNE = 'test-rune-token-123';

const createMockLnInstance = () => {
    const connectionStatus$ = new BehaviorSubject<string>('disconnected');
    const instance = {
        connectionStatus$,
        connect: jest.fn(async () => {
            connectionStatus$.next('connected');
            return true;
        }),
        disconnect: jest.fn(() => {
            connectionStatus$.next('disconnected');
        }),
        commando: jest.fn(async (_args?: any): Promise<any> => ({}))
    };
    return instance;
};

describe('LNSocket key generation', () => {
    it('generates distinct valid secp256k1 private keys', () => {
        const keyA = generateLNSocketPrivateKey();
        const keyB = generateLNSocketPrivateKey();
        expect(isValidSecp256k1PrivateKey(keyA)).toBe(true);
        expect(isValidSecp256k1PrivateKey(keyB)).toBe(true);
        expect(keyA).not.toBe(keyB);
    });

    it('rejects invalid private keys', () => {
        expect(isValidSecp256k1PrivateKey('')).toBe(false);
        expect(isValidSecp256k1PrivateKey('0'.repeat(64))).toBe(false);
        expect(isValidSecp256k1PrivateKey('f'.repeat(64))).toBe(false);
        expect(isValidSecp256k1PrivateKey('not-hex')).toBe(false);
    });
});

describe('LNSocket backend', () => {
    let mockLn: ReturnType<typeof createMockLnInstance>;
    let backend: LNSocket;

    beforeEach(() => {
        jest.clearAllMocks();
        mockLn = createMockLnInstance();
        (Lnmessage as unknown as jest.Mock).mockImplementation(() => mockLn);

        settingsStore.implementation = 'lnsocket';
        settingsStore.pubkey = VALID_PUBKEY;
        settingsStore.host = '192.168.1.50';
        settingsStore.port = '9735';
        settingsStore.rune = VALID_RUNE;
        settingsStore.lnsocketPrivateKey = VALID_PRIVKEY;

        backend = new LNSocket();
    });

    afterEach(async () => {
        await backend.disconnect();
    });

    it('initializes Lnmessage with TCP socket adapter and persisted private key', async () => {
        await backend.init();

        expect(Lnmessage).toHaveBeenCalledTimes(1);
        const options = (Lnmessage as unknown as jest.Mock).mock.calls[0][0];
        expect(options.remoteNodePublicKey).toBe(VALID_PUBKEY);
        expect(options.ip).toBe('192.168.1.50');
        expect(options.port).toBe(9735);
        expect(options.privateKey).toBe(VALID_PRIVKEY);
        expect(options.tcpSocket).toBeDefined();
        expect(options.wsProtocol).toBeUndefined();
    });

    it('uses WebSocket mode without tcpSocket when host uses ws:// or wss://', async () => {
        settingsStore.host = 'wss://cln.example.com:7272';
        await backend.init();

        const options = (Lnmessage as unknown as jest.Mock).mock.calls[0][0];
        expect(options.ip).toBe('cln.example.com');
        expect(options.port).toBe(7272);
        expect(options.wsProtocol).toBe('wss:');
        expect(options.tcpSocket).toBeUndefined();
    });

    it('generates a random private key when none is saved in settingsStore', async () => {
        settingsStore.lnsocketPrivateKey = '';
        await backend.init();

        const options = (Lnmessage as unknown as jest.Mock).mock.calls[0][0];
        expect(isValidSecp256k1PrivateKey(options.privateKey)).toBe(true);
    });

    it('rejects invalid pubkey or missing host with requestNotSent', async () => {
        settingsStore.pubkey = 'bad-pubkey';
        let caught: any;
        try {
            await backend.init();
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(isRequestNotSent(caught)).toBe(true);

        settingsStore.pubkey = VALID_PUBKEY;
        settingsStore.host = '';
        caught = undefined;
        try {
            await backend.init();
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(isRequestNotSent(caught)).toBe(true);
    });

    it('tracks connection state via connect, isConnected, and disconnect', async () => {
        expect(await backend.isConnected()).toBe(false);

        await expect(backend.connect()).resolves.toBe(true);
        expect(await backend.isConnected()).toBe(true);

        await backend.disconnect();
        expect(mockLn.disconnect).toHaveBeenCalledTimes(1);
        expect(await backend.isConnected()).toBe(false);
    });

    it('routes CLNRest methods over Commando with proper RPC params', async () => {
        mockLn.commando.mockResolvedValueOnce({
            id: VALID_PUBKEY,
            alias: 'my-cln',
            version: 'v25.12'
        });

        const info = await backend.getMyNodeInfo();
        expect(info.alias).toBe('my-cln');
        expect(mockLn.commando).toHaveBeenCalledWith({
            method: 'getinfo',
            params: {},
            rune: VALID_RUNE
        });

        // Verify withdraw uses "destination" (not the "desination" typo)
        mockLn.commando.mockResolvedValueOnce({ txid: 'abc123' });
        await backend.sendCoins({
            addr: 'bc1qexampleaddress',
            amount: 50000,
            sat_per_vbyte: '2.5'
        } as any);
        expect(mockLn.commando).toHaveBeenLastCalledWith({
            method: 'withdraw',
            params: {
                destination: 'bc1qexampleaddress',
                feerate: '2500perkb',
                satoshi: 50000
            },
            rune: VALID_RUNE
        });
    });

    it('routes getUTXOs through Commando instead of CLNRest HTTP', async () => {
        mockLn.commando.mockImplementation(async ({ method }: any) => {
            if (method === 'listfunds') {
                return {
                    outputs: [
                        {
                            txid: 'tx1',
                            output: 0,
                            amount_msat: 100000000,
                            status: 'confirmed',
                            blockheight: 800000,
                            reserved: false
                        }
                    ]
                };
            }
            if (method === 'getinfo') {
                return { blockheight: 800005 };
            }
            return {};
        });

        const utxos = await backend.getUTXOs();
        expect(utxos.outputs).toHaveLength(1);
        expect(utxos.outputs[0].confirmations).toBe(6);
        expect(mockLn.commando).toHaveBeenCalledWith({
            method: 'listfunds',
            params: {},
            rune: VALID_RUNE
        });
        expect(mockLn.commando).toHaveBeenCalledWith({
            method: 'getinfo',
            params: {},
            rune: VALID_RUNE
        });
    });

    it('routes getSpliceHistory through Commando instead of CLNRest HTTP', async () => {
        const originalNodeInfo = nodeInfoStore.nodeInfo;
        nodeInfoStore.nodeInfo = { version: 'v26.06.8' };
        try {
            mockLn.commando.mockImplementation(async ({ method }: any) => {
                if (method === 'sql') {
                    return { rows: [] };
                }
                if (method === 'listtransactions') {
                    return { transactions: [] };
                }
                return {};
            });

            const history = await backend.getSpliceHistory();
            expect(history.splices).toEqual([]);
            expect(mockLn.commando).toHaveBeenCalledWith({
                method: 'sql',
                params: {
                    query: "SELECT account, tag, outpoint, credit_msat, debit_msat, txid, blockheight, timestamp FROM bkpr_accountevents WHERE tag IN ('channel_open', 'channel_close') OR (account = 'wallet' AND tag IN ('deposit', 'withdrawal')) ORDER BY timestamp DESC LIMIT 500"
                },
                rune: VALID_RUNE
            });
            expect(mockLn.commando).toHaveBeenCalledWith({
                method: 'listtransactions',
                params: {},
                rune: VALID_RUNE
            });
        } finally {
            nodeInfoStore.nodeInfo = originalNodeInfo;
        }
    });

    it('strips undefined params and rejects missing rune with requestNotSent', async () => {
        mockLn.commando.mockResolvedValueOnce({ routes: [] });
        await backend.getRoutes({
            source: VALID_PUBKEY,
            destination: VALID_PUBKEY,
            amount_msat: 100000,
            layers: undefined
        });

        expect(mockLn.commando).toHaveBeenCalledWith({
            method: 'getroutes',
            params: {
                source: VALID_PUBKEY,
                destination: VALID_PUBKEY,
                amount_msat: 100000
            },
            rune: VALID_RUNE
        });

        settingsStore.rune = '';
        let caught: any;
        try {
            await backend.rpc('getinfo');
        } catch (err) {
            caught = err;
        }
        expect(caught).toBeInstanceOf(Error);
        expect(isRequestNotSent(caught)).toBe(true);
    });

    it('tags CLN JSON-RPC errors so payment tracking recognizes node refusals', async () => {
        await backend.connect();
        mockLn.commando.mockRejectedValueOnce({
            code: -32602,
            message: 'Insufficient funds'
        });

        let caught: any;
        try {
            await backend.rpc('withdraw', { destination: 'bc1q...' });
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(Error);
        expect(caught.message).toBe('Insufficient funds');
        expect(caught.jsonRpcCode).toBe(-32602);
        expect(mayHaveBeenSent(caught, 'lnsocket')).toBe(false);
        expect(isNodeAnswer(caught, 'lnsocket')).toBe(true);
    });

    it('rejects promptly when socket disconnects mid-RPC and treats it as transport failure', async () => {
        await backend.connect();
        mockLn.commando.mockImplementationOnce(
            () => new Promise(() => {}) // never resolves
        );

        const pending = backend.rpc('pay', { bolt11: 'lnbc...' }, 5000);
        // Trigger disconnect on next microtask
        await Promise.resolve();
        mockLn.connectionStatus$.next('disconnected');

        let caught: any;
        try {
            await pending;
        } catch (err) {
            caught = err;
        }

        expect(caught).toBeInstanceOf(Error);
        expect(caught.message).toContain('disconnected');
        expect(mayHaveBeenSent(caught, 'lnsocket')).toBe(true);
        expect(isNodeAnswer(caught, 'lnsocket')).toBe(false);
    });

    it('times out stalled RPC requests', async () => {
        await backend.connect();
        mockLn.commando.mockImplementationOnce(() => new Promise(() => {}));

        await expect(backend.rpc('getinfo', {}, 25)).rejects.toThrow(
            'LNSocket RPC "getinfo" timed out'
        );
    });

    it('reinitializes when node host or pubkey changes', async () => {
        await backend.connect();
        expect(Lnmessage).toHaveBeenCalledTimes(1);

        const secondLn = createMockLnInstance();
        (Lnmessage as unknown as jest.Mock).mockImplementationOnce(
            () => secondLn
        );

        settingsStore.host = '10.0.0.99';
        await backend.connect();

        expect(mockLn.disconnect).toHaveBeenCalledTimes(1);
        expect(Lnmessage).toHaveBeenCalledTimes(2);
    });
});

describe('LNSocket URI parsing and wallet identity', () => {
    it('parses clncommando://, commando://, and lnsocket:// connection strings', () => {
        expect(
            ConnectionFormatUtils.processLNSocketConnectUrl(
                `clncommando://${VALID_PUBKEY}@node.example.com:9736?rune=abc%3D123`
            )
        ).toEqual({
            pubkey: VALID_PUBKEY,
            host: 'node.example.com',
            port: '9736',
            rune: 'abc=123',
            implementation: 'lnsocket'
        });

        expect(
            ConnectionFormatUtils.processLNSocketConnectUrl(
                `lnsocket://${VALID_PUBKEY}@[2001:db8::1]?rune=r1`
            )
        ).toEqual({
            pubkey: VALID_PUBKEY,
            host: '2001:db8::1',
            port: '9735',
            rune: 'r1',
            implementation: 'lnsocket'
        });
    });

    it('identifies identical and distinct lnsocket wallets', () => {
        const nodeA = {
            implementation: 'lnsocket',
            pubkey: VALID_PUBKEY,
            host: '10.0.0.1',
            port: '9735',
            rune: VALID_RUNE
        };
        expect(isSameWallet(nodeA, { ...nodeA, nickname: 'Renamed CLN' })).toBe(
            true
        );
        expect(isSameWallet(nodeA, { ...nodeA, host: '10.0.0.2' })).toBe(false);
        expect(isSameWallet(nodeA, { ...nodeA, rune: 'other-rune' })).toBe(
            false
        );
    });
});
