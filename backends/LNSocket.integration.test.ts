/**
 * @jest-environment node
 */
// Integration test against a real Core Lightning node on regtest.
// Skipped unless CLN_INTEGRATION=1 and CLN_PUBKEY / CLN_RUNE are set.
// react-native-tcp-socket is replaced by Node's net.Socket, which exposes the
// same 'connect' | 'data' | 'error' | 'close' events, write, end and destroy.

jest.mock('react-native-tcp-socket', () => {
    const net = require('net');
    return {
        __esModule: true,
        default: {
            createConnection: (opts: { host: string; port: number }) =>
                net.createConnection({ host: opts.host, port: opts.port })
        }
    };
});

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

import LNSocket from './LNSocket';

const enabled = process.env.CLN_INTEGRATION === '1';
const describeIf = enabled ? describe : describe.skip;

describeIf('LNSocket against a real Core Lightning node', () => {
    let backend: LNSocket;

    beforeAll(() => {
        Object.assign(mockSettings, {
            host: process.env.CLN_HOST || '127.0.0.1',
            port: process.env.CLN_PORT || '19735',
            pubkey: process.env.CLN_PUBKEY,
            rune: process.env.CLN_RUNE,
            implementation: 'lnsocket'
        });
        backend = new LNSocket();
    });

    afterAll(async () => {
        await backend.disconnect();
    });

    it('connects over TCP and completes the Noise handshake', async () => {
        expect(await backend.connect()).toBe(true);
        expect(await backend.isConnected()).toBe(true);
    }, 40000);

    it('reads node info through Commando', async () => {
        const info: any = await backend.getMyNodeInfo();
        console.log('getinfo:', info.id, info.alias, info.version);
        expect(info.id).toBe(process.env.CLN_PUBKEY);
        expect(typeof info.version).toBe('string');
    }, 40000);

    it('lists funds, channels and balances through inherited CLN methods', async () => {
        const funds: any = await backend.getUTXOs();
        console.log('utxos:', JSON.stringify(funds).slice(0, 200));
        const channels: any = await backend.getChannels();
        expect(Array.isArray(channels.channels)).toBe(true);
        const balance: any = await backend.getLightningBalance();
        console.log(
            'lightning balance:',
            JSON.stringify(balance).slice(0, 200)
        );
        const chain: any = await backend.getBlockchainBalance();
        console.log('chain balance:', JSON.stringify(chain).slice(0, 200));
    }, 40000);

    it('creates and lists an invoice', async () => {
        const invoice: any = await backend.createInvoice({
            value: '1000',
            expiry_seconds: '3600',
            memo: 'zeus lnsocket integration'
        });
        const bolt11 = invoice.payment_request || invoice.bolt11;
        console.log('invoice created:', String(bolt11).slice(0, 30));
        expect(String(bolt11).startsWith('lnbcrt')).toBe(true);
        const list: any = await backend.getInvoices();
        const invoices = list.invoices || list;
        expect(
            invoices.some((i: any) =>
                String(i.description || i.memo || '').includes(
                    'zeus lnsocket integration'
                )
            )
        ).toBe(true);
    }, 40000);

    it('runs concurrent requests on one connection', async () => {
        const results = await Promise.all([
            backend.postRequest('/v1/getinfo'),
            backend.postRequest('/v1/listfunds'),
            backend.postRequest('/v1/listpeers'),
            backend.postRequest('/v1/listinvoices')
        ]);
        expect(results).toHaveLength(4);
        expect((results[0] as any).id).toBe(process.env.CLN_PUBKEY);
    }, 40000);

    it('surfaces a Commando error for an unknown method', async () => {
        await expect(
            backend.postRequest('/v1/definitelynotamethod')
        ).rejects.toThrow();
    }, 40000);

    it('rejects a bad rune', async () => {
        const good = mockSettings.rune;
        mockSettings.rune = 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
        const other = new LNSocket();
        await expect(other.postRequest('/v1/getinfo')).rejects.toThrow();
        await other.disconnect();
        mockSettings.rune = good;
    }, 40000);

    it('reconnects after disconnect', async () => {
        await backend.disconnect();
        expect(await backend.isConnected()).toBe(false);
        const info: any = await backend.getMyNodeInfo();
        expect(info.id).toBe(process.env.CLN_PUBKEY);
        expect(await backend.isConnected()).toBe(true);
    }, 40000);
});
