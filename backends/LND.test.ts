// backends/ has no other test files: these mocks stand in for the native
// modules LND.ts pulls in at import time (blob-util, and nitro-tor via
// TorUtils). They are import-time scaffolding only — getURL touches none
// of them.
jest.mock('react-native-blob-util', () => ({
    __esModule: true,
    default: { fetch: jest.fn(), config: jest.fn() }
}));
jest.mock('../stores/Stores');
jest.mock('../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    isOnionHttpsUrl: jest.fn(),
    RequestMethod: {}
}));
// stands in for the native Tor transport; records each socket it opens
const mockTorSockets: any[] = [];
jest.mock('../utils/TorWebSocket', () => ({
    __esModule: true,
    default: class {
        url: string;
        headers: any;
        listeners: { [event: string]: Array<(e: any) => void> } = {};
        sent: string[] = [];
        constructor(url: string, headers: any) {
            this.url = url;
            this.headers = headers;
            mockTorSockets.push(this);
        }
        addEventListener(event: string, fn: (e: any) => void) {
            (this.listeners[event] ||= []).push(fn);
        }
        send(data: string) {
            this.sent.push(data);
        }
        close() {}
        emit(event: string, e: any = {}) {
            (this.listeners[event] || []).forEach((fn) => fn(e));
        }
    }
}));

import ReactNativeBlobUtil from 'react-native-blob-util';
import LND from './LND';
import LndHub from './LndHub';
import { LNURLAUTH_CANONICAL_PHRASE } from '../utils/LnurlAuthUtils';
import { nodeInfoStore, settingsStore } from '../stores/Stores';
import { localeString } from '../utils/LocaleUtils';
import Base64Utils from '../utils/Base64Utils';
import {
    isNodeResponse,
    isPaymentRefusedAsDuplicate
} from '../utils/PaymentLookupUtils';

describe('LND.getURL', () => {
    const lnd = new LND();
    const url = (host: string, port: string | number = '', ws = false) =>
        lnd.getURL(host, port, '/v1/route', ws);

    describe('scheme rewriting for WebSocket URLs', () => {
        it('rewrites https to wss and http to ws', () => {
            expect(url('https://node.example.com', 8080, true)).toBe(
                'wss://node.example.com:8080/v1/route'
            );
            expect(url('http://192.168.1.5', 8080, true)).toBe(
                'ws://192.168.1.5:8080/v1/route'
            );
        });

        it('leaves a host containing "http" in its name intact', () => {
            // Regression: a bare string replace rewrites the first match
            // anywhere, so these were sent to a different — and
            // attacker-registrable — host, carrying the macaroon.
            expect(url('https://httpbin.org', 8080, true)).toBe(
                'wss://httpbin.org:8080/v1/route'
            );
            expect(url('https://api.http-relay.com', '', true)).toBe(
                'wss://api.http-relay.com/v1/route'
            );
        });

        it('leaves an http host containing "https" in its name intact', () => {
            // Compounding case: "myhttpserver" contains the substring
            // "https", so this hit the *first* replace and came out with
            // the right scheme but the wrong host.
            expect(url('http://myhttpserver.local', 3000, true)).toBe(
                'ws://myhttpserver.local:3000/v1/route'
            );
        });

        it('rewrites only the scheme, never a later occurrence', () => {
            expect(url('https://http.http', '', true)).toBe(
                'wss://http.http/v1/route'
            );
        });

        it('handles onion hosts', () => {
            expect(url('https://abcdef.onion', 10009, true)).toBe(
                'wss://abcdef.onion:10009/v1/route'
            );
        });

        it('defaults a schemeless host to https, then to wss', () => {
            expect(url('node.example.com', 8080, true)).toBe(
                'wss://node.example.com:8080/v1/route'
            );
            // a schemeless host containing "http" is equally protected
            expect(url('httpbin.org', 8080, true)).toBe(
                'wss://httpbin.org:8080/v1/route'
            );
        });
    });

    describe('without the ws flag', () => {
        it('leaves the scheme alone', () => {
            expect(url('https://node.example.com', 8080)).toBe(
                'https://node.example.com:8080/v1/route'
            );
            expect(url('http://node.example.com', 8080)).toBe(
                'http://node.example.com:8080/v1/route'
            );
        });

        it('does not touch "http" inside a hostname either', () => {
            expect(url('https://httpbin.org', 8080)).toBe(
                'https://httpbin.org:8080/v1/route'
            );
        });
    });

    describe('host and port assembly', () => {
        it('omits the port when falsy', () => {
            expect(url('https://node.example.com')).toBe(
                'https://node.example.com/v1/route'
            );
        });

        it('strips a trailing slash before appending the route', () => {
            expect(
                lnd.getURL('https://node.example.com/', '', '/v1/route')
            ).toBe('https://node.example.com/v1/route');
        });

        it('strips the trailing slash on ws URLs too', () => {
            expect(
                lnd.getURL('https://node.example.com/', '', '/v1/route', true)
            ).toBe('wss://node.example.com/v1/route');
        });
    });

    // #5584: the server address may carry a path (accepted since #2594);
    // the port belongs on the host, before that path
    describe('server address with a path', () => {
        it('puts the port between the host and the path', () => {
            expect(url('https://example.com/lnd', 8443)).toBe(
                'https://example.com:8443/lnd/v1/route'
            );
            expect(url('example.com/lnd', 8443)).toBe(
                'https://example.com:8443/lnd/v1/route'
            );
            expect(url('https://192.168.1.5/lnd', 8443)).toBe(
                'https://192.168.1.5:8443/lnd/v1/route'
            );
            expect(url('https://[2001:db8::1]/lnd', 8443)).toBe(
                'https://[2001:db8::1]:8443/lnd/v1/route'
            );
        });

        it('drops a trailing slash after the host or the path', () => {
            expect(url('https://example.com/', 8443)).toBe(
                'https://example.com:8443/v1/route'
            );
            expect(url('https://example.com/lnd/', 8443)).toBe(
                'https://example.com:8443/lnd/v1/route'
            );
        });

        it('does the same for ws URLs', () => {
            expect(url('https://example.com/lnd', 8443, true)).toBe(
                'wss://example.com:8443/lnd/v1/route'
            );
        });

        it('keeps a path stored in the port field working', () => {
            expect(url('https://example.com', '8443/lnd')).toBe(
                'https://example.com:8443/lnd/v1/route'
            );
            expect(url('https://example.com', '8443/')).toBe(
                'https://example.com:8443/v1/route'
            );
        });

        it('leaves a path-only address without a port unchanged', () => {
            expect(url('https://example.com/lnd')).toBe(
                'https://example.com/lnd/v1/route'
            );
        });
    });
});

describe('LND.createInvoice', () => {
    // the hash NWC make_invoice passes: hex SHA-256 of the description
    const HASH_HEX = 'ab'.repeat(32);

    let lnd: LND;
    let postRequest: jest.SpyInstance;

    beforeEach(() => {
        lnd = new LND();
        postRequest = jest.spyOn(lnd, 'postRequest').mockResolvedValue({});
    });

    const body = () => postRequest.mock.calls[0][1];

    it('sends a description hash as base64, the encoding of the REST gateway', async () => {
        await lnd.createInvoice({
            memo: 'zap',
            value: '21',
            description_hash: HASH_HEX
        });

        expect(postRequest.mock.calls[0][0]).toBe('/v1/invoices');
        expect(body().description_hash).toBe(
            Buffer.from(HASH_HEX, 'hex').toString('base64')
        );
        expect(body().memo).toBe('zap');
    });

    // lnd refuses a memo over 1024 bytes even next to a hash
    it('cuts a long memo to 1024 bytes when a description hash is set', async () => {
        await lnd.createInvoice({
            memo: 'z'.repeat(1100),
            value: '21',
            description_hash: HASH_HEX
        });

        expect(body().memo).toBe('z'.repeat(1024));
    });

    it('sends a long memo unchanged without a description hash', async () => {
        await lnd.createInvoice({ memo: 'z'.repeat(1100), value: '21' });

        expect(body().memo).toBe('z'.repeat(1100));
    });

    it('sends no description hash when there is none', async () => {
        await lnd.createInvoice({ memo: 'plain', value: '21' });

        expect(body().description_hash).toBeUndefined();
    });

    it('supports description hash invoices', () => {
        expect(lnd.supportsDescriptionHashInvoices()).toBe(true);
    });

    // lnd puts the hash in the invoice whatever the memo says
    it('takes a description hash without its description', () => {
        expect(lnd.supportsDescriptionHashOnlyInvoices()).toBe(true);
    });

    // LndHub extends LND but its createInvoice sends no hash
    it('does not leak the support to LndHub, which extends LND', () => {
        expect(new LndHub().supportsDescriptionHashInvoices()).toBe(false);
        expect(new LndHub().supportsDescriptionHashOnlyInvoices()).toBe(false);
    });
});

describe('LND.watchInvoicePaid', () => {
    // LND's REST API returns the preimage in base64; callers get hex
    const PREIMAGE = '0f'.repeat(32);
    // a settled lookupInvoice result paying `sats`
    const settled = (sats: number) => ({
        settled: true,
        state: 'SETTLED',
        amt_paid_sat: String(sats),
        payment_request: 'lnbc1test',
        r_preimage: Buffer.from(PREIMAGE, 'hex').toString('base64')
    });
    const open = () => ({ settled: false, state: 'OPEN', value: '7100' });

    let lnd: LND;
    let lookupInvoice: jest.SpyInstance;

    beforeEach(() => {
        jest.useFakeTimers();
        lnd = new LND();
        lookupInvoice = jest.spyOn(lnd, 'lookupInvoice');
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    // advance one poll interval and let the lookup promise settle
    const tick = async () => {
        jest.advanceTimersByTime(5000);
        await Promise.resolve();
        await Promise.resolve();
    };

    it('fires once the watched invoice is settled', async () => {
        lookupInvoice.mockResolvedValue(settled(7100));
        const onPaid = jest.fn();
        lnd.watchInvoicePaid({ rHash: 'AQID' }, onPaid);

        await tick();

        expect(lookupInvoice).toHaveBeenCalledWith({ r_hash: '010203' });
        expect(onPaid).toHaveBeenCalledTimes(1);
        expect(onPaid).toHaveBeenCalledWith({
            amountSat: 7100,
            tx: 'lnbc1test',
            preimage: PREIMAGE
        });
    });

    it('passes no preimage when the node returns none', async () => {
        lookupInvoice.mockResolvedValue({
            ...settled(7100),
            r_preimage: null
        });
        const onPaid = jest.fn();
        lnd.watchInvoicePaid({ rHash: 'AQID' }, onPaid);

        await tick();

        expect(onPaid).toHaveBeenCalledTimes(1);
        expect(onPaid.mock.calls[0][0].preimage).toBeUndefined();
    });

    it('fires when the node invoice is for less than the Receive amount', async () => {
        // with the Flow LSP, a 1,000 sat Receive creates a node invoice
        // for 1,000 minus the LSP fee
        lookupInvoice.mockResolvedValue(settled(900));
        const onPaid = jest.fn();
        lnd.watchInvoicePaid({ rHash: 'AQID' }, onPaid);

        await tick();

        expect(onPaid).toHaveBeenCalledWith({
            amountSat: 900,
            tx: 'lnbc1test',
            preimage: PREIMAGE
        });
    });

    it('does not fire while the invoice is unpaid', async () => {
        lookupInvoice.mockResolvedValue(open());
        const onPaid = jest.fn();
        lnd.watchInvoicePaid({ rHash: 'AQID' }, onPaid);

        await tick();
        await tick();

        expect(lookupInvoice).toHaveBeenCalledTimes(2);
        expect(onPaid).not.toHaveBeenCalled();
    });

    it('does not fire for a settled invoice with nothing paid', async () => {
        lookupInvoice.mockResolvedValue(settled(0));
        const onPaid = jest.fn();
        lnd.watchInvoicePaid({ rHash: 'AQID' }, onPaid);

        await tick();

        expect(onPaid).not.toHaveBeenCalled();
    });

    it('stops polling once unsubscribed', async () => {
        lookupInvoice.mockResolvedValue(open());
        const unsubscribe = lnd.watchInvoicePaid({ rHash: 'AQID' }, jest.fn());

        await tick();
        unsubscribe();
        await tick();
        await tick();

        expect(lookupInvoice).toHaveBeenCalledTimes(1);
    });

    it('stops polling after firing', async () => {
        lookupInvoice.mockResolvedValue(settled(7100));
        const onPaid = jest.fn();
        lnd.watchInvoicePaid({ rHash: 'AQID' }, onPaid);

        await tick();
        await tick();

        expect(lookupInvoice).toHaveBeenCalledTimes(1);
        expect(onPaid).toHaveBeenCalledTimes(1);
    });
});

describe('LND.watchOnchainReceived', () => {
    const tx = (amount: string) => ({
        transactions: [
            {
                tx_hash: 'txid1',
                num_confirmations: 0,
                dest_addresses: ['bc1qwatched'],
                output_details: [{ address: 'bc1qwatched', amount }]
            }
        ]
    });

    beforeEach(() => jest.useFakeTimers());
    afterEach(() => jest.useRealTimers());

    const tick = async () => {
        jest.advanceTimersByTime(7000);
        await Promise.resolve();
        await Promise.resolve();
    };

    it('fires when the output covers the watched sat amount', async () => {
        const lnd = new LND();
        jest.spyOn(lnd, 'getTransactions').mockResolvedValue(tx('7100'));
        const onReceived = jest.fn();
        lnd.watchOnchainReceived(
            {
                address: 'bc1qwatched',
                expectedAmountSat: '7100',
                numConfPreference: 0
            },
            onReceived
        );

        await tick();

        expect(onReceived).toHaveBeenCalledWith({
            amountSat: 7100,
            txid: 'txid1'
        });
    });

    it('fires for an amountless watch with no expected amount', async () => {
        const lnd = new LND();
        jest.spyOn(lnd, 'getTransactions').mockResolvedValue(tx('500'));
        const onReceived = jest.fn();
        lnd.watchOnchainReceived(
            { address: 'bc1qwatched', numConfPreference: 0 },
            onReceived
        );

        await tick();

        expect(onReceived).toHaveBeenCalledTimes(1);
    });

    it('does not fire for a smaller output', async () => {
        const lnd = new LND();
        jest.spyOn(lnd, 'getTransactions').mockResolvedValue(tx('7099'));
        const onReceived = jest.fn();
        lnd.watchOnchainReceived(
            {
                address: 'bc1qwatched',
                expectedAmountSat: '7100',
                numConfPreference: 0
            },
            onReceived
        );

        await tick();

        expect(onReceived).not.toHaveBeenCalled();
    });

    it('does not treat a NaN expected amount as amountless', async () => {
        const lnd = new LND();
        jest.spyOn(lnd, 'getTransactions').mockResolvedValue(tx('500'));
        const onReceived = jest.fn();
        lnd.watchOnchainReceived(
            {
                address: 'bc1qwatched',
                expectedAmountSat: NaN,
                numConfPreference: 0
            },
            onReceived
        );

        await tick();

        expect(onReceived).not.toHaveBeenCalled();
    });
});

describe('LND.initChanAcceptor', () => {
    const LSP = '02' + 'aa'.repeat(32);
    const PEER = '03' + 'bb'.repeat(32);
    const OTHER = '03' + 'cc'.repeat(32);

    let sockets: any[];
    const realWebSocket = global.WebSocket;

    class FakeWebSocket {
        listeners: { [event: string]: Array<(e: any) => void> } = {};
        sent: any[] = [];
        constructor() {
            sockets.push(this);
        }
        addEventListener(event: string, fn: (e: any) => void) {
            (this.listeners[event] ||= []).push(fn);
        }
        send(data: string) {
            this.sent.push(JSON.parse(data));
        }
        emit(event: string, e: any = {}) {
            (this.listeners[event] || []).forEach((fn) => fn(e));
        }
    }

    const request = (ws: FakeWebSocket, pubkey: string, wantsZeroConf = true) =>
        ws.emit('message', {
            data: JSON.stringify({
                result: {
                    node_pubkey: Buffer.from(pubkey, 'hex').toString('base64'),
                    pending_chan_id: 'chan',
                    wants_zero_conf: wantsZeroConf
                }
            })
        });

    beforeEach(() => {
        sockets = [];
        (global as any).WebSocket = FakeWebSocket;
        Object.assign(settingsStore as any, {
            host: 'https://node.example.com',
            port: 8080,
            macaroonHex: 'mac'
        });
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        (global as any).WebSocket = realWebSocket;
        jest.mocked(console.log).mockRestore();
    });

    it('returns the socket it opened', () => {
        const ws = new LND().initChanAcceptor({
            getZeroConfPeers: () => [],
            getLspPubkey: () => undefined
        });
        expect(sockets).toHaveLength(1);
        expect(ws).toBe(sockets[0]);
    });

    it('reads the LSP pubkey when a request arrives, not when it opens', () => {
        let lspPubkey: string | undefined;
        new LND().initChanAcceptor({
            getZeroConfPeers: () => undefined,
            getLspPubkey: () => lspPubkey
        });
        const ws = sockets[0];

        // accept is left out (undefined), which lnd reads as false
        request(ws, LSP);
        expect(ws.sent.pop().accept).toBeFalsy();

        // the Flow info reply lands after the socket was opened
        lspPubkey = LSP;
        request(ws, LSP);
        expect(ws.sent.pop()).toEqual({
            accept: true,
            zero_conf: true,
            pending_chan_id: 'chan'
        });

        request(ws, OTHER);
        expect(ws.sent.pop().accept).toBeFalsy();
    });

    it('reads zeroConfPeers when a request arrives', () => {
        let zeroConfPeers: string[] = [];
        new LND().initChanAcceptor({
            getZeroConfPeers: () => zeroConfPeers,
            getLspPubkey: () => LSP
        });
        const ws = sockets[0];

        request(ws, PEER);
        expect(ws.sent.pop()).toMatchObject({ accept: false });

        zeroConfPeers = [PEER];
        request(ws, PEER);
        expect(ws.sent.pop()).toMatchObject({
            accept: true,
            zero_conf: true
        });
    });

    it('does not mark a normal open from the LSP as zero-conf', () => {
        new LND().initChanAcceptor({
            getZeroConfPeers: () => [PEER],
            getLspPubkey: () => LSP
        });
        const ws = sockets[0];

        request(ws, LSP, false);
        const fromLsp = ws.sent.pop();
        expect(fromLsp.accept).toBe(true);
        expect(fromLsp.zero_conf).toBeFalsy();

        request(ws, PEER, false);
        const fromPeer = ws.sent.pop();
        expect(fromPeer.accept).toBe(true);
        expect(fromPeer.zero_conf).toBeFalsy();
    });
});

describe('LND.subscribeCustomMessages', () => {
    const realWebSocket = global.WebSocket;
    let sockets: any[];

    class FakeWebSocket {
        listeners: { [event: string]: Array<(e: any) => void> } = {};
        constructor() {
            sockets.push(this);
        }
        addEventListener(event: string, fn: (e: any) => void) {
            (this.listeners[event] ||= []).push(fn);
        }
        send() {}
        emit(event: string, e: any = {}) {
            (this.listeners[event] || []).forEach((fn) => fn(e));
        }
    }

    beforeEach(() => {
        sockets = [];
        (global as any).WebSocket = FakeWebSocket;
        Object.assign(settingsStore as any, {
            host: 'https://node.example.com',
            port: 8080,
            macaroonHex: 'mac'
        });
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        (global as any).WebSocket = realWebSocket;
        jest.mocked(console.log).mockRestore();
    });

    // LSPStore keeps this socket to avoid opening one per fetch and to
    // close it on reset
    it('returns the socket it opened', () => {
        const ws = new LND().subscribeCustomMessages(jest.fn(), jest.fn());
        expect(sockets).toHaveLength(1);
        expect(ws).toBe(sockets[0]);
    });

    // LSPStore's error handler relies on these shapes: a string for a
    // socket error, the stream's error object for a server error
    describe('error callback', () => {
        const certWarning = localeString('backends.LND.wsReq.warning');

        it('passes the certificate warning with the socket error message', () => {
            const onError = jest.fn();
            new LND().subscribeCustomMessages(jest.fn(), onError);

            sockets[0].emit('error', { message: 'SSL handshake failed' });

            expect(onError).toHaveBeenCalledWith(
                `${certWarning} (SSL handshake failed)`
            );
        });

        it('passes the certificate warning alone when the socket error has no message', () => {
            const onError = jest.fn();
            new LND().subscribeCustomMessages(jest.fn(), onError);

            sockets[0].emit('error', {});

            expect(onError).toHaveBeenCalledWith(certWarning);
        });

        it('passes the error object from a stream message', () => {
            const onResponse = jest.fn();
            const onError = jest.fn();
            new LND().subscribeCustomMessages(onResponse, onError);
            const error = { code: 2, message: 'permission denied' };

            sockets[0].emit('message', { data: JSON.stringify({ error }) });

            expect(onError).toHaveBeenCalledWith(error);
            expect(onResponse).not.toHaveBeenCalled();
        });
    });
});

describe('LND streams with Use Tor on', () => {
    const realWebSocket = global.WebSocket;
    const certWarning = localeString('backends.LND.wsReq.warning');
    // what TorWebSocketModule reports when the node answers the
    // handshake with a redirect, which it refuses to follow
    const redirectError = "Expected HTTP 101 response but was '302 Found'";
    let directSockets: number;

    beforeEach(() => {
        mockTorSockets.length = 0;
        directSockets = 0;
        (global as any).WebSocket = class {
            constructor() {
                directSockets++;
            }
            addEventListener() {}
            send() {}
        };
        Object.assign(settingsStore as any, {
            host: 'https://abc.onion',
            port: 9443,
            macaroonHex: 'mac',
            enableTor: true
        });
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        (global as any).WebSocket = realWebSocket;
        (settingsStore as any).enableTor = false;
        jest.mocked(console.log).mockRestore();
    });

    const streams: [string, string, (lnd: LND) => any][] = [
        [
            'subscribeCustomMessages',
            'wss://abc.onion:9443/v1/custommessage/subscribe?method=GET',
            (lnd) => lnd.subscribeCustomMessages(jest.fn(), jest.fn())
        ],
        [
            'initChanAcceptor',
            'wss://abc.onion:9443/v1/channels/acceptor?method=POST',
            (lnd) =>
                lnd.initChanAcceptor({
                    getZeroConfPeers: () => [],
                    getLspPubkey: () => ''
                })
        ],
        [
            'openChannelStream',
            'wss://abc.onion:9443/v1/channels/stream?method=POST',
            (lnd) =>
                lnd
                    .openChannelStream({ node_pubkey_string: '02ab' } as any)
                    .catch(() => {})
        ]
    ];

    it.each(streams)(
        '%s opens the socket through Tor, never directly',
        (_name, url, open) => {
            open(new LND());

            expect(directSockets).toBe(0);
            expect(mockTorSockets).toHaveLength(1);
            expect(mockTorSockets[0].url).toBe(url);
            expect(mockTorSockets[0].headers).toEqual({
                'Grpc-Metadata-Macaroon': 'mac'
            });
        }
    );

    it('opens the socket directly with Use Tor off', () => {
        (settingsStore as any).enableTor = false;

        new LND().subscribeCustomMessages(jest.fn(), jest.fn());

        expect(directSockets).toBe(1);
        expect(mockTorSockets).toHaveLength(0);
    });

    it('passes a refused redirect to the custom message error callback', () => {
        const onError = jest.fn();
        new LND().subscribeCustomMessages(jest.fn(), onError);

        mockTorSockets[0].emit('error', { message: redirectError });
        mockTorSockets[0].emit('close');

        expect(onError).toHaveBeenCalledWith(
            `${certWarning} (${redirectError})`
        );
    });

    it('rejects openChannelStream with a refused redirect', async () => {
        const outcome = new LND()
            .openChannelStream({ node_pubkey_string: '02ab' } as any)
            .catch((error: any) => error);

        mockTorSockets[0].emit('error', { message: redirectError });
        mockTorSockets[0].emit('close');

        expect(await outcome).toBe(`${certWarning} (${redirectError})`);
    });
});

describe('LND WebSocket calls whose socket closes', () => {
    const connectionError = localeString(
        'backends.LND.restReq.connectionError'
    );
    const psbtFund = { result: { psbt_fund: { psbt: 'cHNidP8=' } } };

    const calls: [string, (lnd: LND) => Promise<any>][] = [
        [
            'openChannelStream',
            (lnd) =>
                lnd.openChannelStream({
                    node_pubkey_string: '02ab'
                } as any) as Promise<any>
        ]
    ];

    const realWebSocket = global.WebSocket;
    let listeners: { [event: string]: (e?: any) => void };
    let lnd: LND;

    beforeEach(() => {
        listeners = {};
        (global as any).WebSocket = jest.fn(() => ({
            send: jest.fn(),
            addEventListener: (event: string, listener: (e?: any) => void) => {
                listeners[event] = listener;
            }
        }));
        lnd = new LND();
        jest.spyOn(lnd, 'getURL').mockReturnValue('wss://node.example.com');
    });

    afterEach(() => {
        global.WebSocket = realWebSocket;
    });

    it.each(calls)(
        '%s rejects, rather than throws, when there was no response',
        async (_name, call) => {
            const outcome = call(lnd).catch((error: any) => error);
            expect(() => listeners.close()).not.toThrow();
            expect(await outcome).toBe(connectionError);
        }
    );

    it.each(calls)(
        "%s keeps the node's error when the socket closes after it",
        async (_name, call) => {
            const outcome = call(lnd).catch((error: any) => error);
            listeners.message({
                data: JSON.stringify({ error: { message: 'peer offline' } })
            });
            expect(() => listeners.close()).not.toThrow();
            expect(await outcome).toEqual({ message: 'peer offline' });
        }
    );

    it.each(calls)(
        '%s resolves with the last response before the close',
        async (_name, call) => {
            const outcome = call(lnd);
            listeners.message({ data: JSON.stringify({ result: 1 }) });
            listeners.message({ data: JSON.stringify({ result: 2 }) });
            listeners.close();
            await expect(outcome).resolves.toEqual({ result: 2 });
        }
    );

    it('openChannelStream does not throw when the peer cancels after psbt_fund', async () => {
        // the funding PSBT is out for signing: psbt_fund has settled the
        // promise and the stream carries nothing else until LND ends it
        const outcome = lnd.openChannelStream({
            node_pubkey_string: '02ab'
        } as any);
        listeners.message({ data: JSON.stringify(psbtFund) });
        listeners.message({
            data: JSON.stringify({
                error: { message: 'remote canceled funding' }
            })
        });
        expect(() => listeners.close()).not.toThrow();
        await expect(outcome).resolves.toMatchObject(psbtFund);
    });

    // a batch publishes only once every earlier channel is pending (#5240)
    describe('chanPending', () => {
        const fundedOpen = async () => {
            const outcome = lnd.openChannelStream({
                node_pubkey_string: '02ab'
            } as any) as Promise<any>;
            listeners.message({ data: JSON.stringify(psbtFund) });
            // wrapped, or the async function would wait for it
            return { chanPending: (await outcome).chanPending };
        };

        it('resolves with the chan_pending update that follows psbt_fund', async () => {
            const { chanPending } = await fundedOpen();
            const update = {
                result: { chan_pending: { txid: 'dHhpZA==', output_index: 1 } }
            };
            // an update without chan_pending does not settle it
            listeners.message({
                data: JSON.stringify({
                    result: { pending_chan_id: 'cGVuZGluZw==' }
                })
            });
            listeners.message({ data: JSON.stringify(update) });
            listeners.close();
            await expect(chanPending).resolves.toEqual(update);
        });

        it("rejects with the node's error when the peer fails before signing", async () => {
            const { chanPending } = await fundedOpen();
            listeners.message({
                data: JSON.stringify({
                    error: { message: 'remote canceled funding' }
                })
            });
            listeners.close();
            await expect(chanPending).rejects.toEqual({
                message: 'remote canceled funding'
            });
        });

        it('rejects when the socket closes before chan_pending', async () => {
            const { chanPending } = await fundedOpen();
            listeners.close();
            await expect(chanPending).rejects.toBe(connectionError);
        });

        it('rejects when the socket fails before chan_pending', async () => {
            const { chanPending } = await fundedOpen();
            listeners.error({ message: 'reset' });
            await expect(chanPending).rejects.toEqual(
                expect.stringContaining('(reset)')
            );
        });
    });
});

describe('LND.openChannelStream', () => {
    const realWebSocket = global.WebSocket;

    afterEach(() => {
        global.WebSocket = realWebSocket;
    });

    it('sends the close address, as openChannelSync does', () => {
        const send = jest.fn();
        (global as any).WebSocket = jest.fn(() => ({
            send,
            addEventListener: (event: string, listener: () => void) =>
                event === 'open' && listener()
        }));
        const lnd = new LND();
        jest.spyOn(lnd, 'getURL').mockReturnValue('wss://node.example.com');

        lnd.openChannelStream({
            node_pubkey_string: '02ab',
            local_funding_amount: '500000',
            close_address: 'bc1qclose',
            funding_shim: { psbt_shim: { pending_chan_id: 'id' } }
        } as any);

        expect(JSON.parse(send.mock.calls[0][0]).close_address).toBe(
            'bc1qclose'
        );
    });
});

describe('LND.lookupPayment', () => {
    // contains both base64url-swapped characters (_ and -) when encoded
    const HASH_HEX =
        '9f1459d8a2ac9353e6e229e4d85b11d1830b6a25f7f3f1786a107ecfd86f5d34';
    // padded: lnd's REST gateway rejects an unpadded 32-byte hash
    const HASH_B64URL = 'nxRZ2KKsk1Pm4ink2FsR0YMLaiX38_F4ahB-z9hvXTQ=';

    const makeLnd = () => {
        const lnd: any = new LND();
        lnd.getRequest = jest.fn();
        lnd.getPayments = jest.fn();
        return lnd;
    };

    it('resolves a terminal payment from TrackPaymentV2 without scanning', async () => {
        const lnd = makeLnd();
        const payment = { payment_hash: HASH_HEX, status: 'SUCCEEDED' };
        lnd.getRequest.mockResolvedValue({ result: payment });

        await expect(
            lnd.lookupPayment({ payment_hash: HASH_HEX })
        ).resolves.toBe(payment);
        expect(lnd.getRequest).toHaveBeenCalledWith(
            `/v2/router/track/${HASH_B64URL}`,
            { no_inflight_updates: true },
            expect.any(Number)
        );
        expect(lnd.getPayments).not.toHaveBeenCalled();
    });

    it('waits trackTimeoutMs for the track request when given', async () => {
        const lnd = makeLnd();
        lnd.getRequest.mockResolvedValue({
            result: { payment_hash: HASH_HEX, status: 'SUCCEEDED' }
        });

        await lnd.lookupPayment({ payment_hash: HASH_HEX });
        expect(lnd.getRequest.mock.calls[0][2]).toBe(10000);

        await lnd.lookupPayment({
            payment_hash: HASH_HEX,
            trackTimeoutMs: 2000
        });
        expect(lnd.getRequest.mock.calls[1][2]).toBe(2000);
    });

    it('maps a streamed NOT_FOUND error message to null', async () => {
        const lnd = makeLnd();
        lnd.getRequest.mockResolvedValue({
            error: { code: 5, message: "payment isn't initiated" }
        });

        await expect(
            lnd.lookupPayment({ payment_hash: HASH_HEX })
        ).resolves.toBeNull();
        expect(lnd.getPayments).not.toHaveBeenCalled();
    });

    it('maps a thrown NOT_FOUND error to null', async () => {
        const lnd = makeLnd();
        lnd.getRequest.mockRejectedValue(new Error("payment isn't initiated"));

        await expect(
            lnd.lookupPayment({ payment_hash: HASH_HEX })
        ).resolves.toBeNull();
        expect(lnd.getPayments).not.toHaveBeenCalled();
    });

    it('falls back to the anchored scan when the stream times out (in flight)', async () => {
        const lnd = makeLnd();
        lnd.getRequest.mockRejectedValue(new Error('Request timeout'));
        const inFlight = {
            payment_hash: HASH_HEX.toUpperCase(),
            status: 'IN_FLIGHT'
        };
        lnd.getPayments.mockResolvedValue({
            payments: [{ payment_hash: 'aa'.repeat(32) }, inFlight]
        });

        await expect(
            lnd.lookupPayment({
                payment_hash: HASH_HEX,
                creation_date_start: 1700000000
            })
        ).resolves.toBe(inFlight);
        expect(lnd.getPayments).toHaveBeenCalledWith({
            maxPayments: 50,
            reversed: false,
            creationDateStart: 1700000000
        });
    });

    it('scans the newest page when no dispatch-time anchor is given', async () => {
        const lnd = makeLnd();
        lnd.getRequest.mockRejectedValue(new Error('Request timeout'));
        lnd.getPayments.mockResolvedValue({ payments: [] });

        await expect(
            lnd.lookupPayment({ payment_hash: HASH_HEX })
        ).resolves.toBeNull();
        expect(lnd.getPayments).toHaveBeenCalledWith({
            maxPayments: 50,
            reversed: true
        });
    });

    it('backs up an unexpected response shape with the scan', async () => {
        const lnd = makeLnd();
        lnd.getRequest.mockResolvedValue('');
        const payment = { payment_hash: HASH_HEX, status: 'SUCCEEDED' };
        lnd.getPayments.mockResolvedValue({ payments: [payment] });

        await expect(
            lnd.lookupPayment({ payment_hash: HASH_HEX })
        ).resolves.toBe(payment);
    });

    it('propagates a failure of both the stream and the scan', async () => {
        const lnd = makeLnd();
        lnd.getRequest.mockRejectedValue(new Error('Network request failed'));
        lnd.getPayments.mockRejectedValue(new Error('Network request failed'));

        await expect(
            lnd.lookupPayment({ payment_hash: HASH_HEX })
        ).rejects.toThrow('Network request failed');
    });

    describe('scan fallback', () => {
        const HASH = 'ab'.repeat(32);

        // the track stream times out (payment in flight), then each
        // ListPayments page resolves in order
        const lndWithPages = (...pages: any[]) => {
            const lnd = new LND();
            const getRequest = jest
                .fn()
                .mockRejectedValueOnce(new Error('Request timeout'));
            pages.forEach((p) => getRequest.mockResolvedValueOnce(p));
            (lnd as any).getRequest = getRequest;
            return { lnd, getRequest };
        };

        it('scans ascending from creation_date_start, then the newest page', async () => {
            const { lnd, getRequest } = lndWithPages(
                { payments: [] },
                { payments: [] }
            );

            await expect(
                lnd.lookupPayment({
                    payment_hash: HASH,
                    creation_date_start: 1700000000
                })
            ).resolves.toBeNull();
            expect(getRequest.mock.calls.map(([route]) => route)).toEqual([
                `/v2/router/track/${Base64Utils.hexToBase64(HASH)
                    .replace(/\+/g, '-')
                    .replace(/\//g, '_')}`,
                '/v1/payments?include_incomplete=true&max_payments=50&reversed=false&creation_date_start=1700000000',
                '/v1/payments?include_incomplete=true&max_payments=50&reversed=true'
            ]);
        });

        it('matches the payment hash case-insensitively', async () => {
            const target = {
                payment_hash: HASH.toUpperCase(),
                status: 'SUCCEEDED'
            };
            const { lnd, getRequest } = lndWithPages({ payments: [target] });

            await expect(
                lnd.lookupPayment({
                    payment_hash: HASH,
                    creation_date_start: 1700000000
                })
            ).resolves.toBe(target);
            expect(getRequest).toHaveBeenCalledTimes(2);
        });

        it('rejects as inconclusive when a full bounded page misses', async () => {
            const fullPage = {
                payments: Array.from({ length: 50 }, (_, i) => ({
                    payment_hash: i.toString(16).padStart(64, '0')
                }))
            };
            const { lnd } = lndWithPages(fullPage, { payments: [] });

            await expect(
                lnd.lookupPayment({
                    payment_hash: HASH,
                    creation_date_start: 1700000000
                })
            ).rejects.toMatchObject({ name: 'PaymentLookupInconclusive' });
        });
    });
});

describe('LND.restReq errors', () => {
    const fetchResolving = (response: any) =>
        (ReactNativeBlobUtil.config as jest.Mock).mockReturnValue({
            fetch: jest.fn().mockResolvedValue(response)
        });

    it('tags an error status as a response from the node', async () => {
        const body = JSON.stringify({
            code: 2,
            message: 'invoice expired'
        });
        fetchResolving({
            info: () => ({ status: 500 }),
            json: () => JSON.parse(body),
            data: body
        });

        const error = await new LND()
            .restReq({}, 'https://node:8080/v2/router/send', 'POST', {})
            .catch((e: any) => e);

        expect(error.message).toContain('invoice expired');
        expect(isNodeResponse(error)).toBe(true);
        expect(isPaymentRefusedAsDuplicate(error)).toBe(false);
    });

    it("tags a stream's AlreadyExists error chunk as a duplicate refusal", async () => {
        // grpc-gateway writes a stream error before any message with the
        // HTTP status for the gRPC code (409) and the code in error.code
        const body = JSON.stringify({
            error: { code: 6, message: 'invoice is already paid' }
        });
        fetchResolving({
            info: () => ({ status: 409 }),
            json: () => JSON.parse(body),
            data: body
        });

        const error = await new LND()
            .restReq({}, 'https://node:8080/v2/router/send', 'POST', {
                id: 'already-paid'
            })
            .catch((e: any) => e);

        expect(error.message).toContain('invoice is already paid');
        expect(isPaymentRefusedAsDuplicate(error)).toBe(true);
    });

    it.each([
        ['a 502 HTML page', 502, '<html>Bad Gateway</html>'],
        ['a 504 with an empty body', 504, ''],
        [
            'a 503 from envoy',
            503,
            'upstream connect error or disconnect/reset before headers'
        ],
        [
            'a 502 JSON body with an HTTP status code',
            502,
            '{"code":502,"message":"Bad Gateway"}'
        ],
        [
            'a 503 JSON error chunk with an HTTP status code',
            503,
            '{"error":{"code":503,"message":"Service Unavailable"}}'
        ],
        [
            'a 504 JSON body with a string code',
            504,
            '{"code":"UPSTREAM_TIMEOUT","message":"upstream timed out"}'
        ]
    ])(
        'does not tag %s from a proxy as a response from the node',
        async (_label, status, body) => {
            fetchResolving({
                info: () => ({ status }),
                json: () => JSON.parse(body),
                data: body
            });

            const error = await new LND()
                .restReq({}, 'https://node:8080/v2/router/send', 'POST', {
                    id: `proxy-${status}`
                })
                .catch((e: any) => e);

            expect(error).toBeInstanceOf(Error);
            expect(isNodeResponse(error)).toBe(false);
            expect(isPaymentRefusedAsDuplicate(error)).toBe(false);
        }
    );

    it('does not tag a JSON error body without a gRPC code', async () => {
        const body = JSON.stringify({ message: 'no healthy upstream' });
        fetchResolving({
            info: () => ({ status: 503 }),
            json: () => JSON.parse(body),
            data: body
        });

        const error = await new LND()
            .restReq({}, 'https://node:8080/v2/router/send', 'POST', {
                id: 'json-no-code'
            })
            .catch((e: any) => e);

        expect(isNodeResponse(error)).toBe(false);
    });

    it('does not tag a transport failure', async () => {
        (ReactNativeBlobUtil.config as jest.Mock).mockReturnValue({
            fetch: jest.fn().mockRejectedValue(new Error('connection lost'))
        });

        const error = await new LND()
            .restReq({}, 'https://node:8080/v2/router/send', 'POST', {
                id: 'transport'
            })
            .catch((e: any) => e);

        expect(isNodeResponse(error)).toBe(false);
    });
});

describe('LND.getTransactions', () => {
    afterEach(() => {
        nodeInfoStore.nodeInfo = {};
    });

    // Follows lnd 0.19+: a negative height is the top of the range, blocks
    // are read backwards when start > end, unconfirmed transactions come
    // after the mined ones, the page is sliced, then sorted by confirmations.
    // On a SQL database a backwards range above the newest block is empty.
    const serve = (
        confirmedHeights: number[],
        unconfirmed = 0,
        { sql = false } = {}
    ) => {
        const tip = 900_000;
        const top = 2 ** 31 - 1;
        const lnd = new LND();
        const urls: string[] = [];
        lnd.getRequest = jest.fn(async (route: string) => {
            urls.push(route);
            if (route === '/v1/getinfo') return { block_height: tip };
            const params = new URLSearchParams(route.split('?')[1]);
            const startHeight = Number(params.get('start_height') || 0);
            const endHeight = Number(params.get('end_height') || -1);
            const max = Number(params.get('max_transactions'));
            const begin = startHeight < 0 ? top : startHeight;
            const end = endHeight < 0 ? top : endHeight;
            const seekFails =
                sql && begin > end && !confirmedHeights.some((h) => h >= begin);
            const heights = confirmedHeights
                .filter(
                    (h) =>
                        !seekFails &&
                        h >= Math.min(begin, end) &&
                        h <= Math.max(begin, end)
                )
                .sort((a, b) => (begin < end ? a - b : b - a));
            const txs = [
                ...heights.map((h) => ({
                    tx_hash: `h${h}`,
                    block_height: h,
                    num_confirmations: tip - h + 1
                })),
                ...(startHeight < 0 || endHeight < 0
                    ? Array.from({ length: unconfirmed }, (_, i) => ({
                          tx_hash: `pending${i}`,
                          block_height: 0,
                          num_confirmations: 0
                      }))
                    : [])
            ];
            const page = max === 0 ? txs : txs.slice(0, max);
            return {
                transactions: page.sort(
                    (a, b) => a.num_confirmations - b.num_confirmations
                )
            };
        }) as any;
        return { lnd, urls };
    };

    it('returns the newest 500 transactions, not the oldest, when there are more', async () => {
        const heights = Array.from({ length: 600 }, (_, i) => 899_401 + i);
        const { lnd, urls } = serve(heights, 1);

        const { transactions } = await lnd.getTransactions();

        expect(transactions).toHaveLength(500);
        expect(transactions[0].tx_hash).toBe('pending0');
        expect(transactions[1].tx_hash).toBe('h900000');
        expect(transactions.map((tx: any) => tx.tx_hash)).not.toContain(
            'h899401'
        );
        expect(urls).toEqual([
            '/v1/transactions?end_height=1&start_height=-1&max_transactions=500',
            '/v1/transactions?end_height=-1&start_height=-1&max_transactions=0'
        ]);
    });

    it('makes one request when the wallet has fewer than 500 transactions', async () => {
        const { lnd, urls } = serve([800_000, 800_001], 1);

        const { transactions } = await lnd.getTransactions();

        expect(transactions.map((tx: any) => tx.tx_hash)).toEqual([
            'pending0',
            'h800001',
            'h800000'
        ]);
        expect(urls).toEqual([
            '/v1/transactions?end_height=1&start_height=-1&max_transactions=500'
        ]);
    });

    it('reads the recent blocks forwards, then older ones backwards, from lnd on a SQL database', async () => {
        const { lnd, urls } = serve([800_000, 899_999], 1, { sql: true });

        const { transactions } = await lnd.getTransactions();

        expect(transactions.map((tx: any) => tx.tx_hash)).toEqual([
            'pending0',
            'h899999',
            'h800000'
        ]);
        expect(urls).toEqual([
            '/v1/transactions?end_height=1&start_height=-1&max_transactions=500',
            '/v1/transactions?end_height=-1&max_transactions=1',
            '/v1/getinfo',
            '/v1/transactions?end_height=-1&start_height=895969&max_transactions=0',
            '/v1/transactions?end_height=1&start_height=895968&max_transactions=198'
        ]);
    });

    it('uses the block height NodeInfoStore already holds', async () => {
        nodeInfoStore.nodeInfo = { currentBlockHeight: 900_000 };
        const { lnd, urls } = serve([800_000, 899_999], 1, { sql: true });

        await lnd.getTransactions();

        expect(urls).not.toContain('/v1/getinfo');
        expect(urls).toContain(
            '/v1/transactions?end_height=-1&start_height=895969&max_transactions=0'
        );
    });

    it('makes two requests for a wallet with no mined transactions', async () => {
        const { lnd, urls } = serve([], 1);

        const { transactions } = await lnd.getTransactions();

        expect(transactions.map((tx: any) => tx.tx_hash)).toEqual(['pending0']);
        expect(urls).toEqual([
            '/v1/transactions?end_height=1&start_height=-1&max_transactions=500',
            '/v1/transactions?end_height=-1&max_transactions=1'
        ]);
    });

    it('passes an explicit start height through as a single request', async () => {
        const { lnd, urls } = serve([899_990, 899_998, 899_999]);

        const { transactions } = await lnd.getTransactions({
            start_height: 899_997
        });

        expect(transactions).toHaveLength(2);
        expect(urls).toEqual([
            '/v1/transactions?end_height=-1&start_height=899997&max_transactions=500'
        ]);
    });

    it('passes an explicit end height through', async () => {
        const { lnd, urls } = serve([899_990, 899_998, 899_999]);

        const { transactions } = await lnd.getTransactions({
            start_height: 899_997,
            end_height: 899_998
        });

        expect(transactions.map((tx: any) => tx.tx_hash)).toEqual(['h899998']);
        expect(urls).toEqual([
            '/v1/transactions?end_height=899998&start_height=899997&max_transactions=500'
        ]);
    });

    it('keeps max_transactions 0 on an explicit range', async () => {
        const heights = Array.from({ length: 600 }, (_, i) => 899_401 + i);
        const { lnd, urls } = serve(heights);

        const { transactions } = await lnd.getTransactions({
            start_height: 899_401,
            max_transactions: 0
        });

        expect(transactions).toHaveLength(600);
        expect(urls).toEqual([
            '/v1/transactions?end_height=-1&start_height=899401&max_transactions=0'
        ]);
    });

    it('treats max_transactions 0 as no cap', async () => {
        const heights = Array.from({ length: 600 }, (_, i) => 899_401 + i);
        const { lnd, urls } = serve(heights, 1);

        const { transactions } = await lnd.getTransactions({
            max_transactions: 0
        });

        expect(transactions).toHaveLength(601);
        expect(urls).toEqual([
            '/v1/transactions?end_height=1&start_height=-1&max_transactions=0'
        ]);
    });
});

describe('LND.sendCoins', () => {
    it('passes the send label to lnd', () => {
        const lnd = new LND();
        const postRequest = jest
            .spyOn(lnd, 'postRequest')
            .mockResolvedValue({ txid: 'abc' });

        lnd.sendCoins({
            addr: 'bc1qrecipient',
            amount: '100000',
            sat_per_vbyte: '2',
            label: 'ZEUS send 0011223344556677'
        });

        expect(postRequest).toHaveBeenCalledWith(
            '/v1/transactions',
            expect.objectContaining({
                addr: 'bc1qrecipient',
                amount: '100000',
                label: 'ZEUS send 0011223344556677'
            })
        );
    });
});

describe('LND.fundingStateStep', () => {
    const pending_chan_id = Base64Utils.hexToBase64('ab'.repeat(32));

    const postedFor = (data: any) => {
        const lnd = new LND();
        const postRequest = jest
            .spyOn(lnd, 'postRequest')
            .mockResolvedValue({});

        lnd.fundingStateStep(data);

        expect(postRequest).toHaveBeenCalledTimes(1);
        expect(postRequest.mock.calls[0][0]).toBe('/v1/funding/step');
        return postRequest.mock.calls[0][1];
    };

    // lnd's REST API reads bytes fields as base64, and TransactionsStore
    // passes the raw transaction as hex
    it('posts a hex final_raw_tx as base64', () => {
        expect(
            postedFor({
                psbt_finalize: {
                    final_raw_tx: '02000000000101ff',
                    pending_chan_id
                }
            })
        ).toEqual({
            psbt_finalize: {
                final_raw_tx: 'AgAAAAABAf8=',
                pending_chan_id
            }
        });
    });

    it.each([
        [
            'a base64 signed_psbt',
            { psbt_finalize: { signed_psbt: 'cHNidP8BAHE=', pending_chan_id } }
        ],
        [
            'a psbt_verify step',
            {
                psbt_verify: {
                    funded_psbt: 'cHNidP8BAHE=',
                    pending_chan_id,
                    skip_finalize: true
                }
            }
        ],
        ['a shim_cancel step', { shim_cancel: { pending_chan_id } }]
    ])('posts %s unchanged', (_, data) => {
        const expected = JSON.parse(JSON.stringify(data));
        expect(postedFor(data)).toEqual(expected);
    });
});

describe('LND.publishTransaction', () => {
    const postedFor = async (data: any) => {
        const lnd = new LND();
        // TransactionsStore shows lnd's publish_error to the user
        const response = { publish_error: 'insufficient fee' };
        const postRequest = jest
            .spyOn(lnd, 'postRequest')
            .mockResolvedValue(response);

        await expect(lnd.publishTransaction(data)).resolves.toBe(response);

        expect(postRequest).toHaveBeenCalledTimes(1);
        expect(postRequest.mock.calls[0][0]).toBe('/v2/wallet/tx');
        return postRequest.mock.calls[0][1];
    };

    // lnd reads the tx_hex bytes field as base64
    it('sends a hex tx_hex as base64', async () => {
        expect(await postedFor({ tx_hex: '02000000000101ff' })).toEqual({
            tx_hex: 'AgAAAAABAf8='
        });
    });

    it('sends the other fields unchanged', async () => {
        expect(
            await postedFor({ tx_hex: '02000000000101ff', label: 'ZEUS send' })
        ).toEqual({ tx_hex: 'AgAAAAABAf8=', label: 'ZEUS send' });
    });
});

describe('LND.abandonChannel', () => {
    // as ChannelsStore abandons a PSBT channel lnd verified but never
    // funded: lnd refuses pending_funding_shim_only for it
    it('abandons a verified PSBT channel with i_know_what_i_am_doing only', () => {
        const lnd = new LND();
        const deleteRequest = jest
            .spyOn(lnd, 'deleteRequest')
            .mockResolvedValue({});

        lnd.abandonChannel(['ab'.repeat(32), '2', false, true]);

        expect(deleteRequest).toHaveBeenCalledWith(
            `/v1/channels/abandon/${'ab'.repeat(
                32
            )}/2?i_know_what_i_am_doing=true`
        );
    });

    // as Developer Tools passes the flags the user ticked
    it('sends pending_funding_shim_only when asked for it', () => {
        const lnd = new LND();
        const deleteRequest = jest
            .spyOn(lnd, 'deleteRequest')
            .mockResolvedValue({});

        lnd.abandonChannel(['ab'.repeat(32), '2', true, undefined]);

        expect(deleteRequest).toHaveBeenCalledWith(
            `/v1/channels/abandon/${'ab'.repeat(
                32
            )}/2?pending_funding_shim_only=true`
        );
    });
});

describe('LND.releaseOutput', () => {
    it('releases a leased output through the wallet kit', () => {
        const lnd = new LND();
        const postRequest = jest
            .spyOn(lnd, 'postRequest')
            .mockResolvedValue({});
        const request = {
            id: 'bG9jay1pZA==',
            outpoint: { txid_str: 'aa', output_index: 1 }
        };

        lnd.releaseOutput(request);

        expect(postRequest).toHaveBeenCalledWith(
            '/v2/wallet/utxos/release',
            request
        );
    });
});

describe('LND.openChannelSync', () => {
    it('passes the channel memo to lnd', () => {
        const lnd = new LND();
        const postRequest = jest
            .spyOn(lnd, 'postRequest')
            .mockResolvedValue({});

        lnd.openChannelSync({
            node_pubkey_string: '02peer',
            local_funding_amount: '100000',
            memo: 'ZEUS open 0011223344556677'
        } as any);

        expect(postRequest).toHaveBeenCalledWith(
            '/v1/channels',
            expect.objectContaining({
                node_pubkey_string: '02peer',
                memo: 'ZEUS open 0011223344556677'
            })
        );
    });
});

// LNURL-auth hashing key: sha256 of the node's signature string, one byte
// per code point (Base64Utils.stringToUint8Array). Expected value computed
// with Node's crypto; a changed value would change every LNURL-auth identity.
describe('LND.lnurlAuth', () => {
    it('returns sha256 of the node signature as the hashing key', async () => {
        const backend: any = new LND();
        backend.signMessage = jest.fn().mockResolvedValue({
            signature:
                'd7xkpk3e8zfm6rjd9x6zgttdqohkxyqgcxkxrg4uhhrbg5fh1sx7kwsfdr6pmsxjhb9pwftgj8uznsyqdbj4ri8p3bp9m6ux8kqxoaz'
        });

        const { signature } = await backend.lnurlAuth(
            LNURLAUTH_CANONICAL_PHRASE
        );

        expect(backend.signMessage).toHaveBeenCalledWith(
            LNURLAUTH_CANONICAL_PHRASE
        );
        expect(Buffer.from(signature).toString('hex')).toBe(
            '974844ab2f50a8fc85ca54a9fc686854e902ad46f1b72219d05e0f371f29bb8c'
        );
    });
});

describe('LND activity date filtering', () => {
    let lnd: LND;
    let getRequest: jest.SpyInstance;

    beforeEach(() => {
        nodeInfoStore.nodeInfo = { version: '' };
        lnd = new LND();
        getRequest = jest
            .spyOn(lnd, 'getRequest')
            .mockResolvedValue({ invoices: [], payments: [] });
    });

    afterEach(() => jest.restoreAllMocks());

    it('passes invoice date bounds and keeps the default limit', async () => {
        await lnd.getInvoices({
            creationDateStart: 1_700_000_000,
            creationDateEnd: 1_700_086_399
        });

        expect(getRequest).toHaveBeenCalledWith(
            '/v1/invoices?reversed=true&num_max_invoices=500' +
                '&creation_date_start=1700000000' +
                '&creation_date_end=1700086399'
        );
    });

    it('preserves an explicit zero invoice limit in the request', async () => {
        await lnd.getInvoices({ limit: 0 });

        expect(getRequest).toHaveBeenCalledWith(
            '/v1/invoices?reversed=true&num_max_invoices=0'
        );
    });

    it('preserves an explicit zero payment limit in the request', async () => {
        await lnd.getPayments({ maxPayments: 0 });

        expect(getRequest).toHaveBeenCalledWith(
            '/v1/payments?include_incomplete=true&max_payments=0&reversed=true'
        );
    });

    it('passes payment date bounds', async () => {
        await lnd.getPayments({
            creationDateStart: 1_700_000_000,
            creationDateEnd: 1_700_086_399
        });

        expect(getRequest).toHaveBeenCalledWith(
            '/v1/payments?include_incomplete=true&max_payments=500' +
                '&reversed=true&creation_date_start=1700000000' +
                '&creation_date_end=1700086399'
        );
    });

    // pre-0.16 nodes ignore these fields rather than erroring on them: the
    // REST gateway drops unknown query parameters and lnd drops unknown
    // protobuf fields, so the bounds are always sent
    it('still sends the bounds to a pre-0.16 node', async () => {
        nodeInfoStore.nodeInfo = { version: '0.15.5-beta' };

        await lnd.getInvoices({ creationDateStart: 1_700_000_000 });
        await lnd.getPayments({ creationDateEnd: 1_700_086_399 });

        expect(getRequest).toHaveBeenNthCalledWith(
            1,
            '/v1/invoices?reversed=true&num_max_invoices=500' +
                '&creation_date_start=1700000000'
        );
        expect(getRequest).toHaveBeenNthCalledWith(
            2,
            '/v1/payments?include_incomplete=true&max_payments=500' +
                '&reversed=true&creation_date_end=1700086399'
        );
    });

    // NodeInfoStore.handleGetNodeInfoError resets nodeInfo to {}, so an
    // unreachable node leaves the version empty. The bounds must survive
    // that: lookupPayment's scan depends on them.
    it('still sends the bounds when the node version is unavailable', async () => {
        nodeInfoStore.nodeInfo = {};

        await lnd.getInvoices({ creationDateEnd: 1_700_086_399 });
        await lnd.getPayments({ creationDateStart: 1_700_000_000 });

        expect(getRequest).toHaveBeenNthCalledWith(
            1,
            '/v1/invoices?reversed=true&num_max_invoices=500' +
                '&creation_date_end=1700086399'
        );
        expect(getRequest).toHaveBeenNthCalledWith(
            2,
            '/v1/payments?include_incomplete=true&max_payments=500' +
                '&reversed=true&creation_date_start=1700000000'
        );
    });

    it('keeps the lookupPayment scan bounded without a node version', async () => {
        nodeInfoStore.nodeInfo = {};

        await lnd.lookupPayment({
            payment_hash: 'ab'.repeat(32),
            creation_date_start: 1_700_000_000
        });

        // the TrackPaymentV2 request comes first; the scan follows it
        expect(getRequest).toHaveBeenCalledWith(
            '/v1/payments?include_incomplete=true&max_payments=50' +
                '&reversed=false&creation_date_start=1700000000'
        );
    });
});

describe('LND.getRoutes', () => {
    const requestedFor = (urlParams: Array<string | number>) => {
        const lnd = new LND();
        const getRequest = jest.spyOn(lnd, 'getRequest').mockResolvedValue({});

        lnd.getRoutes(urlParams);

        expect(getRequest).toHaveBeenCalledTimes(1);
        return getRequest.mock.calls[0][0];
    };

    it('sends a fee limit as fee_limit.fixed', () => {
        expect(requestedFor(['02ab', 5000, 5000])).toBe(
            '/v1/graph/routes/02ab/5000?fee_limit.fixed=5000'
        );
    });

    it('sends no fee limit when none is given', () => {
        expect(requestedFor(['02ab', 5000])).toBe('/v1/graph/routes/02ab/5000');
    });
});
