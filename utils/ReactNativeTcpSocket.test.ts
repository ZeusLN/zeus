import { Buffer } from 'buffer';
import {
    createReactNativeTcpSocket,
    parseLNSocketHost,
    ReactNativeTcpSocketLike,
    ReactNativeTcpSocketModule
} from './ReactNativeTcpSocket';

const VALID_PUBKEY =
    '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';

class FakeNativeSocket implements ReactNativeTcpSocketLike {
    handlers = new Map<string, Set<(...args: any[]) => void>>();
    writes: any[] = [];
    ended = false;
    destroyed = false;

    on(event: string, listener: (...args: any[]) => void) {
        let set = this.handlers.get(event);
        if (!set) {
            set = new Set();
            this.handlers.set(event, set);
        }
        set.add(listener);
        return this;
    }

    emit(event: string, ...args: any[]) {
        const set = this.handlers.get(event);
        if (!set) return;
        Array.from(set).forEach((fn) => fn(...args));
    }

    write(data: any) {
        this.writes.push(data);
        return true;
    }

    end() {
        this.ended = true;
    }

    destroy() {
        this.destroyed = true;
    }

    removeAllListeners(event?: string) {
        if (event) {
            this.handlers.delete(event);
        } else {
            this.handlers.clear();
        }
    }
}

describe('parseLNSocketHost', () => {
    it('parses bare host with default port 9735', () => {
        expect(parseLNSocketHost('192.168.1.10')).toEqual({
            host: '192.168.1.10',
            port: 9735,
            pubkey: undefined,
            useWebSocket: false,
            wsProtocol: undefined
        });
    });

    it('uses explicit port when host has none, and prefers host port when present', () => {
        expect(parseLNSocketHost('node.example.com', '9736')).toMatchObject({
            host: 'node.example.com',
            port: 9736,
            useWebSocket: false
        });
        expect(
            parseLNSocketHost('node.example.com:9740', '9736')
        ).toMatchObject({
            host: 'node.example.com',
            port: 9740,
            useWebSocket: false
        });
    });

    it('extracts pubkey from pubkey@host:port', () => {
        expect(
            parseLNSocketHost(`${VALID_PUBKEY}@10.0.0.5:9735`)
        ).toMatchObject({
            host: '10.0.0.5',
            port: 9735,
            pubkey: VALID_PUBKEY,
            useWebSocket: false
        });
    });

    it('recognizes ws:// and wss:// WebSocket URLs', () => {
        expect(parseLNSocketHost('ws://127.0.0.1:7272/ws')).toEqual({
            host: '127.0.0.1',
            port: 7272,
            pubkey: undefined,
            useWebSocket: true,
            wsProtocol: 'ws:'
        });
        expect(parseLNSocketHost('wss://cln.example.com:7272')).toEqual({
            host: 'cln.example.com',
            port: 7272,
            pubkey: undefined,
            useWebSocket: true,
            wsProtocol: 'wss:'
        });
    });

    it('parses bracketed IPv6 addresses with and without port', () => {
        expect(parseLNSocketHost('[2001:db8::1]:9738')).toMatchObject({
            host: '2001:db8::1',
            port: 9738
        });
        expect(parseLNSocketHost('[::1]')).toMatchObject({
            host: '::1',
            port: 9735
        });
    });

    it('handles empty input and invalid ports safely', () => {
        expect(parseLNSocketHost('')).toEqual({
            host: '',
            port: 9735,
            useWebSocket: false
        });
        expect(parseLNSocketHost('127.0.0.1:99999')).toMatchObject({
            host: '127.0.0.1',
            port: 9735
        });
    });
});

describe('createReactNativeTcpSocket', () => {
    it('forwards connect, data, error, and close events and writes Buffers', () => {
        const sockets: FakeNativeSocket[] = [];
        const createConnection = jest.fn((_opts) => {
            const s = new FakeNativeSocket();
            sockets.push(s);
            return s;
        });
        const mod: ReactNativeTcpSocketModule = { createConnection };

        const adapter = createReactNativeTcpSocket(mod);
        const onConnect = jest.fn();
        const onData = jest.fn();
        const onError = jest.fn();
        const onClose = jest.fn();

        adapter
            .on('connect', onConnect)
            .on('data', onData)
            .on('error', onError)
            .on('close', onClose);

        adapter.connect(9735, '10.0.0.1');
        expect(createConnection).toHaveBeenCalledWith(
            { port: 9735, host: '10.0.0.1' },
            expect.any(Function)
        );

        sockets[0].emit('connect');
        expect(onConnect).toHaveBeenCalledTimes(1);

        sockets[0].emit('data', new Uint8Array([1, 2, 3]));
        expect(onData).toHaveBeenCalledWith(Buffer.from([1, 2, 3]));

        adapter.write(new Uint8Array([4, 5]));
        expect(Buffer.isBuffer(sockets[0].writes[0])).toBe(true);
        expect(sockets[0].writes[0]).toEqual(Buffer.from([4, 5]));

        const err = new Error('reset');
        sockets[0].emit('error', err);
        expect(onError).toHaveBeenCalledWith(err);

        sockets[0].emit('close', true);
        expect(onClose).toHaveBeenCalledWith(true);
    });

    it('cleans up previous socket on reconnect and ignores stale events', () => {
        const sockets: FakeNativeSocket[] = [];
        const mod: ReactNativeTcpSocketModule = {
            createConnection: jest.fn(() => {
                const s = new FakeNativeSocket();
                sockets.push(s);
                return s;
            })
        };

        const adapter = createReactNativeTcpSocket(mod);
        const onData = jest.fn();
        const onClose = jest.fn();
        adapter.on('data', onData).on('close', onClose);

        adapter.connect(9735, '10.0.0.1');
        const first = sockets[0];

        adapter.connect(9735, '10.0.0.1');
        const second = sockets[1];

        expect(first.destroyed).toBe(true);

        // Stale events on first socket must not reach listeners
        first.emit('data', Buffer.from([9]));
        first.emit('close', false);
        expect(onData).not.toHaveBeenCalled();
        expect(onClose).not.toHaveBeenCalled();

        // Active socket still delivers events
        second.emit('data', Buffer.from([7]));
        expect(onData).toHaveBeenCalledWith(Buffer.from([7]));

        adapter.end();
        expect(second.ended).toBe(true);
    });

    it('uses fallback target when SocketWrapper mangles IPv6 host or port', () => {
        const createConnection = jest.fn(() => new FakeNativeSocket());
        const adapter = createReactNativeTcpSocket(
            { createConnection },
            { host: '2001:db8::1', port: 9738 }
        );

        adapter.connect(Number.NaN, '[');
        expect(createConnection).toHaveBeenCalledWith(
            { port: 9738, host: '2001:db8::1' },
            expect.any(Function)
        );
    });

    it('throws when write is called before connect', () => {
        const adapter = createReactNativeTcpSocket({
            createConnection: jest.fn(() => new FakeNativeSocket())
        });
        expect(() => adapter.write(Buffer.from([1]))).toThrow(
            'TCP socket is not connected'
        );
    });
});
