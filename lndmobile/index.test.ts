// Import-time scaffolding: LndMobileUtils pulls in device info, stores,
// and the native module at import time, so it is replaced wholesale with
// a controllable in-process event emitter plus a checkLndStreamErrorResponse
// stand-in that mirrors the real contract (EOF sentinel, transient null,
// Error otherwise). The native transport in ./utils is stubbed; the
// protobuf codecs stay real so events round-trip through actual encoding.
jest.mock('../utils/LndMobileUtils', () => {
    const { EventEmitter } = require('events');
    const emitter = new EventEmitter();
    return {
        __emitter: emitter,
        LndMobileEventEmitter: {
            addListener: (name: string, cb: (e: any) => void) => {
                emitter.on(name, cb);
                return {
                    remove: () => emitter.removeListener(name, cb)
                };
            }
        },
        checkLndStreamErrorResponse: (_name: string, e: any) => {
            if (!e || typeof e !== 'object') return new Error('invalid');
            if (e.error_code) {
                const desc = e.error_desc || '';
                if (desc === 'EOF') return 'EOF';
                if (desc === 'transient') return null;
                return new Error(desc);
            }
            return null;
        }
    };
});
jest.mock('./utils', () => ({
    sendCommand: jest.fn(),
    sendStreamCommand: jest.fn(async () => 'stream started'),
    sendBidiStreamCommand: jest.fn(),
    writeToStream: jest.fn(),
    decodeStreamResult: jest.requireActual('./utils').decodeStreamResult
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
// stopLnd calls the native module, which index.ts reads at import time
jest.mock('react-native', () => {
    const reactNative = jest.requireActual('react-native');
    reactNative.NativeModules.LndMobile = {
        stopLnd: jest.fn(async () => ({ data: '' }))
    };
    return reactNative;
});
jest.mock('../stores/Stores', () => ({
    settingsStore: { settings: {} },
    nodeInfoStore: { nodeInfo: {} }
}));

import {
    addInvoice,
    clearTrackPaymentStreams,
    createOffer,
    decodeOffer,
    disableOffer,
    enableOffer,
    listInvoices,
    listOffers,
    listPayments,
    queryRoutes,
    sendKeysendPaymentV2,
    sendPaymentV2Sync,
    stopLnd,
    trackPaymentV2
} from './index';
import { sendCommand, sendStreamCommand } from './utils';
import { invoicesrpc, lnrpc, routerrpc } from '../proto/lightning';
import Base64Utils from '../utils/Base64Utils';

const { __emitter: emitter } = jest.requireMock('../utils/LndMobileUtils');

const HASH_HEX =
    '9f1459d8a2ac9353e6e229e4d85b11d1830b6a25f7f3f1786a107ecfd86f5d34';
const OTHER_HASH_HEX = 'ab'.repeat(32);

const paymentEvent = (
    payment_hash: string,
    status: lnrpc.Payment.PaymentStatus
) => ({
    data: Base64Utils.bytesToBase64(
        lnrpc.Payment.encode(
            lnrpc.Payment.create({ payment_hash, status })
        ).finish()
    )
});

const emit = (event: any) => emitter.emit('RouterTrackPaymentV2', event);
// the request id the latest track stream was started with
const trackRequestId = () =>
    (sendStreamCommand as jest.Mock).mock.calls.at(-1)[0].requestId;

describe('trackPaymentV2', () => {
    beforeEach(() => {
        (sendStreamCommand as jest.Mock).mockClear();
    });

    afterEach(() => {
        clearTrackPaymentStreams();
        jest.useRealTimers();
    });

    it('sends a TrackPaymentRequest for the hash', async () => {
        const promise = trackPaymentV2(HASH_HEX);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await promise;

        const call = (sendStreamCommand as jest.Mock).mock.calls.at(-1)[0];
        expect(call.method).toBe('RouterTrackPaymentV2');
        expect(call.request).toBe(routerrpc.TrackPaymentRequest);
        expect(Base64Utils.bytesToHex(call.options.payment_hash)).toBe(
            HASH_HEX
        );
        expect(call.options.no_inflight_updates).toBe(false);
        expect(call.requestId).toEqual(expect.any(String));
    });

    it('resolves with the first update carrying its hash, whatever the status', async () => {
        const promise = trackPaymentV2(HASH_HEX);
        // another lookup's update on the shared channel must not answer
        emit(
            paymentEvent(OTHER_HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED)
        );
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT));

        const payment = await promise;
        expect(payment.payment_hash).toBe(HASH_HEX);
        expect(payment.status).toBe(lnrpc.Payment.PaymentStatus.IN_FLIGHT);
    });

    it('matches the hash case-insensitively', async () => {
        const promise = trackPaymentV2(HASH_HEX.toUpperCase());
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await expect(promise).resolves.toMatchObject({
            payment_hash: HASH_HEX
        });
    });

    it('rejects with the stream error (NOT_FOUND surfaces to the caller)', async () => {
        const promise = trackPaymentV2(HASH_HEX);
        emit({
            error_code: 5,
            error_desc: "payment isn't initiated",
            request_id: trackRequestId()
        });
        await expect(promise).rejects.toThrow("payment isn't initiated");
    });

    it('rejects only the lookup whose stream the error came from', async () => {
        const held = trackPaymentV2(HASH_HEX);
        const heldId = trackRequestId();
        const unknown = trackPaymentV2(OTHER_HASH_HEX);
        const unknownId = trackRequestId();
        expect(unknownId).not.toEqual(heldId);

        emit({
            error_code: 5,
            error_desc: "payment isn't initiated",
            request_id: unknownId
        });
        await expect(unknown).rejects.toThrow("payment isn't initiated");

        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT));
        await expect(held).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.IN_FLIGHT
        });
    });

    it('ignores an error without a request id', async () => {
        const promise = trackPaymentV2(HASH_HEX);
        emit({ error_code: 5, error_desc: "payment isn't initiated" });
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await expect(promise).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.SUCCEEDED
        });
    });

    it('ignores untagged EOF, transient errors, and payload-less events', async () => {
        const promise = trackPaymentV2(HASH_HEX);
        emit({ error_code: 1, error_desc: 'EOF' });
        emit({ error_code: 1, error_desc: 'transient' });
        emit({});
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.FAILED));
        await expect(promise).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.FAILED
        });
    });

    it('ends a stream on its EOF, so the next lookup reopens', async () => {
        const first = trackPaymentV2(HASH_HEX);
        const firstId = trackRequestId();
        emit({
            ...paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT),
            request_id: firstId
        });
        await first;

        // closed without a terminal update: its in-flight state is stale
        emit({ error_code: 'Error', error_desc: 'EOF', request_id: firstId });
        const next = trackPaymentV2(HASH_HEX);
        expect(sendStreamCommand).toHaveBeenCalledTimes(2);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await expect(next).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.SUCCEEDED
        });
    });

    it('rejects a waiting lookup when its stream sends EOF', async () => {
        const promise = trackPaymentV2(HASH_HEX);
        emit({
            error_code: 'Error',
            error_desc: 'EOF',
            request_id: trackRequestId()
        });
        await expect(promise).rejects.toThrow('EOF');
    });

    it('ignores the EOF that follows a terminal update', async () => {
        const first = trackPaymentV2(HASH_HEX);
        const firstId = trackRequestId();
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await first;

        const next = trackPaymentV2(HASH_HEX);
        emit({ error_code: 'Error', error_desc: 'EOF', request_id: firstId });
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await expect(next).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.SUCCEEDED
        });
    });

    it('rejects with a timeout when the stream never answers', async () => {
        jest.useFakeTimers();
        const promise = trackPaymentV2(HASH_HEX);
        jest.advanceTimersByTime(10001);
        await expect(promise).rejects.toThrow('Request timeout');
    });

    it('rejects after the caller-supplied timeout', async () => {
        jest.useFakeTimers();
        const promise = trackPaymentV2(HASH_HEX, 2000);
        jest.advanceTimersByTime(2000);
        await expect(promise).rejects.toThrow('Request timeout');
    });

    it('shares one stream between lookups of a held payment', async () => {
        const first = trackPaymentV2(HASH_HEX);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT));
        await first;

        // the stream can't be cancelled and stays open while the payment
        // is held, so a later poll reads it instead of opening another
        await expect(trackPaymentV2(HASH_HEX)).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.IN_FLIGHT
        });
        expect(sendStreamCommand).toHaveBeenCalledTimes(1);
        expect(emitter.listenerCount('RouterTrackPaymentV2')).toBe(1);

        // a terminal update ends the stream; the next lookup opens a new
        // one, which lnd answers and closes at once
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        expect(emitter.listenerCount('RouterTrackPaymentV2')).toBe(0);
        const next = trackPaymentV2(HASH_HEX);
        expect(sendStreamCommand).toHaveBeenCalledTimes(2);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await expect(next).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.SUCCEEDED
        });
    });

    it('removes its listener once no stream is open', async () => {
        const promise = trackPaymentV2(HASH_HEX);
        await Promise.resolve();
        expect(emitter.listenerCount('RouterTrackPaymentV2')).toBe(1);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await promise;
        expect(emitter.listenerCount('RouterTrackPaymentV2')).toBe(0);
    });

    it('forgets its streams when lnd stops, so the next lookup reopens', async () => {
        const first = trackPaymentV2(HASH_HEX);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT));
        await first;

        // the stream ended with lnd, so its in-flight update is stale
        await stopLnd();
        expect(emitter.listenerCount('RouterTrackPaymentV2')).toBe(0);

        const next = trackPaymentV2(HASH_HEX);
        expect(sendStreamCommand).toHaveBeenCalledTimes(2);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await expect(next).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.SUCCEEDED
        });
    });

    it('ends a stream taken back by an update on its own EOF', async () => {
        jest.useFakeTimers();
        // another held payment keeps the shared listener attached, so
        // events still arrive once this hash's streams are all forgotten
        const other = trackPaymentV2(OTHER_HASH_HEX);
        emit(
            paymentEvent(OTHER_HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT)
        );
        await other;

        const first = trackPaymentV2(HASH_HEX);
        const firstId = trackRequestId();
        emit({
            ...paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT),
            request_id: firstId
        });
        await first;

        // past the max age a lookup replaces the stream, and the
        // replacement fails, so the registry forgets the hash
        jest.advanceTimersByTime(60000);
        const replacement = trackPaymentV2(HASH_HEX);
        expect(sendStreamCommand).toHaveBeenCalledTimes(3);
        emit({
            error_code: 2,
            error_desc: 'stream reset',
            request_id: trackRequestId()
        });
        await expect(replacement).rejects.toThrow('stream reset');

        // the first stream is still open: its update takes it back
        emit({
            ...paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.IN_FLIGHT),
            request_id: firstId
        });
        await expect(trackPaymentV2(HASH_HEX)).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.IN_FLIGHT
        });
        expect(sendStreamCommand).toHaveBeenCalledTimes(3);

        // its EOF names it, so it ends and the next lookup reopens
        emit({ error_code: 'Error', error_desc: 'EOF', request_id: firstId });
        const next = trackPaymentV2(HASH_HEX);
        expect(sendStreamCommand).toHaveBeenCalledTimes(4);
        emit(paymentEvent(HASH_HEX, lnrpc.Payment.PaymentStatus.SUCCEEDED));
        await expect(next).resolves.toMatchObject({
            status: lnrpc.Payment.PaymentStatus.SUCCEEDED
        });
    });

    it('rejects when the stream command fails', async () => {
        (sendStreamCommand as jest.Mock).mockRejectedValueOnce(
            new Error('lnd is not running')
        );
        await expect(trackPaymentV2(HASH_HEX)).rejects.toThrow(
            'lnd is not running'
        );
        expect(emitter.listenerCount('RouterTrackPaymentV2')).toBe(0);
    });
});

describe('sendPaymentV2Sync', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        // the node never answers on the stream
        (sendStreamCommand as jest.Mock).mockResolvedValue('');
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('returns an outcome-unknown result when the forced timeout fires', async () => {
        jest.setSystemTime(1_700_000_000_000);
        const result = sendPaymentV2Sync({
            payment_request: 'lnbc1fake',
            timeout_seconds: 60
        });

        await jest.advanceTimersByTimeAsync(61_000);

        // without payment_timed_out the store reports a failure and
        // releases the send guard while the payment may still settle
        await expect(result).resolves.toEqual({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true,
            dispatch_deadline_ms: 1_700_000_000_000
        });
    });

    it('does not time out before timeout_seconds + 1', async () => {
        let settled = false;
        sendPaymentV2Sync({
            payment_request: 'lnbc1fake',
            timeout_seconds: 60
        }).then(() => (settled = true));

        await jest.advanceTimersByTimeAsync(60_999);
        expect(settled).toBe(false);
    });

    it('starts the stream with a request id', async () => {
        (sendStreamCommand as jest.Mock).mockClear();
        sendPaymentV2Sync({ payment_request: 'lnbc1', timeout_seconds: 60 });

        expect(sendStreamCommand).toHaveBeenCalledWith(
            expect.objectContaining({
                method: 'RouterSendPaymentV2',
                requestId: expect.any(String)
            }),
            false
        );
    });
});

describe('sendKeysendPaymentV2', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        // the node never answers on the stream
        (sendStreamCommand as jest.Mock).mockResolvedValue('');
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    const keysend = () =>
        sendKeysendPaymentV2({
            dest: '02'.repeat(33),
            amt: 1000,
            payment_hash: Buffer.from('ab'.repeat(32), 'hex').toString('base64')
        });

    it('returns an outcome-unknown result when the forced timeout fires', async () => {
        jest.setSystemTime(1_700_000_000_000);
        const result = keysend();

        await jest.advanceTimersByTimeAsync(61_000);

        // a keysend retry uses a fresh preimage, so a failure here could
        // double-pay if the original HTLC later settles
        await expect(result).resolves.toEqual({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true,
            dispatch_deadline_ms: 1_700_000_000_000
        });
    });

    it('does not time out before 61 seconds', async () => {
        let settled = false;
        keysend().then(() => (settled = true));

        await jest.advanceTimersByTimeAsync(60_999);
        expect(settled).toBe(false);
    });

    it('uses the timeout_seconds the store sends', async () => {
        (sendStreamCommand as jest.Mock).mockClear();
        let settled = false;
        sendKeysendPaymentV2({
            dest: '02'.repeat(33),
            amt: 1000,
            payment_hash: Buffer.from('ab'.repeat(32), 'hex').toString(
                'base64'
            ),
            timeout_seconds: 30
        }).then(() => (settled = true));

        expect(
            (sendStreamCommand as jest.Mock).mock.calls[0][0].options
                .timeout_seconds
        ).toBe(30);
        await jest.advanceTimersByTimeAsync(30_999);
        expect(settled).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        expect(settled).toBe(true);
    });
});

describe('concurrent RouterSendPaymentV2 calls', () => {
    const HASH_A = 'aa'.repeat(32);
    const HASH_B = 'bb'.repeat(32);
    // BOLT 11 spec vector; its payment_hash is pinned by the spec
    const SPEC_PAYMENT_REQUEST =
        'lnbc2500u1pvjluezsp5zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zyg3zygspp5qqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqqqsyqcyq5rqwzqfqypqdpquwpc4curk03c9wlrswe78q4eyqc7d8d0xqzpu9qrsgqhtjpauu9ur7fw2thcl4y9vfvh4m9wlfyz2gem29g5ghe2aak2pm3ps8fdhtceqsaagty2vph7utlgj48u0ged6a337aewvraedendscp573dxr';
    const SPEC_PAYMENT_HASH =
        '0001020304050607080900010203040506070809000102030405060708090102';
    const { SUCCEEDED, FAILED } = lnrpc.Payment.PaymentStatus;

    // the request id the nth stream since the last mockClear was started with
    const requestIdOf = (n: number) =>
        (sendStreamCommand as jest.Mock).mock.calls[n][0].requestId;
    // the native bridge sends every call's events to every listener, tagged
    // with the request id of the call they belong to
    const emit = (event: object, request_id: string) =>
        emitter.emit('RouterSendPaymentV2', { ...event, request_id });
    const emitPayment = (
        payment_hash: string,
        status: lnrpc.Payment.PaymentStatus,
        request_id: string
    ) => emit(paymentEvent(payment_hash, status), request_id);
    const listeners = () => emitter.listenerCount('RouterSendPaymentV2');
    const keysend = (hashHex: string) =>
        sendKeysendPaymentV2({
            dest: '02'.repeat(33),
            amt: 1000,
            payment_hash: Buffer.from(hashHex, 'hex').toString('base64')
        });

    beforeEach(() => {
        // earlier tests leave calls that never got an event
        emitter.removeAllListeners('RouterSendPaymentV2');
        jest.useFakeTimers();
        (sendStreamCommand as jest.Mock).mockClear().mockResolvedValue('');
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("gives each keysend its own result when B's event comes before A's", async () => {
        const a = keysend(HASH_A);
        const b = keysend(HASH_B);
        let aSettled = false;
        a.then(() => (aSettled = true));

        emitPayment(HASH_B, SUCCEEDED, requestIdOf(1));
        await expect(b).resolves.toMatchObject({
            payment_hash: HASH_B,
            status: SUCCEEDED
        });
        await jest.advanceTimersByTimeAsync(0);

        // A's listener must survive B's event, or A never resolves
        expect(aSettled).toBe(false);
        expect(listeners()).toBe(1);

        emitPayment(HASH_A, FAILED, requestIdOf(0));
        await expect(a).resolves.toMatchObject({
            payment_hash: HASH_A,
            status: FAILED
        });
        expect(listeners()).toBe(0);
    });

    it("keeps an invoice payment waiting through a keysend's event", async () => {
        const invoice = sendPaymentV2Sync({
            payment_request: SPEC_PAYMENT_REQUEST,
            timeout_seconds: 60
        });
        const b = keysend(HASH_B);
        let invoiceSettled = false;
        invoice.then(() => (invoiceSettled = true));

        emitPayment(HASH_B, SUCCEEDED, requestIdOf(1));
        await expect(b).resolves.toMatchObject({ payment_hash: HASH_B });
        await jest.advanceTimersByTimeAsync(0);
        expect(invoiceSettled).toBe(false);

        emitPayment(SPEC_PAYMENT_HASH, SUCCEEDED, requestIdOf(0));
        await expect(invoice).resolves.toMatchObject({
            payment_hash: SPEC_PAYMENT_HASH
        });
    });

    it('rejects only the keysend an error belongs to', async () => {
        const a = keysend(HASH_A);
        const b = keysend(HASH_B);
        let aSettled = false;
        a.then(
            () => (aSettled = true),
            () => (aSettled = true)
        );
        expect(requestIdOf(0)).not.toEqual(requestIdOf(1));

        // error events carry no payment hash, only the request id
        emit({ error_code: 'Error', error_desc: 'no route' }, requestIdOf(1));
        await expect(b).rejects.toThrow('no route');
        await jest.advanceTimersByTimeAsync(0);
        expect(aSettled).toBe(false);

        emitPayment(HASH_A, SUCCEEDED, requestIdOf(0));
        await expect(a).resolves.toMatchObject({ payment_hash: HASH_A });
    });

    it('rejects only the invoice payment an error belongs to', async () => {
        const invoice = sendPaymentV2Sync({
            payment_request: SPEC_PAYMENT_REQUEST,
            timeout_seconds: 60
        });
        const b = keysend(HASH_B);
        let invoiceSettled = false;
        invoice.then(
            () => (invoiceSettled = true),
            () => (invoiceSettled = true)
        );

        emit({ error_code: 'Error', error_desc: 'no route' }, requestIdOf(1));
        await expect(b).rejects.toThrow('no route');
        await jest.advanceTimersByTimeAsync(0);
        expect(invoiceSettled).toBe(false);

        emitPayment(SPEC_PAYMENT_HASH, SUCCEEDED, requestIdOf(0));
        await expect(invoice).resolves.toMatchObject({
            payment_hash: SPEC_PAYMENT_HASH
        });
    });
});

describe('addInvoice', () => {
    beforeEach(() => {
        (sendCommand as jest.Mock).mockReset().mockResolvedValue({});
    });

    const options = () => (sendCommand as jest.Mock).mock.calls[0][0].options;

    it('passes a description hash as bytes', async () => {
        await addInvoice({
            memo: 'zap',
            amount_msat: 21000,
            expiry: 3600,
            description_hash: 'ab'.repeat(32)
        });

        expect(Array.from(options().description_hash)).toEqual(
            Array(32).fill(0xab)
        );
    });

    // lnd refuses a memo over 1024 bytes even next to a hash
    it('cuts a long memo to 1024 bytes when a description hash is set', async () => {
        await addInvoice({
            memo: 'z'.repeat(1100),
            amount_msat: 21000,
            expiry: 3600,
            description_hash: 'ab'.repeat(32)
        });

        expect(options().memo).toBe('z'.repeat(1024));
    });

    it('passes a long memo unchanged without a description hash', async () => {
        await addInvoice({
            memo: 'z'.repeat(1100),
            amount_msat: 21000,
            expiry: 3600
        });

        expect(options().memo).toBe('z'.repeat(1100));
    });

    it('passes no description hash when there is none', async () => {
        await addInvoice({ memo: 'plain', amount_msat: 21000, expiry: 3600 });

        expect(options().description_hash).toBeUndefined();
    });
});

describe('listPayments', () => {
    beforeEach(() => {
        (sendCommand as jest.Mock).mockReset().mockResolvedValue({});
    });

    const options = () => (sendCommand as jest.Mock).mock.calls[0][0].options;

    it('passes creation_date_start as a Long', async () => {
        await listPayments({
            maxPayments: 50,
            reversed: false,
            creationDateStart: 1_700_000_000
        });

        expect(String(options().creation_date_start)).toBe('1700000000');
        expect(String(options().max_payments)).toBe('50');
        expect(options().include_incomplete).toBe(true);
        expect(options().reversed).toBe(false);
    });

    it('omits creation_date_start without a bound', async () => {
        await listPayments({ maxPayments: 50, reversed: true });

        expect(options().creation_date_start).toBeUndefined();
        expect(options().reversed).toBe(true);
    });

    it('requests the newest 1000 payments by default', async () => {
        await listPayments();

        expect((sendCommand as jest.Mock).mock.calls[0][0].method).toBe(
            'ListPayments'
        );
        expect(options().reversed).toBe(true);
        expect(options().include_incomplete).toBe(true);
        expect(String(options().max_payments)).toBe('1000');
    });

    it('requests the newest page when only maxPayments is given', async () => {
        await listPayments({ maxPayments: 50 });

        expect(options().reversed).toBe(true);
        expect(String(options().max_payments)).toBe('50');
    });

    it('pages forward from the oldest payment when reversed is false', async () => {
        await listPayments({ reversed: false });

        expect(options().reversed).toBe(false);
    });

    it('passes indexOffset as index_offset Long', async () => {
        await listPayments({ maxPayments: 50, indexOffset: 101 });

        expect(String(options().index_offset)).toBe('101');
    });
});

describe('lndmobile.listInvoices', () => {
    it('honors invoice limit, indexOffset and ordering options', async () => {
        await listInvoices({ limit: 10, reversed: false, indexOffset: 42 });

        expect(sendCommand).toHaveBeenCalledWith(
            expect.objectContaining({
                method: 'ListInvoices',
                options: expect.objectContaining({
                    reversed: false,
                    num_max_invoices: expect.objectContaining({
                        low: 10
                    }),
                    index_offset: expect.objectContaining({
                        low: 42
                    })
                })
            })
        );
    });
});

describe('queryRoutes', () => {
    beforeEach(() => {
        (sendCommand as jest.Mock).mockReset().mockResolvedValue({});
    });

    // the request as lnd receives it, after protobuf encoding
    const sentRequest = () => {
        const { request, options } = (sendCommand as jest.Mock).mock
            .calls[0][0];
        return lnrpc.QueryRoutesRequest.decode(
            request.encode(request.create(options)).finish()
        );
    };

    it('sends a fee limit in sats', async () => {
        await queryRoutes('02ab', 5000 as any, undefined, 5000);

        const sent = sentRequest();
        expect(sent.amt.toString()).toBe('5000');
        expect(sent.fee_limit?.fixed?.toString()).toBe('5000');
    });

    // with no fee limit lnd applies its default
    it('sends no fee limit when none is given', async () => {
        await queryRoutes('02ab', 5000 as any);

        expect(sentRequest().fee_limit).toBeNull();
    });
});

describe('BOLT 12 offer RPCs', () => {
    beforeEach(() => {
        (sendCommand as jest.Mock).mockReset().mockResolvedValue({});
    });

    const roundTrip = <T>(codec: any): T => {
        const { request, options } = (sendCommand as jest.Mock).mock
            .calls[0][0];
        return codec.decode(request.encode(request.create(options)).finish());
    };

    it('encodes InvoicesCreateOffer with description and optional fields', async () => {
        await createOffer({
            description: 'Coffee',
            amount_msat: 5000,
            absolute_expiry: 1_900_000_000,
            quantity_max: 2,
            public_node_id: true
        });

        expect((sendCommand as jest.Mock).mock.calls[0][0].method).toBe(
            'InvoicesCreateOffer'
        );
        const sent = roundTrip<invoicesrpc.CreateOfferRequest>(
            invoicesrpc.CreateOfferRequest
        );
        expect(sent.description).toBe('Coffee');
        expect(sent.amount_msat.toString()).toBe('5000');
        expect(sent.absolute_expiry.toString()).toBe('1900000000');
        expect(sent.quantity_max?.toString()).toBe('2');
        expect(sent.public_node_id).toBe(true);
    });

    it('encodes InvoicesDecodeOffer', async () => {
        await decodeOffer('lno1offer');

        expect((sendCommand as jest.Mock).mock.calls[0][0].method).toBe(
            'InvoicesDecodeOffer'
        );
        const sent = roundTrip<invoicesrpc.DecodeOfferRequest>(
            invoicesrpc.DecodeOfferRequest
        );
        expect(sent.offer).toBe('lno1offer');
    });

    it('encodes InvoicesListOffers with optional pagination', async () => {
        await listOffers({ index_offset: 3, num_max_offers: 50 });

        expect((sendCommand as jest.Mock).mock.calls[0][0].method).toBe(
            'InvoicesListOffers'
        );
        const sent = roundTrip<invoicesrpc.ListOffersRequest>(
            invoicesrpc.ListOffersRequest
        );
        expect(sent.index_offset.toString()).toBe('3');
        expect(sent.num_max_offers).toBe(50);
    });

    it('encodes InvoicesDisableOffer and InvoicesEnableOffer with raw hash bytes', async () => {
        await disableOffer(HASH_HEX);

        expect((sendCommand as jest.Mock).mock.calls[0][0].method).toBe(
            'InvoicesDisableOffer'
        );
        const disabled = roundTrip<invoicesrpc.DisableOfferRequest>(
            invoicesrpc.DisableOfferRequest
        );
        expect(Buffer.from(disabled.offer_hash).toString('hex')).toBe(HASH_HEX);

        (sendCommand as jest.Mock).mockReset().mockResolvedValue({});
        await enableOffer(HASH_HEX);

        expect((sendCommand as jest.Mock).mock.calls[0][0].method).toBe(
            'InvoicesEnableOffer'
        );
        const enabled = roundTrip<invoicesrpc.EnableOfferRequest>(
            invoicesrpc.EnableOfferRequest
        );
        expect(Buffer.from(enabled.offer_hash).toString('hex')).toBe(HASH_HEX);
    });
});
