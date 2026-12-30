import { Buffer } from 'buffer';
import {
    createTcpSocketAdapter,
    generateLNSocketPrivateKey,
    isLNSocketConnectUrl,
    isValidCLNPubkey,
    isValidLNSocketPrivateKey,
    parseLNSocketConnectUrl,
    parseLNSocketTarget
} from './LNSocketUtils';

const PUBKEY =
    '02a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

describe('parseLNSocketTarget', () => {
    it('defaults the port to 9735', () => {
        expect(parseLNSocketTarget('node.example.com')).toEqual({
            host: 'node.example.com',
            port: 9735,
            pubkey: undefined,
            useWebSocket: false,
            wsProtocol: 'wss:'
        });
    });

    it('uses the separate port field when the host has none', () => {
        expect(parseLNSocketTarget('node.example.com', '9736').port).toBe(9736);
    });

    it('lets a port in the host win over the port field', () => {
        const t = parseLNSocketTarget('node.example.com:19735', '9736');
        expect(t.host).toBe('node.example.com');
        expect(t.port).toBe(19735);
    });

    it('reads pubkey@host:port', () => {
        const t = parseLNSocketTarget(PUBKEY + '@10.0.0.5:9735');
        expect(t.pubkey).toBe(PUBKEY);
        expect(t.host).toBe('10.0.0.5');
        expect(t.port).toBe(9735);
    });

    it('handles bracketed and bare IPv6', () => {
        expect(parseLNSocketTarget('[2001:db8::1]:9737')).toMatchObject({
            host: '2001:db8::1',
            port: 9737
        });
        expect(parseLNSocketTarget('2001:db8::1', '9738')).toMatchObject({
            host: '2001:db8::1',
            port: 9738
        });
    });

    it('detects websocket transports', () => {
        expect(
            parseLNSocketTarget('wss://proxy.example.com:443')
        ).toMatchObject({
            host: 'proxy.example.com',
            port: 443,
            useWebSocket: true,
            wsProtocol: 'wss:'
        });
        expect(parseLNSocketTarget('ws://proxy.example.com')).toMatchObject({
            useWebSocket: true,
            wsProtocol: 'ws:'
        });
        expect(
            parseLNSocketTarget('tcp://node.example.com:9735')
        ).toMatchObject({ host: 'node.example.com', useWebSocket: false });
    });

    it('ignores an invalid port', () => {
        expect(parseLNSocketTarget('node.example.com:99999').port).toBe(9735);
        expect(parseLNSocketTarget('node.example.com', 'abc').port).toBe(9735);
    });

    it('returns an empty host for empty input', () => {
        expect(parseLNSocketTarget('').host).toBe('');
        expect(parseLNSocketTarget(undefined).host).toBe('');
    });
});

describe('parseLNSocketConnectUrl', () => {
    it('parses clncommando://pubkey@host:port?rune=', () => {
        expect(
            parseLNSocketConnectUrl(
                'clncommando://' +
                    PUBKEY +
                    '@node.example.com:9735?rune=Lt1c_abc'
            )
        ).toEqual({
            pubkey: PUBKEY,
            host: 'node.example.com',
            port: '9735',
            rune: 'Lt1c_abc',
            implementation: 'lnsocket'
        });
    });

    it('accepts aliases and query pubkey', () => {
        const r = parseLNSocketConnectUrl(
            'lnsocket://node.example.com?pubkey=' + PUBKEY + '&rune=abc'
        );
        expect(r.pubkey).toBe(PUBKEY);
        expect(r.rune).toBe('abc');
        expect(r.port).toBe('9735');
        expect(isLNSocketConnectUrl('commando://x')).toBe(true);
        expect(isLNSocketConnectUrl('clnrest://x')).toBe(false);
    });
});

describe('keys', () => {
    it('validates compressed node public keys', () => {
        expect(isValidCLNPubkey(PUBKEY)).toBe(true);
        expect(isValidCLNPubkey('04' + PUBKEY.slice(2))).toBe(false);
        expect(isValidCLNPubkey(PUBKEY.slice(1))).toBe(false);
        expect(isValidCLNPubkey(undefined)).toBe(false);
    });

    it('generates valid secp256k1 private keys', () => {
        const k = generateLNSocketPrivateKey();
        expect(k).toMatch(/^[0-9a-f]{64}$/);
        expect(isValidLNSocketPrivateKey(k)).toBe(true);
        expect(isValidLNSocketPrivateKey('0'.repeat(64))).toBe(false);
        expect(isValidLNSocketPrivateKey('f'.repeat(64))).toBe(false);
    });
});

class FakeSocket {
    handlers: Record<string, Function[]> = {};
    written: any[] = [];
    ended = false;
    destroyed = false;
    on(event: string, fn: Function) {
        (this.handlers[event] = this.handlers[event] || []).push(fn);
        return this;
    }
    fire(event: string, ...args: any[]) {
        (this.handlers[event] || []).forEach((fn) => fn(...args));
    }
    write(data: any) {
        this.written.push(data);
        return true;
    }
    end() {
        this.ended = true;
    }
    destroy() {
        this.destroyed = true;
    }
}

describe('createTcpSocketAdapter', () => {
    const setup = () => {
        const sockets: FakeSocket[] = [];
        const calls: any[] = [];
        const mod = {
            createConnection: (opts: any) => {
                calls.push(opts);
                const s = new FakeSocket();
                sockets.push(s);
                return s;
            }
        };
        const adapter = createTcpSocketAdapter(mod, {
            host: '2001:db8::1',
            port: 9735
        });
        return { adapter, sockets, calls };
    };

    it('dials the configured target, ignoring lnmessage host parsing', () => {
        const { adapter, calls } = setup();
        adapter.connect(NaN, '[');
        expect(calls).toEqual([{ host: '2001:db8::1', port: 9735 }]);
    });

    it('maps socket events and delivers data as Buffer', () => {
        const { adapter, sockets } = setup();
        const events: string[] = [];
        let received: any;
        adapter.on('connect', () => events.push('connect'));
        adapter.on('data', (d: any) => {
            events.push('data');
            received = d;
        });
        adapter.on('close', () => events.push('close'));
        adapter.connect(9735, 'x');
        sockets[0].fire('connect');
        sockets[0].fire('data', new Uint8Array([1, 2, 3]));
        sockets[0].fire('close', false);
        expect(events).toEqual(['connect', 'data', 'close']);
        expect(Buffer.isBuffer(received)).toBe(true);
        expect([...received]).toEqual([1, 2, 3]);
    });

    it('writes through and closes the underlying socket', () => {
        const { adapter, sockets } = setup();
        adapter.connect(9735, 'x');
        adapter.write(Buffer.from('aa', 'hex'));
        expect(sockets[0].written).toHaveLength(1);
        adapter.end();
        expect(sockets[0].ended).toBe(true);
    });

    it('drops events from a replaced socket on reconnect', () => {
        const { adapter, sockets } = setup();
        let closes = 0;
        adapter.on('close', () => closes++);
        adapter.connect(9735, 'x');
        adapter.connect(9735, 'x');
        expect(sockets[0].destroyed).toBe(true);
        sockets[0].fire('close');
        expect(closes).toBe(0);
        sockets[1].fire('close');
        expect(closes).toBe(1);
    });
});
