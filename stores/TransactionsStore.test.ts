jest.mock('../stores/Stores');
jest.mock('react-native-blob-util', () => ({}));
jest.mock('bitcoinjs-lib', () => ({}));
jest.mock('react-native-randombytes', () => ({
    randomBytes: (n: number) => require('crypto').randomBytes(n)
}));
jest.mock('./SettingsStore', () => ({}));
jest.mock('./NodeInfoStore', () => ({}));
jest.mock('./ChannelsStore', () => ({}));
jest.mock('./BalanceStore', () => ({}));
jest.mock('./ModalStore', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        payOffer: jest.fn(),
        payLightningInvoice: jest.fn(),
        sendKeysend: jest.fn(),
        sendCoins: jest.fn(),
        fundPsbt: jest.fn(),
        lookupPayment: jest.fn(),
        supportsPaymentLookup: jest.fn(() => true),
        supportsOffersDirectPay: jest.fn(() => true),
        supportsOnchainSendMax: jest.fn(() => true),
        isLNDBased: jest.fn(() => false)
    }
}));
// invoices decode to HASH, the hash of PREIMAGE
jest.mock('../utils/Bolt11Utils', () => ({
    __esModule: true,
    default: {
        decode: jest.fn(() => ({
            payment_hash: require('node:crypto')
                .createHash('sha256')
                .update(Buffer.from('11'.repeat(32), 'hex'))
                .digest('hex')
        }))
    }
}));
jest.mock('../utils/GraphSyncUtils', () => ({
    checkGraphSyncBeforePayment: jest.fn(() => true)
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/UrlUtils', () => ({
    __esModule: true,
    default: {}
}));
jest.mock('../utils/RatingUtils', () => ({
    RATING_MODAL_TRIGGER_DELAY: 1000
}));

import { createHash } from 'node:crypto';
import TransactionsStore, {
    PAYMENT_TRACK_POLL_MS,
    PAYMENT_TRACK_MAX_FAILURES,
    PAYMENT_TRACK_MAX_NOT_FOUND,
    PAYMENT_TRACK_MAX_MS,
    PAYMENT_STALE_ATTEMPT_SLACK_MS
} from './TransactionsStore';

import BackendUtils from '../utils/BackendUtils';
import { checkGraphSyncBeforePayment } from '../utils/GraphSyncUtils';
import { errorToUserFriendly } from '../utils/ErrorUtils';
import {
    markHttpStatus,
    markJsonRpcCode,
    markNodeResponded,
    markSendRefused,
    markWalletReplied,
    paymentLookupInconclusiveError
} from '../utils/PaymentLookupUtils';
import { lnrpc } from '../proto/lightning';
import { markRequestTimeout } from '../utils/RequestTimeoutUtils';

const payOffer = BackendUtils.payOffer as jest.Mock;
const payLightningInvoice = BackendUtils.payLightningInvoice as jest.Mock;
const sendKeysend = BackendUtils.sendKeysend as jest.Mock;
const sendCoins = BackendUtils.sendCoins as jest.Mock;
const fundPsbt = BackendUtils.fundPsbt as jest.Mock;
const isLNDBased = BackendUtils.isLNDBased as jest.Mock;
const supportsOffersDirectPay =
    BackendUtils.supportsOffersDirectPay as jest.Mock;

const offer = 'lno1qgsyxjtl6luzd9t3pr62xr7eemp6awnejusgf6gw45q75vcfqqqqqqq';

// 64-char hex: normalizePaymentHash rejects anything that isn't a real hash
const PREIMAGE = '11'.repeat(32);
const HASH = createHash('sha256')
    .update(Buffer.from(PREIMAGE, 'hex'))
    .digest('hex');

const newStore = (implementation = 'ldk-node') =>
    new TransactionsStore(
        { implementation, enableTor: false, settings: {} } as any,
        {} as any,
        {} as any,
        {} as any,
        { checkAndTriggerRatingModal: jest.fn() } as any
    );

const deferred = () => {
    let resolve!: (value: any) => void;
    let reject!: (err: Error) => void;
    const promise = new Promise((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

// let the payFunc .then/.catch chain run
const flushPromises = () =>
    new Promise(jest.requireActual('timers').setImmediate);

describe('TransactionsStore.sendPayment with an offer', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        payOffer.mockReset();
        payLightningInvoice.mockReset();
        sendKeysend.mockReset();
        supportsOffersDirectPay.mockReset();
        supportsOffersDirectPay.mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(false);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('dispatches to payOffer with the offer, amount, fee limit and timeout', () => {
        payOffer.mockReturnValue(deferred().promise);

        const store = newStore();
        store.sendPayment({
            offer,
            amount: '1000',
            fee_limit_sat: '50',
            timeout_seconds: '30'
        });

        expect(payOffer).toHaveBeenCalledTimes(1);
        expect(payOffer).toHaveBeenCalledWith(
            expect.objectContaining({
                offer,
                amt: 1000,
                fee_limit_sat: 50,
                timeout_seconds: 30
            })
        );
        expect(payLightningInvoice).not.toHaveBeenCalled();
        expect(sendKeysend).not.toHaveBeenCalled();
    });

    it('enters the loading state SendingLightning animates on until the backend settles', async () => {
        const pending = deferred();
        payOffer.mockReturnValue(pending.promise);

        const store = newStore();
        // leftovers from a previous failed payment
        store.error = true;
        store.error_msg = 'old error';
        store.payment_error = 'old payment error';
        store.payment_preimage = 'old preimage';
        store.status = 'FAILED';

        store.sendPayment({ offer, amount: '1000' });

        expect(store.loading).toBe(true);
        expect(store.paymentInFlight).toBe(true);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBeNull();
        expect(store.payment_error).toBeNull();
        expect(store.payment_preimage).toBeNull();
        expect(store.status).toBeNull();

        pending.resolve({
            payment_hash: 'ab'.repeat(32),
            payment_preimage: 'cd'.repeat(32),
            status: 'SUCCEEDED'
        });
        await flushPromises();

        expect(store.loading).toBe(false);
        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.payment_preimage).toBe('cd'.repeat(32));
        expect(store.paymentDuration).not.toBeNull();
    });

    it('surfaces a failed payment as an error and releases the in-flight guard', async () => {
        payOffer.mockRejectedValue(new Error('RouteNotFound'));

        const store = newStore();
        store.sendPayment({ offer, amount: '1000' });
        await flushPromises();

        expect(store.loading).toBe(false);
        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(true);
        // errorToUserFriendly splits PascalCase error codes into words
        expect(store.error_msg).toBe('Route not found');
        expect(store.status).toBeNull();
    });

    // LdkNode reports an offer payment still pending at its timeout as
    // IN_FLIGHT; SendingLightning then shows it as in transit with no retry
    it('records an offer payment still pending at timeout as in transit, not an error', async () => {
        payOffer.mockResolvedValue({
            payment_hash: '',
            payment_preimage: '',
            fee_msat: '0',
            status: 'IN_FLIGHT'
        });

        const store = newStore();
        store.sendPayment({ offer, amount: '1000' });
        await flushPromises();

        expect(store.loading).toBe(false);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBeNull();
        expect(store.payment_error).toBeNull();
        expect(store.status).toBe('IN_FLIGHT');
    });

    it('ignores a second send while a payment is in flight', () => {
        payOffer.mockReturnValue(deferred().promise);

        const store = newStore();
        store.sendPayment({ offer, amount: '1000' });
        store.sendPayment({ offer, amount: '1000' });

        expect(payOffer).toHaveBeenCalledTimes(1);
    });

    it('clears the in-flight guard after the timeout plus grace if the backend never settles', () => {
        payOffer.mockReturnValue(deferred().promise);

        const store = newStore();
        store.sendPayment({ offer, amount: '1000', timeout_seconds: '30' });

        jest.advanceTimersByTime(89_000);
        expect(store.paymentInFlight).toBe(true);
        jest.advanceTimersByTime(1_000);
        expect(store.paymentInFlight).toBe(false);
    });

    it('defaults the backstop to a 60 second payment timeout', () => {
        payOffer.mockReturnValue(deferred().promise);

        const store = newStore();
        store.sendPayment({ offer, amount: '1000' });

        jest.advanceTimersByTime(119_000);
        expect(store.paymentInFlight).toBe(true);
        jest.advanceTimersByTime(1_000);
        expect(store.paymentInFlight).toBe(false);
    });

    it('fails fast and releases the guard on a backend without direct offer pay', () => {
        supportsOffersDirectPay.mockReturnValue(false);

        const store = newStore('cln-rest');
        store.sendPayment({ offer, amount: '1000' });

        expect(payOffer).not.toHaveBeenCalled();
        expect(payLightningInvoice).not.toHaveBeenCalled();
        expect(store.loading).toBe(false);
        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('views.Send.payBolt12.offersNotSupported');

        // the guard is free, so the next payment goes through
        payLightningInvoice.mockReturnValue(deferred().promise);
        store.sendPayment({ payment_request: 'lnbcrt1...' });
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
    });
});

describe('TransactionsStore.sendPayment amount', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        payLightningInvoice.mockReset();
        sendKeysend.mockReset();
        isLNDBased.mockReturnValue(false);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it.each(['1000.5', '0.001', 'abc'])(
        'refuses an amount of %p and releases the guard',
        (amount) => {
            const store = newStore('cln-rest');
            store.sendPayment({ payment_request: 'lnbcrt1...', amount });
            store.sendPayment({ pubkey: '02ab', amount });

            expect(payLightningInvoice).not.toHaveBeenCalled();
            expect(sendKeysend).not.toHaveBeenCalled();
            expect(store.loading).toBe(false);
            expect(store.paymentInFlight).toBe(false);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('stores.TransactionsStore.wholeSats');
        }
    );

    it('sends a whole number of sats', () => {
        payLightningInvoice.mockReturnValue(deferred().promise);

        const store = newStore('cln-rest');
        store.sendPayment({ payment_request: 'lnbcrt1...', amount: '1000' });

        expect(payLightningInvoice).toHaveBeenCalledWith(
            expect.objectContaining({ amt: 1000 })
        );
    });
});

describe('TransactionsStore.sendPayment fee limit', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        [payOffer, payLightningInvoice, sendKeysend].forEach((send) => {
            send.mockReset();
            send.mockReturnValue(deferred().promise);
        });
        supportsOffersDirectPay.mockReturnValue(true);
        isLNDBased.mockReturnValue(false);
    });

    afterEach(() => {
        jest.useRealTimers();
        isLNDBased.mockReturnValue(false);
    });

    describe.each([
        ['ldk-node', false],
        ['cln-rest', false],
        ['lnd', true],
        ['embedded-lnd', true]
    ])('on %s', (implementation, lndBased) => {
        // sent on as NaN, LDK Node and CLN would replace it with their own
        // default cap, and LND would only use zero-fee routes
        it.each(['1,000', '0,5', '-1', '.', 'abc', '   '])(
            'refuses a fee limit of %p before anything is dispatched',
            (fee_limit_sat) => {
                isLNDBased.mockReturnValue(lndBased);

                [
                    { payment_request: 'lnbcrt1...' },
                    { pubkey: '02ab', amount: '1000' },
                    { offer, amount: '1000' }
                ].forEach((payment) => {
                    const store = newStore(implementation);
                    store.sendPayment({ ...payment, fee_limit_sat });

                    expect(payLightningInvoice).not.toHaveBeenCalled();
                    expect(sendKeysend).not.toHaveBeenCalled();
                    expect(payOffer).not.toHaveBeenCalled();
                    expect(store.paymentInFlight).toBe(false);
                    expect(store.loading).toBe(false);
                    expect(store.error).toBe(true);
                    expect(store.error_msg).toBe(
                        'views.PaymentRequest.invalidFeeLimit'
                    );
                });
            }
        );
    });

    it('releases the guard, so a corrected fee limit goes through', () => {
        const store = newStore();

        store.sendPayment({
            payment_request: 'lnbcrt1...',
            fee_limit_sat: '1,000'
        });
        expect(store.paymentInFlight).toBe(false);

        store.sendPayment({
            payment_request: 'lnbcrt1...',
            fee_limit_sat: '1000'
        });
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(payLightningInvoice).toHaveBeenCalledWith(
            expect.objectContaining({ fee_limit_sat: 1000 })
        );
        expect(store.error).toBe(false);
    });

    // '0' is a cap of zero, not a missing limit
    it('sends a fee limit of 0', () => {
        newStore().sendPayment({
            payment_request: 'lnbcrt1...',
            fee_limit_sat: '0'
        });

        expect(payLightningInvoice).toHaveBeenCalledWith(
            expect.objectContaining({ fee_limit_sat: 0 })
        );
    });

    it.each([undefined, ''])(
        'sends no fee limit when it is %p',
        (fee_limit_sat) => {
            newStore().sendPayment({
                payment_request: 'lnbcrt1...',
                fee_limit_sat
            });

            expect(payLightningInvoice).toHaveBeenCalledTimes(1);
            expect(payLightningInvoice.mock.calls[0][0]).not.toHaveProperty(
                'fee_limit_sat'
            );
        }
    );
});

describe('TransactionsStore.sendCoins with selected UTXOs on LND', () => {
    const utxo = `${'cd'.repeat(32)}:0`;
    const request = {
        addr: 'bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq',
        amount: '100000',
        sat_per_vbyte: '5',
        spend_unconfirmed: true,
        account: 'default',
        utxos: [utxo]
    };

    beforeEach(() => {
        sendCoins.mockReset();
        sendCoins.mockReturnValue(deferred().promise);
        fundPsbt.mockReset();
        fundPsbt.mockReturnValue(deferred().promise);
        isLNDBased.mockReturnValue(true);
    });

    afterEach(() => {
        isLNDBased.mockReturnValue(false);
    });

    it('passes the UTXOs to sendCoins as outpoints for a single output', () => {
        newStore('lnd').sendCoins({ ...request, additional_outputs: [] });

        expect(fundPsbt).not.toHaveBeenCalled();
        expect(sendCoins).toHaveBeenCalledTimes(1);
        expect(sendCoins).toHaveBeenCalledWith(
            expect.objectContaining({
                addr: request.addr,
                amount: '100000',
                outpoints: [{ txid_str: 'cd'.repeat(32), output_index: 0 }]
            })
        );
    });

    it('funds a PSBT paying every output when there are additional outputs', () => {
        const address = 'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4';
        newStore('lnd').sendCoins({
            ...request,
            additional_outputs: [
                { address, amount: '250000', satAmount: '250000' }
            ]
        });

        expect(sendCoins).not.toHaveBeenCalled();
        expect(fundPsbt).toHaveBeenCalledTimes(1);
        expect(fundPsbt).toHaveBeenCalledWith(
            expect.objectContaining({
                raw: {
                    outputs: { [request.addr]: 100000, [address]: 250000 },
                    inputs: [{ txid_str: 'cd'.repeat(32), output_index: 0 }]
                },
                account: 'default'
            })
        );
    });

    it('pays an address entered more than once the sum of its amounts', () => {
        newStore('lnd').sendCoins({
            ...request,
            additional_outputs: [
                { address: request.addr, amount: '20000', satAmount: '20000' },
                { address: request.addr, amount: '3000', satAmount: '3000' }
            ]
        });

        expect(fundPsbt).toHaveBeenCalledWith(
            expect.objectContaining({
                raw: {
                    outputs: { [request.addr]: 123000 },
                    inputs: [{ txid_str: 'cd'.repeat(32), output_index: 0 }]
                }
            })
        );
    });
});

const flush = () => jest.advanceTimersByTimeAsync(0);
const advancePoll = () => jest.advanceTimersByTimeAsync(PAYMENT_TRACK_POLL_MS);

describe('TransactionsStore payment tracking (issue #4317)', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('holds the guard on an IN_FLIGHT result and tracks to SUCCEEDED', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        // the first lookup fires immediately when tracking starts; the
        // terminal result lands on the second poll
        (BackendUtils.lookupPayment as jest.Mock)
            .mockResolvedValueOnce({ status: 'IN_FLIGHT', payment_hash: HASH })
            .mockResolvedValueOnce({ status: 'IN_FLIGHT', payment_hash: HASH })
            .mockResolvedValueOnce({
                status: 'SUCCEEDED',
                payment_hash: HASH,
                payment_preimage: PREIMAGE
            });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // stream ended non-terminal: guard must stay armed
        expect(store.paymentInFlight).toBe(true);
        expect(store.status).toBe('IN_FLIGHT');

        await advancePoll();
        expect(store.paymentInFlight).toBe(true);

        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.error).toBe(false);
    });

    // LND REST holds TrackPayment open for 10 s. A pause after such a
    // lookup leaves no lookup open, and lnd deletes a failed payment's HTLC
    // attempts once it is final, so the outcome would come back without
    // the reason (#2001)
    describe('pause between lookups', () => {
        const inFlight = { status: 'IN_FLIGHT', payment_hash: HASH };
        // each lookup answers IN_FLIGHT after waiting `ms` on the node
        const lookupsTaking = (ms: number) =>
            (BackendUtils.lookupPayment as jest.Mock).mockImplementation(
                () =>
                    new Promise((resolve) =>
                        setTimeout(() => resolve(inFlight), ms)
                    )
            );
        const startTracking = async () => {
            (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue(
                inFlight
            );
            const store = newStore('lnd');
            store.sendPayment({ payment_request: 'lnbc1fake' });
            await flush();
            expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);
            return store;
        };

        it('starts the next lookup at once after one that took the whole interval', async () => {
            lookupsTaking(PAYMENT_TRACK_POLL_MS * 2);
            await startTracking();

            await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_POLL_MS * 2);
            // the pause is a zero-length timer
            await jest.advanceTimersByTimeAsync(1);

            expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(2);
        });

        it('waits out the rest of the interval after a shorter lookup', async () => {
            lookupsTaking(1000);
            await startTracking();

            await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_POLL_MS - 1);
            expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);

            await jest.advanceTimersByTimeAsync(1);
            expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(2);
        });

        it('waits the whole interval after a lookup that answered at once', async () => {
            (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
                inFlight
            );
            await startTracking();

            await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_POLL_MS - 1);
            expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);

            await jest.advanceTimersByTimeAsync(1);
            expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(2);
        });
    });

    it('treats a client-side timeout as unknown and surfaces the tracked FAILED outcome', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });
        // hold the first lookup open so the ambiguous state is observable
        let resolveLookup: (value: any) => void = () => {};
        (BackendUtils.lookupPayment as jest.Mock).mockReturnValue(
            new Promise((resolve) => {
                resolveLookup = resolve;
            })
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // outcome unknown: no error yet, guard held, in-transit UI
        expect(store.paymentInFlight).toBe(true);
        expect(store.error).toBe(false);
        expect(store.status).toBe('IN_FLIGHT');

        resolveLookup({
            status: 'FAILED',
            failure_reason: 'FAILURE_REASON_TIMEOUT',
            payment_hash: HASH
        });
        await flush();
        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(true);
        expect(store.status).toBe('FAILED');
    });

    it('replaces a transport error with success when the payment settled anyway', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('connection closed')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.error).toBe(false);
    });

    it('releases the guard after repeated no-record answers from the node', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('invoice is invalid')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // the error surfaces immediately, but one no-record answer isn't
        // proof the dispatch never reached the node (the request may still
        // be in transit), so the guard stays held
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('invoice is invalid');
        expect(store.paymentInFlight).toBe(true);

        for (let i = 0; i < PAYMENT_TRACK_MAX_NOT_FOUND - 1; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(true);
        // the dispatch error is more specific than the generic not-sent copy
        expect(store.error_msg).toBe('invoice is invalid');
        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(
            PAYMENT_TRACK_MAX_NOT_FOUND
        );
        // lookups are bounded to payments created around dispatch, so a
        // busy node's newer payments can't evict ours from the page
        expect(BackendUtils.lookupPayment).toHaveBeenCalledWith({
            payment_hash: HASH,
            creation_date_start: expect.any(Number)
        });
    });

    it('releases the guard after one no-record answer when the node rejected the send', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(
                new Error(
                    'amount must be specified when paying a zero amount invoice'
                )
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // the node processed the request and records a payment before
        // dispatching it, so its no-record answer is conclusive
        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(
            'amount must be specified when paying a zero amount invoice'
        );
        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);
    });

    it('keeps tracking a node-rejected send the node has recorded', async () => {
        // with no_inflight_updates, LND reports an error after dispatch
        // (e.g. shutting down) as an error status from the node itself
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(new Error('routerrpc server shutting down'))
        );
        (BackendUtils.lookupPayment as jest.Mock)
            .mockResolvedValueOnce({ status: 'IN_FLIGHT', payment_hash: HASH })
            .mockResolvedValueOnce({
                status: 'SUCCEEDED',
                payment_hash: HASH,
                payment_preimage: PREIMAGE
            });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlight).toBe(true);
        expect(store.status).toBe('IN_FLIGHT');

        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.error).toBe(false);
    });

    it('keeps tracking when a no-record answer precedes the payment appearing', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('connection closed')
        );
        // the dispatch request was still in transit when the first lookup
        // answered; the payment then appears and settles
        (BackendUtils.lookupPayment as jest.Mock)
            .mockResolvedValueOnce(null)
            .mockResolvedValueOnce({ status: 'IN_FLIGHT', payment_hash: HASH })
            .mockResolvedValueOnce({
                status: 'SUCCEEDED',
                payment_hash: HASH,
                payment_preimage: PREIMAGE
            });

        const store = newStore();
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlight).toBe(true);

        await advancePoll();
        expect(store.paymentInFlight).toBe(true);
        expect(store.status).toBe('IN_FLIGHT');

        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.error).toBe(false);
    });

    it('gives up after consecutive failed lookups and releases the guard', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        (BackendUtils.lookupPayment as jest.Mock).mockRejectedValue(
            new Error('node unreachable')
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlight).toBe(true);

        for (let i = 0; i < PAYMENT_TRACK_MAX_FAILURES; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(false);
        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(
            PAYMENT_TRACK_MAX_FAILURES
        );
        // outcome unknown: stays in transit rather than failed (a failed
        // screen offers a retry that could double-pay), flagged unverified
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.error).toBe(false);
        expect(store.paymentOutcomeUnverified).toBe(true);
    });

    it('keeps tracking through lookup failures once the node has reported the payment', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });
        // the node reports the payment pending, then becomes unreachable
        // for longer than the failure limit, then reports it settled
        const lookup = BackendUtils.lookupPayment as jest.Mock;
        lookup.mockResolvedValueOnce({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        for (let i = 0; i < PAYMENT_TRACK_MAX_FAILURES + 2; i++) {
            lookup.mockRejectedValueOnce(new Error('node unreachable'));
        }
        lookup.mockResolvedValueOnce({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.status).toBe('IN_FLIGHT');

        for (let i = 0; i < PAYMENT_TRACK_MAX_FAILURES + 2; i++) {
            await advancePoll();
        }
        // the HTLC is known to be pending: an outage must not release the
        // guard and reopen the keysend double-pay window
        expect(store.paymentInFlight).toBe(true);
        expect(store.paymentOutcomeUnverified).toBe(false);

        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
    });

    it('releases at the ceiling when lookups keep failing after the node answered', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });
        (BackendUtils.lookupPayment as jest.Mock)
            .mockResolvedValueOnce({ status: 'IN_FLIGHT', payment_hash: HASH })
            .mockRejectedValue(new Error('node unreachable'));

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_MAX_MS - 1000);
        expect(store.paymentInFlight).toBe(true);

        await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_POLL_MS + 1000);
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.error).toBe(false);
        expect(store.paymentOutcomeUnverified).toBe(true);
    });

    it("doesn't surface an earlier attempt's failed record as this attempt's outcome", async () => {
        // a retry of an invoice whose earlier attempt failed: the old record
        // is still on the node because the retry hasn't reached it yet
        const staleFailure = {
            status: 'FAILED',
            failure_reason: 'FAILURE_REASON_NO_ROUTE',
            payment_hash: HASH,
            creation_date: String(
                Math.floor(
                    (Date.now() - PAYMENT_STALE_ATTEMPT_SLACK_MS - 60_000) /
                        1000
                )
            )
        };
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('connection closed')
        );
        (BackendUtils.lookupPayment as jest.Mock)
            .mockResolvedValueOnce(staleFailure)
            .mockResolvedValueOnce({ status: 'IN_FLIGHT', payment_hash: HASH })
            .mockResolvedValueOnce({
                status: 'SUCCEEDED',
                payment_hash: HASH,
                payment_preimage: PREIMAGE
            });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlight).toBe(true);
        expect(store.status).not.toBe('FAILED');

        await advancePoll();
        expect(store.status).toBe('IN_FLIGHT');

        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.error).toBe(false);
    });

    it("treats an earlier attempt's failed record as no record of this attempt", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('connection closed')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'FAILED',
            payment_hash: HASH,
            // embedded LND returns int64 fields as Long
            creation_time_ns: {
                toString: () =>
                    String(
                        (Date.now() - PAYMENT_STALE_ATTEMPT_SLACK_MS - 60_000) *
                            1e6
                    )
            }
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        for (let i = 1; i < PAYMENT_TRACK_MAX_NOT_FOUND; i++) {
            await advancePoll();
        }
        // the retry never reached the node: released with the dispatch
        // error, not the earlier attempt's failure
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).not.toBe('FAILED');
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('connection closed');
    });

    it('surfaces a failed record created around dispatch', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('connection closed')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'FAILED',
            failure_reason: 'FAILURE_REASON_NO_ROUTE',
            payment_hash: HASH,
            // node clock slightly behind the device's, inside the slack
            creation_date: String(Math.floor((Date.now() - 30_000) / 1000))
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('FAILED');
        expect(store.error).toBe(true);
    });

    // an earlier attempt's success for the same invoice, created before
    // this attempt's dispatch minus the stale-attempt slack
    const staleSuccess = () => ({
        status: 'SUCCEEDED',
        payment_hash: HASH,
        payment_preimage: PREIMAGE,
        creation_date: String(
            Math.floor(
                (Date.now() - PAYMENT_STALE_ATTEMPT_SLACK_MS - 60_000) / 1000
            )
        )
    });

    it('releases the guard without tracking when the node refuses a duplicate payment', async () => {
        // re-paying an invoice that already settled: LND refuses the send
        // with AlreadyExists before dispatching anything
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(new Error('invoice is already paid'), 6)
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE,
            // the earlier attempt settled seconds ago, inside the slack
            creation_date: String(Math.floor((Date.now() - 10_000) / 1000))
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // the earlier attempt's success must not show as this attempt's
        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).not.toBe('SUCCEEDED');
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('invoice is already paid');
    });

    it('treats a duplicate refusal from embedded LND the same way', async () => {
        const refusal = new Error('payment is in transition');
        (refusal as any).grpcCode = 'AlreadyExists';
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(refusal, 'AlreadyExists')
        );

        const store = newStore('embedded-lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
        expect(store.paymentInFlight).toBe(false);
        expect(store.error_msg).toBe('payment is in transition');
    });

    it("treats an earlier attempt's succeeded record as no record of this attempt", async () => {
        // the refusal was lost in transit, so only the lookup sees the
        // earlier success
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('connection closed')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            staleSuccess()
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.status).not.toBe('SUCCEEDED');

        for (let i = 1; i < PAYMENT_TRACK_MAX_NOT_FOUND; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).not.toBe('SUCCEEDED');
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('connection closed');
    });

    it('trusts a keysend success regardless of its creation time', async () => {
        // a keysend hash is new to this attempt, so an old-looking creation
        // time can only be clock skew; showing it as not sent would invite
        // a retry that pays again under a fresh hash
        // LND REST sends keysend through payLightningInvoice
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('connection closed')
        );
        // the node returns the preimage the store generated for this keysend
        (BackendUtils.lookupPayment as jest.Mock).mockImplementation(
            async () => {
                const { dest_custom_records, payment_hash } = (
                    BackendUtils.payLightningInvoice as jest.Mock
                ).mock.calls[0][0];
                const preimage = Object.values(
                    dest_custom_records
                )[0] as string;
                return {
                    ...staleSuccess(),
                    payment_hash: Buffer.from(payment_hash, 'base64').toString(
                        'hex'
                    ),
                    payment_preimage: Buffer.from(preimage, 'base64').toString(
                        'hex'
                    )
                };
            }
        );

        const store = newStore('lnd');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flush();

        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.error).toBe(false);
    });

    it('sends sha256 of the keysend preimage as the payment hash', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValue(
            new Promise(() => {})
        );

        const store = newStore('lnd');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flush();

        const data = (BackendUtils.payLightningInvoice as jest.Mock).mock
            .calls[0][0];
        const [secret] = Object.values(data.dest_custom_records) as string[];
        const preimage = Buffer.from(secret, 'base64');
        expect(preimage).toHaveLength(32);
        // Node's crypto, independent of the app's hashing library
        expect(Buffer.from(data.payment_hash, 'base64').toString('hex')).toBe(
            createHash('sha256').update(preimage).digest('hex')
        );
    });

    it('does not track a CLN keysend by the hash of a preimage CLN never used', async () => {
        // CLN picks its own keysend preimage, so lookups for ours would
        // answer no record for a payment that may still be in flight and
        // conclude it was never sent
        isLNDBased.mockReturnValue(false);
        sendKeysend.mockRejectedValue(new Error('connection closed'));
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore('cln-rest');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flush();

        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('connection closed');
    });

    it('leaves a timed-out CLN keysend without a hash to the backstop', async () => {
        isLNDBased.mockReturnValue(false);
        sendKeysend.mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });

        const store = newStore('cln-rest');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flush();

        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
        expect(store.paymentInFlight).toBe(false);
    });

    // CLNRest reports a legacy keysend that is still pending when
    // retry_for ends as IN_FLIGHT, with the hash of the preimage CLN
    // picked. A retry would send a second payment.
    it("holds the guard on a pending CLN keysend and tracks it by the node's hash", async () => {
        const nodeHash = 'cd'.repeat(32);
        isLNDBased.mockReturnValue(false);
        sendKeysend.mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: nodeHash,
            amount_msat: 1000000,
            parts: 1
        });
        (BackendUtils.lookupPayment as jest.Mock)
            .mockResolvedValueOnce({
                status: 'IN_FLIGHT',
                payment_hash: nodeHash
            })
            .mockResolvedValueOnce({
                status: 'SUCCEEDED',
                payment_hash: nodeHash,
                preimage: 'deadbeef'
            });

        const store = newStore('cln-rest');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flush();

        expect(store.paymentInFlight).toBe(true);
        expect(store.error).toBe(false);
        expect(store.payment_error).toBeNull();
        expect(store.status).toBe('IN_FLIGHT');
        expect(BackendUtils.lookupPayment).toHaveBeenCalledWith(
            expect.objectContaining({ payment_hash: nodeHash })
        );

        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.error).toBe(false);
    });

    it("tracks an in-flight LDK Node keysend by the node's hash", async () => {
        const nodeHash = 'cd'.repeat(32);
        isLNDBased.mockReturnValue(false);
        sendKeysend.mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: nodeHash,
            payment_preimage: ''
        });
        (BackendUtils.lookupPayment as jest.Mock)
            .mockResolvedValueOnce({
                status: 'IN_FLIGHT',
                payment_hash: nodeHash
            })
            .mockResolvedValueOnce({
                status: 'SUCCEEDED',
                payment_hash: nodeHash,
                payment_preimage: 'deadbeef'
            });

        const store = newStore('ldk-node');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flush();

        expect(store.paymentInFlight).toBe(true);
        expect(BackendUtils.lookupPayment).toHaveBeenCalledWith(
            expect.objectContaining({ payment_hash: nodeHash })
        );

        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
    });

    it('shows a timed-out payment the node never recorded as not sent', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockImplementation(() =>
            Promise.resolve({
                payment_error: 'views.SendingLightning.paymentTimedOut',
                payment_timed_out: true,
                dispatch_deadline_ms: Date.now()
            })
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore();
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.error).toBe(false);

        for (let i = 1; i < PAYMENT_TRACK_MAX_NOT_FOUND; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe(null);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('views.SendingLightning.paymentNotSent');
        expect(store.paymentOutcomeUnverified).toBe(false);
    });

    it('ignores no-record answers until the send request can no longer arrive', async () => {
        // the request is torn down just after the third lookup
        (BackendUtils.payLightningInvoice as jest.Mock).mockImplementation(() =>
            Promise.resolve({
                payment_error: 'views.SendingLightning.paymentTimedOut',
                payment_timed_out: true,
                dispatch_deadline_ms: Date.now() + 2 * PAYMENT_TRACK_POLL_MS + 1
            })
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore();
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // enough no-record answers to conclude, but all before the deadline
        for (let i = 1; i < PAYMENT_TRACK_MAX_NOT_FOUND; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(true);
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.error).toBe(false);

        // answers from the deadline on count
        for (let i = 1; i < PAYMENT_TRACK_MAX_NOT_FOUND; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(true);
        await advancePoll();
        expect(store.paymentInFlight).toBe(false);
        expect(store.error_msg).toBe('views.SendingLightning.paymentNotSent');
    });

    it('does not show a timed-out send without a dispatch deadline as not sent', async () => {
        // LNC shape: the stream is never cancelled, so the request could
        // still reach the node after any number of no-record answers
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore();
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        for (let i = 1; i < PAYMENT_TRACK_MAX_NOT_FOUND; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.error).toBe(false);
        expect(store.paymentOutcomeUnverified).toBe(true);
    });

    it('keeps tracking through inconclusive lookups until the ceiling', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });
        (BackendUtils.lookupPayment as jest.Mock).mockImplementation(() =>
            Promise.reject(paymentLookupInconclusiveError())
        );

        const store = newStore();
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // a truncated scan is neither a no-record answer nor a failure
        const limit = Math.max(
            PAYMENT_TRACK_MAX_NOT_FOUND,
            PAYMENT_TRACK_MAX_FAILURES
        );
        for (let i = 0; i < limit; i++) {
            await advancePoll();
        }
        expect(store.paymentInFlight).toBe(true);

        await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_MAX_MS);
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.error).toBe(false);
        expect(store.paymentOutcomeUnverified).toBe(true);

        // the next send starts with a clean slate
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValue(
            new Promise(() => {})
        );
        store.sendPayment({ payment_request: 'lnbc1fake' });
        expect(store.paymentOutcomeUnverified).toBe(false);
    });

    it('keeps the pre-tracking behavior on backends without payment lookup', async () => {
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(
            false
        );
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('IN_FLIGHT');
        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
    });

    it('shows a CLN keysend timeout, which has no hash to track, as in transit, not failed', async () => {
        // CLNRest has a payment lookup, but CLN picks the keysend preimage
        // and the timed-out result carries no hash to look up
        isLNDBased.mockReturnValue(false);
        sendKeysend.mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });

        const store = newStore('cln-rest');
        store.sendPayment({ pubkey: '02ab', amount: '100' });
        await flush();

        expect(sendKeysend).toHaveBeenCalledTimes(1);
        // no error or payment_error: the send screen offers no Try Again
        expect(store.error).toBe(false);
        expect(store.payment_error).toBeNull();
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.paymentOutcomeUnverified).toBe(true);
        expect(store.paymentInFlight).toBe(false);
        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
    });

    it('shows a timed-out AMP payment, which has no hash to track, as in transit', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake', amp: true });
        await flush();

        expect(store.error).toBe(false);
        expect(store.payment_error).toBeNull();
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.paymentOutcomeUnverified).toBe(true);
        expect(store.paymentInFlight).toBe(false);
        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
    });

    it('still shows a failed CLN payment as failed', async () => {
        isLNDBased.mockReturnValue(false);
        sendKeysend.mockResolvedValue({
            payment_error: 'route not found'
        });

        const store = newStore('cln-rest');
        store.sendPayment({ pubkey: '02ab', amount: '100' });
        await flush();

        expect(store.error).toBe(true);
        expect(store.paymentOutcomeUnverified).toBe(false);
        expect(store.paymentInFlight).toBe(false);
    });

    it('ignores a second send while a tracked payment is unresolved', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlight).toBe(true);

        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(BackendUtils.payLightningInvoice).toHaveBeenCalledTimes(1);
    });

    it('lets an unscoped handlePayment (Rebalance view path) stop tracking and clear the guard', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlight).toBe(true);

        store.handlePayment({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE
        });
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('SUCCEEDED');

        // the orphaned tracking loop must exit without resurrecting state
        const calls = (BackendUtils.lookupPayment as jest.Mock).mock.calls
            .length;
        await advancePoll();
        await advancePoll();
        expect(
            (BackendUtils.lookupPayment as jest.Mock).mock.calls.length
        ).toBeLessThanOrEqual(calls + 1);
        expect(store.paymentInFlight).toBe(false);
    });
});

describe('TransactionsStore timed-out AMP payments (issue #5715)', () => {
    const TIMED_OUT = {
        payment_error: 'views.SendingLightning.paymentTimedOut',
        payment_timed_out: true
    };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    // AMP has no single payment hash, so the store can't track it. The
    // send screen offers Try Again only when error or payment_error is
    // set, and a retry sends a second AMP payment to the same invoice.
    const expectUnverifiedInTransit = (store: TransactionsStore) => {
        expect(store.error).toBe(false);
        expect(store.payment_error).toBeNull();
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.paymentOutcomeUnverified).toBe(true);
        expect(store.paymentInFlight).toBe(false);
        expect(store.loading).toBe(false);
        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
    };

    it('shows an embedded LND AMP keysend timeout as in transit, not failed', async () => {
        sendKeysend.mockResolvedValue({
            ...TIMED_OUT,
            dispatch_deadline_ms: Date.now()
        });

        const store = newStore('embedded-lnd');
        store.sendPayment({
            pubkey: '02'.repeat(33),
            amount: '1000',
            amp: true
        });
        await flush();

        expect(sendKeysend).toHaveBeenCalledWith(
            expect.objectContaining({ amp: true })
        );
        expectUnverifiedInTransit(store);
    });

    it('shows an LNC AMP timeout that lands after the backstop as in transit', async () => {
        // LNC resolves its timed-out shape timeout_seconds + 60 s after
        // dispatch, the same delay as the store's backstop, which releases
        // the guard of an untrackable payment first
        const send = deferred();
        payLightningInvoice.mockReturnValue(send.promise);

        const store = newStore('lightning-node-connect');
        store.sendPayment({
            payment_request: 'lnbc1fake',
            amp: true,
            timeout_seconds: '10'
        });
        await jest.advanceTimersByTimeAsync(70 * 1000);
        expect(store.paymentInFlight).toBe(false);
        expect(store.loading).toBe(true);

        send.resolve(TIMED_OUT);
        await flush();

        expectUnverifiedInTransit(store);
    });

    it('still shows an AMP payment the node failed as failed', async () => {
        payLightningInvoice.mockResolvedValue({
            status: 'FAILED',
            failure_reason: 'FAILURE_REASON_NO_ROUTE'
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake', amp: true });
        await flush();

        expect(store.error).toBe(true);
        expect(store.status).toBe('FAILED');
        expect(store.paymentOutcomeUnverified).toBe(false);
        expect(store.paymentInFlight).toBe(false);
    });

    it('still shows a settled AMP payment as settled', async () => {
        payLightningInvoice.mockResolvedValue({
            status: 'SUCCEEDED',
            payment_preimage: 'deadbeef'
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake', amp: true });
        await flush();

        expect(store.error).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.paymentOutcomeUnverified).toBe(false);
        expect(store.paymentInFlight).toBe(false);
    });

    it('clears the unverified note when the next payment is sent', async () => {
        payLightningInvoice.mockResolvedValueOnce(TIMED_OUT);

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake', amp: true });
        await flush();
        expect(store.paymentOutcomeUnverified).toBe(true);

        payLightningInvoice.mockReturnValueOnce(new Promise(() => {}));
        store.sendPayment({ payment_request: 'lnbc1other' });
        expect(store.paymentOutcomeUnverified).toBe(false);
        expect(store.status).toBeNull();
    });
});

// A rejected send starts tracking, and the lookup then finds the failed
// record. Core Lightning and NWC records carry no failure reason, and LDK
// Node reports every failure as FAILURE_REASON_ERROR, so the node's own
// rejection is the only text that says why the payment failed.
describe('TransactionsStore failed payment message after tracking', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(false);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    const failedRecord = (overrides: any = {}) => ({
        status: 'FAILED',
        payment_hash: HASH,
        ...overrides
    });

    it('keeps the Core Lightning rejection when listpays has no reason', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markJsonRpcCode(
                markHttpStatus(new Error('Failed after 4 attempts'), 500),
                { code: 210, message: 'Failed after 4 attempts' }
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('cln-rest');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(BackendUtils.lookupPayment).toHaveBeenCalled();
        expect(store.paymentInFlight).toBe(false);
        expect(store.status).toBe('FAILED');
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('Failed after 4 attempts');
        expect(store.payment_error).toBeNull();
    });

    it("keeps LDK Node's rejection over its generic FAILURE_REASON_ERROR", async () => {
        const rejection = new Error('RouteNotFound');
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            rejection
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord({ failure_reason: 'FAILURE_REASON_ERROR' })
        );

        const store = newStore('ldk-node');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(errorToUserFriendly(rejection));
        expect(store.payment_error).toBeNull();
    });

    it("keeps an NWC wallet's error reply when lookup_invoice has no reason", async () => {
        // the backend tags a wallet's error reply as the node's answer
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(
                Object.assign(new Error('no route found'), {
                    code: 'PAYMENT_FAILED'
                })
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe('no route found');
        expect(store.payment_error).toBeNull();
    });

    it('releases the guard after one no-record answer to a tagged NWC wallet error', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(
                Object.assign(new Error('no route found'), {
                    code: 'PAYMENT_FAILED'
                })
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(1);
        expect(store.paymentInFlight).toBe(false);
        expect(store.error_msg).toBe('no route found');
    });

    // the wallet refused before sending anything, and often refuses the
    // lookup too (Alby Hub's EXPIRED app, a missing scope): tracking it
    // would hold the guard and end on the "may pay twice" notice
    it.each([
        'INSUFFICIENT_BALANCE',
        'RESTRICTED',
        'EXPIRED',
        'INVALID_INVOICE'
    ])('releases the guard without tracking a %s refusal', async (code) => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markSendRefused(
                markNodeResponded(
                    Object.assign(new Error('the wallet said no'), {
                        code
                    })
                )
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockRejectedValue(
            Object.assign(new Error('the wallet said no'), { code })
        );

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(BackendUtils.lookupPayment).not.toHaveBeenCalled();
        expect(store.paymentInFlight).toBe(false);
        expect(store.paymentOutcomeUnverified).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('the wallet said no');
    });

    // ZEUS's wallet service replies FAILED_TO_PAY_INVOICE with the node's
    // message, which the backend tags as the wallet's reply
    it("keeps a ZEUS wallet service's FAILED_TO_PAY_INVOICE reply for a failed record", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markWalletReplied(
                Object.assign(new Error('No route found'), {
                    code: 'FAILED_TO_PAY_INVOICE'
                })
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe('No route found');
        expect(store.payment_error).toBeNull();
    });

    it('shows a generic failure, not the transport error, for a reasonless record after a transport failure', async () => {
        // no HTTP status: the request may have reached the node, so the
        // error says nothing about why the payment failed
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            new Error('Network request failed')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('cln-rest');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('error.sendingPayment');
        expect(store.payment_error).toBeNull();
    });

    it('shows a generic failure, not the Tor error, for a reasonless record after Tor was not running', async () => {
        // nitro-tor's own refusal, not the node's answer
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            Object.assign(new Error('Tor is not running'), {
                name: 'TorError',
                code: 'NOT_RUNNING'
            })
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('cln-rest');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe('error.sendingPayment');
    });

    // Alby Hub sends a routing failure as INTERNAL, a code it also uses
    // after its own timeout: the backend tags it as a reply, not as an
    // answer
    it("keeps an NWC wallet's INTERNAL reply for a failed record without a reason", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markWalletReplied(
                Object.assign(new Error('Failed to send payment: no route'), {
                    code: 'INTERNAL'
                })
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe('Failed to send payment: no route');
        expect(store.payment_error).toBeNull();
    });

    // what the backend throws for a wallet reply without a message: the
    // generic text, untagged
    it('shows the generic failure for an NWC reply that had no message', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            Object.assign(new Error('error.sendingPayment'), {
                code: 'INTERNAL'
            })
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        // untagged: the payment may still be in flight, so tracking polls
        // on to the failed record
        await advancePoll();

        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe('error.sendingPayment');
        expect(store.payment_error).toBeNull();
    });

    it('holds the guard for repeated no-record answers after an INTERNAL wallet reply', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markWalletReplied(
                Object.assign(new Error('Failed to send payment: timeout'), {
                    code: 'INTERNAL'
                })
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(null);

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // the payment may still be in flight at the wallet
        expect(store.paymentInFlight).toBe(true);
        for (let i = 1; i < PAYMENT_TRACK_MAX_NOT_FOUND; i++) {
            await advancePoll();
        }
        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(
            PAYMENT_TRACK_MAX_NOT_FOUND
        );
        expect(store.paymentInFlight).toBe(false);
    });

    // the generic-reason rule is LDK Node's alone: LND's
    // FAILURE_REASON_ERROR is the node's own reason
    it('shows the reason from an LND record with FAILURE_REASON_ERROR', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(new Error('payment failed'), 2)
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord({ failure_reason: 'FAILURE_REASON_ERROR' })
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.payment_error).toBe(
            errorToUserFriendly('FAILURE_REASON_ERROR' as any)
        );
        expect(store.payment_error).toBeTruthy();
        expect(store.error_msg).toBeNull();
    });

    // Tracking started from an in-flight send result has no rejection to
    // keep. A record without a reason used to leave only the error title
    // (or LDK Node's generic text) on screen.
    it.each([
        ['cln-rest', {}],
        ['ldk-node', { failure_reason: 'FAILURE_REASON_ERROR' }],
        ['nostr-wallet-connect', {}]
    ])(
        'shows a generic failure on %s when an in-flight send ends on a record without a reason',
        async (implementation, record) => {
            (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
                status: 'IN_FLIGHT',
                payment_hash: HASH
            });
            (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
                failedRecord(record)
            );

            const store = newStore(implementation);
            store.sendPayment({ payment_request: 'lnbc1fake' });
            await flush();

            expect(store.status).toBe('FAILED');
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('error.sendingPayment');
            expect(store.payment_error).toBeNull();
        }
    );

    // xpay's answers mention a timeout without being one, so the text match
    // that keeps timeouts conservative elsewhere must not drop them here
    it.each([
        'Timed out after after 4 attempts. We got temporary_channel_failure',
        'Failed after 3 attempts. We got a weird error: reached destination, but timed out before the rest arrived.'
    ])("keeps xpay's give-up message %#", async (text) => {
        const rejection = markJsonRpcCode(
            markHttpStatus(new Error(text), 500),
            { code: 209, message: text }
        ) as Error;
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            rejection
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('cln-rest');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        // untagged CLN rejections need three no-record answers, but the
        // first lookup already finds the failed record
        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe(errorToUserFriendly(rejection));
        expect(store.payment_error).toBeNull();
    });

    it("keeps an NWC wallet's answer that mentions a timeout", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(
                Object.assign(new Error('payment timed out'), {
                    code: 'PAYMENT_FAILED'
                })
            )
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('nostr-wallet-connect');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.error_msg).toBe('payment timed out');
        expect(store.payment_error).toBeNull();
    });

    // LDK Node's own timeout is localized; the tag makes it a timeout in
    // every locale, so a later failed record shows the generic text
    it("shows the generic failure after LDK Node's own timeout in German", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markRequestTimeout(new Error('Zeitüberschreitung bei der Zahlung'))
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord({ failure_reason: 'FAILURE_REASON_ERROR' })
        );

        const store = newStore('ldk-node');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe('error.sendingPayment');
    });

    it('shows a generic failure after an lnd transport error', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(new Error('connection refused'), 14)
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord()
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.error_msg).toBe('error.sendingPayment');
    });

    // a record that carries its own error text is a reason
    it("shows a failed record's own payment_error", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markJsonRpcCode(markHttpStatus(new Error('Failed'), 500), {
                code: 209,
                message: 'Failed'
            })
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord({ payment_error: 'no route to the destination' })
        );

        const store = newStore('cln-rest');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.payment_error).toBe(
            errorToUserFriendly('no route to the destination' as any)
        );
        expect(store.payment_error).toBeTruthy();
        expect(store.error_msg).toBeNull();
    });

    it('shows the reason from an LND record that has one', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(new Error('payment failed'), 2)
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord({ failure_reason: 'FAILURE_REASON_NO_ROUTE' })
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.status).toBe('FAILED');
        expect(store.payment_error).toBe(
            errorToUserFriendly('FAILURE_REASON_NO_ROUTE' as any)
        );
        expect(store.payment_error).toBeTruthy();
        expect(store.error_msg).toBeNull();
    });

    it('reads a numeric embedded LND reason', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(new Error('payment failed'), 'Unknown')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord({
                status: lnrpc.Payment.PaymentStatus.FAILED,
                failure_reason:
                    lnrpc.PaymentFailureReason
                        .FAILURE_REASON_INSUFFICIENT_BALANCE
            })
        );

        const store = newStore('embedded-lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // embedded LND results keep the numeric status
        expect(store.status).toBe(lnrpc.Payment.PaymentStatus.FAILED);
        expect(store.payment_error).toBeTruthy();
        expect(store.error_msg).toBeNull();
    });

    it('keeps the rejection for a numeric FAILURE_REASON_NONE on embedded LND', async () => {
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
        (BackendUtils.payLightningInvoice as jest.Mock).mockRejectedValue(
            markNodeResponded(new Error('payment failed'), 'Unknown')
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue(
            failedRecord({
                status: lnrpc.Payment.PaymentStatus.FAILED,
                failure_reason: lnrpc.PaymentFailureReason.FAILURE_REASON_NONE
            })
        );

        const store = newStore('embedded-lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        // embedded LND results keep the numeric status
        expect(store.status).toBe(lnrpc.Payment.PaymentStatus.FAILED);
        expect(store.error_msg).toBe('payment failed');
        expect(store.payment_error).toBeNull();
    });
});

describe('TransactionsStore releasePaymentInFlight', () => {
    const PREIMAGE2 = '33'.repeat(32);
    const HASH2 = createHash('sha256')
        .update(Buffer.from(PREIMAGE2, 'hex'))
        .digest('hex');

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('refuses to release the guard before the node reports the payment in flight', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });
        // the first lookup hasn't answered yet
        (BackendUtils.lookupPayment as jest.Mock).mockReturnValue(
            new Promise(() => {})
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.paymentInFlight).toBe(true);
        expect(store.paymentInFlightConfirmed).toBe(false);
        expect(store.releasePaymentInFlight()).toBe(false);
        expect(store.paymentInFlight).toBe(true);
    });

    it('confirms a payment the node reports in flight after a timeout', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValue({
            payment_error: 'views.SendingLightning.paymentTimedOut',
            payment_timed_out: true
        });
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();

        expect(store.paymentInFlightConfirmed).toBe(true);
    });

    it("lets a second payment go out once released and ignores the first one's late outcome", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValueOnce({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        // the tracker's first lookup is still open when the user releases
        const firstLookup = deferred();
        (BackendUtils.lookupPayment as jest.Mock).mockReturnValueOnce(
            firstLookup.promise
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlightConfirmed).toBe(true);

        expect(store.releasePaymentInFlight()).toBe(true);
        expect(store.paymentInFlight).toBe(false);
        expect(store.paymentInFlightConfirmed).toBe(false);

        // a second, unrelated invoice
        const Bolt11Utils = require('../utils/Bolt11Utils').default;
        (Bolt11Utils.decode as jest.Mock).mockReturnValueOnce({
            payment_hash: HASH2
        });
        const second = deferred();
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            second.promise
        );
        store.sendPayment({ payment_request: 'lnbc1other' });
        await flush();
        expect(BackendUtils.payLightningInvoice).toHaveBeenCalledTimes(2);
        expect(store.paymentInFlight).toBe(true);
        expect(store.paymentInFlightConfirmed).toBe(false);

        // the first payment settles: its tracker must not report it as
        // the second payment's outcome
        firstLookup.resolve({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE
        });
        await flush();
        expect(store.status).toBeNull();
        expect(store.payment_preimage).toBeNull();
        expect(store.paymentInFlight).toBe(true);

        const lookups = (BackendUtils.lookupPayment as jest.Mock).mock.calls
            .length;
        await advancePoll();
        expect(BackendUtils.lookupPayment).toHaveBeenCalledTimes(lookups);

        second.resolve({
            status: 'SUCCEEDED',
            payment_hash: HASH2,
            payment_preimage: PREIMAGE2
        });
        await flush();
        expect(store.status).toBe('SUCCEEDED');
        expect(store.paymentInFlight).toBe(false);
    });

    it("ignores the released payment's send request resolving late", async () => {
        // the send request never answers (e.g. a dropped LNC stream), so
        // the backstop starts tracking and the node reports it in flight
        const first = deferred();
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            first.promise
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await jest.advanceTimersByTimeAsync((60 + 60) * 1000);
        expect(store.paymentInFlightConfirmed).toBe(true);
        expect(store.releasePaymentInFlight()).toBe(true);

        const Bolt11Utils = require('../utils/Bolt11Utils').default;
        (Bolt11Utils.decode as jest.Mock).mockReturnValueOnce({
            payment_hash: HASH2
        });
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            new Promise(() => {})
        );
        store.sendPayment({ payment_request: 'lnbc1other' });
        await flush();

        first.resolve({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE
        });
        await flush();
        expect(store.status).toBeNull();
        expect(store.payment_preimage).toBeNull();
        expect(store.loading).toBe(true);
        expect(store.paymentInFlight).toBe(true);
    });

    // the send request never answers, so the backstop starts tracking and
    // the node reports the payment in flight
    const startHungPayment = async (store: TransactionsStore) => {
        const first = deferred();
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            first.promise
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await jest.advanceTimersByTimeAsync((60 + 60) * 1000);
        expect(store.paymentInFlightConfirmed).toBe(true);
        return first;
    };

    it("ignores the released payment's send request rejecting late", async () => {
        const store = newStore('lnd');
        const first = await startHungPayment(store);
        expect(store.releasePaymentInFlight()).toBe(true);

        const Bolt11Utils = require('../utils/Bolt11Utils').default;
        (Bolt11Utils.decode as jest.Mock).mockReturnValueOnce({
            payment_hash: HASH2
        });
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            new Promise(() => {})
        );
        store.sendPayment({ payment_request: 'lnbc1other' });
        await flush();

        first.reject(new Error('stream closed'));
        await flush();
        expect(store.error).toBe(false);
        expect(store.error_msg).toBeNull();
        expect(store.loading).toBe(true);
        expect(store.paymentInFlight).toBe(true);
    });

    it("clears loading when the released payment's send request is still open", async () => {
        const store = newStore('lnd');
        await startHungPayment(store);
        // already cleared when the node reported the payment in flight
        expect(store.loading).toBe(false);

        expect(store.releasePaymentInFlight()).toBe(true);
        expect(store.loading).toBe(false);
    });

    it("keeps one tracker for the next payment when the released payment's tracker exits", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValueOnce({
            status: 'IN_FLIGHT',
            payment_hash: HASH
        });
        // the released payment's tracker is mid-lookup
        const firstLookup = deferred();
        (BackendUtils.lookupPayment as jest.Mock).mockReturnValueOnce(
            firstLookup.promise
        );

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.releasePaymentInFlight()).toBe(true);

        // a second payment that stays in flight and is tracked
        const Bolt11Utils = require('../utils/Bolt11Utils').default;
        (Bolt11Utils.decode as jest.Mock).mockReturnValueOnce({
            payment_hash: HASH2
        });
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValueOnce({
            status: 'IN_FLIGHT',
            payment_hash: HASH2
        });
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH2
        });
        store.sendPayment({ payment_request: 'lnbc1other' });
        await flush();

        // the released tracker's lookup answers and it exits
        firstLookup.resolve({ status: 'IN_FLIGHT', payment_hash: HASH });
        await flush();

        // the second payment's backstop must see its tracker still running
        await jest.advanceTimersByTimeAsync((60 + 60) * 1000);
        const lookups = (BackendUtils.lookupPayment as jest.Mock).mock.calls
            .length;
        await advancePoll();
        expect(
            (BackendUtils.lookupPayment as jest.Mock).mock.calls.length -
                lookups
        ).toBe(1);
        expect(store.paymentInFlight).toBe(true);
    });
});

describe('TransactionsStore send request still open at the backstop', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    // embedded LND's sendPaymentV2Sync has no client timeout, so a held
    // HTLC (e.g. a hold invoice) keeps the send request open
    it('shows an embedded LND payment as in transit once tracking finds it in flight', async () => {
        const send = deferred();
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            send.promise
        );
        // embedded LND statuses are numeric protobuf enums (1 = IN_FLIGHT)
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 1,
            payment_hash: HASH
        });

        const store = newStore('embedded-lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.loading).toBe(true);

        await jest.advanceTimersByTimeAsync((60 + 60) * 1000);
        expect(store.loading).toBe(false);
        expect(store.status).toBe('IN_FLIGHT');
        expect(store.error).toBe(false);
        // the guard stays with the tracker
        expect(store.paymentInFlight).toBe(true);
        expect(store.paymentInFlightConfirmed).toBe(true);

        // another operation sharing the flag (e.g. an on-chain send) is
        // left alone by later polls
        store.loading = true;
        await advancePoll();
        expect(store.loading).toBe(true);
        store.loading = false;

        // the send request answering later still settles the screen
        send.resolve({
            status: 2,
            payment_hash: HASH,
            payment_preimage: 'deadbeef'
        });
        await flush();
        // embedded LND's numeric SUCCEEDED, which SendingLightning accepts
        expect(store.status).toBe(2);
        expect(store.paymentInFlight).toBe(false);
        expect(store.loading).toBe(false);
    });

    it('keeps the sending view until the node reports the payment', async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            new Promise(() => {})
        );
        (BackendUtils.lookupPayment as jest.Mock).mockReturnValue(
            new Promise(() => {})
        );

        const store = newStore('embedded-lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await jest.advanceTimersByTimeAsync((60 + 60) * 1000);
        expect(BackendUtils.lookupPayment).toHaveBeenCalled();
        expect(store.loading).toBe(true);
        expect(store.status).toBeNull();
    });
});

describe('TransactionsStore payment preimage check', () => {
    const OTHER_PREIMAGE = '22'.repeat(32);

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('reports a success whose preimage does not match the invoice as an error', async () => {
        payLightningInvoice.mockResolvedValue({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: OTHER_PREIMAGE
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flushPromises();

        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(
            'stores.TransactionsStore.preimageMismatch'
        );
        expect(store.paymentInFlight).toBe(false);
        expect(store.paymentDuration).toBeNull();
        // the preimage isn't kept as proof of payment, and the hash is the
        // invoice's rather than one derived from that preimage
        expect(store.payment_preimage).toBeNull();
        expect(store.payment_hash).toBe(HASH);
        expect(store).not.toHaveProperty('preimageMismatch');
    });

    it('reports a success whose preimage matches the invoice as a success', async () => {
        payLightningInvoice.mockResolvedValue({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flushPromises();

        expect(store.error).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
        expect(store.payment_preimage).toBe(PREIMAGE);
    });

    it('does not check the preimage of an AMP payment', async () => {
        // each AMP shard has its own preimage, so none hashes to the
        // invoice's payment hash
        payLightningInvoice.mockResolvedValue({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: OTHER_PREIMAGE
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake', amp: true });
        await flushPromises();

        expect(store.error).toBe(false);
        expect(store.status).toBe('SUCCEEDED');
    });

    it('checks a keysend preimage against the hash of the one it sent', async () => {
        payLightningInvoice.mockResolvedValue({
            status: 'SUCCEEDED',
            payment_preimage: OTHER_PREIMAGE
        });

        const store = newStore('lnd');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flushPromises();

        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(
            'stores.TransactionsStore.preimageMismatch'
        );
    });

    it.each(['cln-rest', 'ldk-node'])(
        'accepts the preimage a %s node picked for a keysend',
        async (implementation) => {
            // these nodes ignore the preimage generated by the store
            sendKeysend.mockResolvedValue({
                status: 'SUCCEEDED',
                payment_preimage: OTHER_PREIMAGE
            });

            const store = newStore(implementation);
            store.sendPayment({
                pubkey: '02' + 'ab'.repeat(32),
                amount: '1000'
            });
            await flushPromises();

            expect(sendKeysend).toHaveBeenCalled();
            expect(store.error).toBe(false);
            expect(store.status).toBe('SUCCEEDED');
            expect(store.payment_preimage).toBe(OTHER_PREIMAGE);
        }
    );

    it('checks a keysend preimage on embedded LND, which uses the one it sent', async () => {
        sendKeysend.mockResolvedValue({
            // embedded LND reports the numeric enum: 2 is SUCCEEDED
            status: 2,
            payment_preimage: OTHER_PREIMAGE
        });

        const store = newStore('embedded-lnd');
        store.sendPayment({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
        await flushPromises();

        expect(sendKeysend).toHaveBeenCalled();
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(
            'stores.TransactionsStore.preimageMismatch'
        );
    });

    it('checks a preimage returned by payment tracking', async () => {
        payLightningInvoice.mockRejectedValue(new Error('connection closed'));
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: OTHER_PREIMAGE
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flushPromises();
        await flushPromises();

        expect(store.paymentInFlight).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(
            'stores.TransactionsStore.preimageMismatch'
        );
    });

    it('accepts a matching preimage in base64', () => {
        const store = newStore('lnd');

        const outcome = store.getPaymentOutcome(
            {
                status: 'SUCCEEDED',
                payment_preimage: Buffer.from(PREIMAGE, 'hex').toString(
                    'base64'
                )
            },
            HASH
        );

        expect(outcome.error).toBeUndefined();
    });

    it('leaves the preimage out of a mismatched outcome', () => {
        const store = newStore('lnd');

        const outcome = store.getPaymentOutcome(
            {
                status: 'SUCCEEDED',
                payment_hash: HASH,
                payment_preimage: OTHER_PREIMAGE,
                fee_sat: '3'
            },
            HASH.toUpperCase()
        );

        expect(outcome.error).toBe(true);
        expect(outcome.preimageMismatch).toBe(true);
        expect(outcome).not.toHaveProperty('payment_preimage');
        expect(outcome.payment_hash).toBe(HASH);
        expect(outcome.payment_fee).toBe('3');
        expect(outcome.status).toBe('SUCCEEDED');
    });

    it('reports the expected hash, not one derived from the wrong preimage', () => {
        const store = newStore('lnd');

        // no payment_hash in the result, so Payment derives one from the
        // preimage the node returned
        const outcome = store.getPaymentOutcome(
            { status: 'SUCCEEDED', payment_preimage: OTHER_PREIMAGE },
            HASH.toUpperCase()
        );

        expect(outcome.preimageMismatch).toBe(true);
        expect(outcome.payment_hash).toBe(HASH);
    });

    it('does not flag a matching preimage as a mismatch', () => {
        const store = newStore('lnd');

        const outcome = store.getPaymentOutcome(
            { status: 'SUCCEEDED', payment_preimage: PREIMAGE },
            HASH
        );

        expect(outcome.preimageMismatch).toBeUndefined();
        expect(outcome.payment_preimage).toBe(PREIMAGE);
    });

    it('leaves an outcome alone when no hash is expected or no preimage was returned', () => {
        const store = newStore('lnd');

        expect(
            store.getPaymentOutcome({
                status: 'SUCCEEDED',
                payment_preimage: OTHER_PREIMAGE
            }).error
        ).toBeUndefined();
        expect(
            store.getPaymentOutcome({ status: 'SUCCEEDED' }, HASH).error
        ).toBeUndefined();
    });

    it('keeps the failure reason of a failed payment', () => {
        const store = newStore('lnd');

        const outcome = store.getPaymentOutcome(
            {
                status: 'FAILED',
                failure_reason: 'FAILURE_REASON_NO_ROUTE',
                payment_preimage: OTHER_PREIMAGE
            },
            HASH
        );

        expect(outcome.error).toBe(true);
        expect(outcome.error_msg).toBeUndefined();
        expect(outcome.payment_error).toBeTruthy();
    });
});

describe('TransactionsStore.getPaymentOutcome', () => {
    it('derives a successful outcome without writing to the store', () => {
        const store = newStore('lnd');

        const outcome = store.getPaymentOutcome({
            payment_hash: 'ab'.repeat(32),
            payment_preimage: 'cd'.repeat(32),
            fee_sat: '3',
            status: 'SUCCEEDED'
        });

        expect(outcome).toEqual(
            expect.objectContaining({
                payment_hash: 'ab'.repeat(32),
                payment_preimage: 'cd'.repeat(32),
                payment_fee: '3',
                isIncomplete: false,
                status: 'SUCCEEDED'
            })
        );
        expect(outcome.error).toBeUndefined();
        expect(store.payment_hash).toBeUndefined();
        expect(store.payment_preimage).toBeUndefined();
        expect(store.status).toBeUndefined();
    });

    it('marks a failed payment as an error', () => {
        const store = newStore('lnd');

        const outcome = store.getPaymentOutcome({
            payment_hash: 'ab'.repeat(32),
            status: 'FAILED',
            failure_reason: 'FAILURE_REASON_NO_ROUTE'
        });

        expect(outcome.error).toBe(true);
        expect(outcome.payment_error).toBeTruthy();
        expect(outcome.status).toBe('FAILED');
        expect(store.error).toBe(false);
    });

    it('reports an LndHub error message', () => {
        const store = newStore('lndhub');

        const outcome = store.getPaymentOutcome({
            error: true,
            message: 'not enough balance'
        });

        expect(outcome.error).toBe(true);
        expect(outcome.error_msg).toBe('not enough balance');
        expect(outcome.status).toBeUndefined();
    });

    it('does not mark a CLN timed-out payment as complete', () => {
        const store = newStore('cln-rest');

        // CLNRest.payWithTimeout's timed-out shape
        const outcome = store.getPaymentOutcome({
            payment_error: 'views.SendingLightning.paymentTimedOut'
        });

        expect(outcome.error).toBe(true);
        expect(outcome.payment_error).toBeTruthy();
        expect(outcome.status).not.toBe('complete');
    });

    it('does not mark an LndHub timed-out payment as complete', () => {
        const store = newStore('lndhub');

        // LndHub.payLightningInvoice's timed-out shape
        const outcome = store.getPaymentOutcome({
            payment_error: 'views.SendingLightning.paymentTimedOut'
        });

        expect(outcome.error).toBe(true);
        expect(outcome.status).not.toBe('complete');
    });

    it("keeps the backend's status on an errored payment", () => {
        const store = newStore('cln-rest');

        const outcome = store.getPaymentOutcome({
            payment_error: 'route not found',
            status: 'failed'
        });

        expect(outcome.error).toBe(true);
        expect(outcome.status).toBe('failed');
    });

    it("keeps embedded LND's numeric status on a failed payment", () => {
        const store = newStore('embedded-lnd');

        const outcome = store.getPaymentOutcome({
            payment_hash: 'ab'.repeat(32),
            status: lnrpc.Payment.PaymentStatus.FAILED,
            failure_reason: lnrpc.PaymentFailureReason.FAILURE_REASON_NO_ROUTE
        });

        expect(outcome.error).toBe(true);
        expect(outcome.payment_error).toBeTruthy();
        expect(outcome.status).toBe(lnrpc.Payment.PaymentStatus.FAILED);
    });

    it('does not mark an embedded LND payment error without a status as complete', () => {
        const store = newStore('embedded-lnd');

        const outcome = store.getPaymentOutcome({
            payment_error: 'views.SendingLightning.paymentTimedOut'
        });

        expect(outcome.error).toBe(true);
        expect(outcome.payment_error).toBeTruthy();
        expect(outcome.status).toBeUndefined();
    });

    it('marks a successful payment without a status as complete', () => {
        const store = newStore('lndhub');

        const outcome = store.getPaymentOutcome({
            payment_hash: 'ab'.repeat(32),
            payment_preimage: 'cd'.repeat(32)
        });

        expect(outcome.error).toBeUndefined();
        expect(outcome.status).toBe('complete');
    });

    it('does not show a timed-out CLN keysend as both failed and complete', async () => {
        jest.useFakeTimers();
        try {
            (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(
                false
            );
            sendKeysend.mockResolvedValueOnce({
                payment_error: 'views.SendingLightning.paymentTimedOut'
            });

            const store = newStore('cln-rest');
            store.sendPayment({ pubkey: '02'.repeat(33), amount: '1000' });
            await jest.advanceTimersByTimeAsync(0);

            expect(store.loading).toBe(false);
            expect(store.error).toBe(true);
            expect(store.status).not.toBe('complete');
        } finally {
            (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(
                true
            );
            jest.useRealTimers();
        }
    });
});

describe('TransactionsStore.sendPaymentSilently', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        payLightningInvoice.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("leaves the state of the user's own payment alone", async () => {
        const userPayment = deferred();
        payLightningInvoice.mockReturnValueOnce(userPayment.promise);
        payLightningInvoice.mockResolvedValueOnce({
            payment_hash: 'ab'.repeat(32),
            payment_preimage: 'cd'.repeat(32),
            fee_sat: '3',
            status: 'SUCCEEDED'
        });

        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbcrt1user' });

        const result = await store.sendPaymentSilently({
            payment_request: 'lnbcrt1service',
            amount: '7000'
        });

        expect(payLightningInvoice).toHaveBeenLastCalledWith(
            expect.objectContaining({
                payment_request: 'lnbcrt1service',
                amt: 7000
            })
        );
        expect(store.getPaymentOutcome(result).payment_preimage).toBe(
            'cd'.repeat(32)
        );
        expect(store.loading).toBe(true);
        expect(store.paymentInFlight).toBe(true);
        expect(store.payment_hash).toBeNull();
        expect(store.payment_preimage).toBeNull();
        expect(store.status).toBeNull();
    });

    it('refuses an amount that is not a whole number of sats', async () => {
        const store = newStore('lnd');

        await expect(
            store.sendPaymentSilently({
                payment_request: 'lnbcrt1service',
                amount: '7000.5'
            })
        ).rejects.toThrow('stores.TransactionsStore.wholeSats');
        expect(payLightningInvoice).not.toHaveBeenCalled();
    });

    it.each([
        [0, 0],
        [400, 400],
        [undefined, 100]
    ])('sends fee_limit_sat %p as %p', async (feeLimitSat, expected) => {
        isLNDBased.mockReturnValue(true);
        payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
        const store = newStore('lnd');

        await store.sendPaymentSilently({
            payment_request: 'lnbcrt1service',
            fee_limit_sat: feeLimitSat
        });

        expect(payLightningInvoice).toHaveBeenLastCalledWith(
            expect.objectContaining({ fee_limit_sat: expected })
        );
    });
});

describe('TransactionsStore late results for an earlier payment', () => {
    const PREIMAGE2 = '33'.repeat(32);
    const HASH2 = createHash('sha256')
        .update(Buffer.from(PREIMAGE2, 'hex'))
        .digest('hex');
    const route2 = { total_amt: 2000, hops: [] };

    beforeEach(() => {
        jest.useFakeTimers();
        jest.clearAllMocks();
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        (BackendUtils.isLNDBased as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    // the first payment's send request never answers (e.g. embedded LND
    // paying a hold invoice), and something clears the guard without
    // the user releasing it
    const clearPaths: Array<
        [string, (store: TransactionsStore) => Promise<void>]
    > = [
        [
            'the backstop clears the guard',
            async () => {
                (
                    BackendUtils.supportsPaymentLookup as jest.Mock
                ).mockReturnValue(false);
                await jest.advanceTimersByTimeAsync((60 + 60) * 1000);
            }
        ],
        [
            'tracking stops at the ceiling',
            async () => {
                (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
                    status: 'IN_FLIGHT',
                    payment_hash: HASH
                });
                await jest.advanceTimersByTimeAsync(
                    (60 + 60) * 1000 +
                        PAYMENT_TRACK_MAX_MS +
                        PAYMENT_TRACK_POLL_MS
                );
            }
        ],
        [
            'reset() runs',
            async (store) => {
                store.reset();
            }
        ]
    ];

    const lateOutcomes: Array<[string, any]> = [
        [
            'SUCCEEDED',
            {
                status: 'SUCCEEDED',
                payment_hash: HASH,
                payment_preimage: PREIMAGE,
                payment_route: { total_amt: 1000, hops: [] }
            }
        ],
        [
            'FAILED',
            {
                status: 'FAILED',
                payment_hash: HASH,
                failure_reason: 'FAILURE_REASON_TIMEOUT'
            }
        ]
    ];

    const startFirst = async (
        store: TransactionsStore,
        clear: (store: TransactionsStore) => Promise<void>
    ) => {
        const first = deferred();
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            first.promise
        );
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.paymentInFlight).toBe(true);
        await clear(store);
        expect(store.paymentInFlight).toBe(false);
        return first;
    };

    const startSecond = (store: TransactionsStore) => {
        const Bolt11Utils = require('../utils/Bolt11Utils').default;
        (Bolt11Utils.decode as jest.Mock).mockReturnValueOnce({
            payment_hash: HASH2
        });
        const second = deferred();
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            second.promise
        );
        store.sendPayment({ payment_request: 'lnbc1other' });
        expect(BackendUtils.payLightningInvoice).toHaveBeenCalledTimes(2);
        return second;
    };

    describe.each(clearPaths)('after %s', (_, clear) => {
        it.each(lateOutcomes)(
            "doesn't let a late %s overwrite the next payment's success",
            async (_status, late) => {
                const store = newStore('lnd');
                const first = await startFirst(store, clear);

                const second = startSecond(store);
                second.resolve({
                    status: 'SUCCEEDED',
                    payment_hash: HASH2,
                    payment_preimage: PREIMAGE2,
                    payment_route: route2
                });
                await flush();
                expect(store.status).toBe('SUCCEEDED');

                first.resolve(late);
                await flush();
                expect(store.status).toBe('SUCCEEDED');
                expect(store.payment_route).toEqual(route2);
                expect(store.payment_preimage).toBe(PREIMAGE2);
                expect(store.payment_hash).toBe(HASH2);
                expect(store.error).toBe(false);
                expect(store.payment_error).toBeNull();
                expect(store.loading).toBe(false);
            }
        );

        it.each(lateOutcomes)(
            "doesn't let a late %s settle the next payment while it is pending",
            async (_status, late) => {
                const store = newStore('lnd');
                const first = await startFirst(store, clear);

                startSecond(store);
                await flush();
                expect(store.loading).toBe(true);

                first.resolve(late);
                await flush();
                expect(store.status).toBeNull();
                expect(store.payment_route).toBeNull();
                expect(store.payment_preimage).toBeNull();
                expect(store.error).toBe(false);
                expect(store.loading).toBe(true);
                expect(store.paymentInFlight).toBe(true);
            }
        );

        it("doesn't let a late rejection overwrite the next payment's success", async () => {
            const store = newStore('lnd');
            const first = await startFirst(store, clear);

            const second = startSecond(store);
            second.resolve({
                status: 'SUCCEEDED',
                payment_hash: HASH2,
                payment_preimage: PREIMAGE2,
                payment_route: route2
            });
            await flush();

            first.reject(new Error('stream closed'));
            await flush();
            expect(store.status).toBe('SUCCEEDED');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBeNull();
            expect(store.loading).toBe(false);
        });
    });

    it('clears loading when the next payment is released while one from before reset() is still open', async () => {
        const store = newStore('lnd');
        const first = await startFirst(store, clearPaths[2][1]);

        // the next payment's send request never answers either, and the
        // node reports it in flight, so the user can release it
        const Bolt11Utils = require('../utils/Bolt11Utils').default;
        (Bolt11Utils.decode as jest.Mock).mockReturnValueOnce({
            payment_hash: HASH2
        });
        (BackendUtils.payLightningInvoice as jest.Mock).mockReturnValueOnce(
            new Promise(() => {})
        );
        (BackendUtils.lookupPayment as jest.Mock).mockResolvedValue({
            status: 'IN_FLIGHT',
            payment_hash: HASH2
        });
        store.sendPayment({ payment_request: 'lnbc1other' });
        await jest.advanceTimersByTimeAsync((60 + 60) * 1000);
        expect(store.paymentInFlightConfirmed).toBe(true);

        expect(store.releasePaymentInFlight()).toBe(true);
        expect(store.loading).toBe(false);
        const status = store.status;

        first.resolve(lateOutcomes[0][1]);
        await flush();
        expect(store.loading).toBe(false);
        expect(store.status).toBe(status);
        expect(store.payment_preimage).toBeNull();
    });

    it('still applies a late result when no newer payment was sent', async () => {
        const store = newStore('lnd');
        const first = await startFirst(store, clearPaths[0][1]);

        first.resolve(lateOutcomes[0][1]);
        await flush();
        expect(store.status).toBe('SUCCEEDED');
        expect(store.payment_preimage).toBe(PREIMAGE);
    });

    // reset() replaces the latest payment with none, so its result is
    // dropped even if no newer payment was sent
    it.each(lateOutcomes)(
        'drops a late %s for a payment sent before reset() when no payment followed',
        async (_status, late) => {
            const store = newStore('lnd');
            const first = await startFirst(store, clearPaths[2][1]);

            first.resolve(late);
            await flush();
            expect(store.status).toBeNull();
            expect(store.payment_route).toBeNull();
            expect(store.payment_preimage).toBeNull();
            expect(store.payment_hash).toBeNull();
            expect(store.error).toBe(false);
            expect(store.payment_error).toBeNull();
            expect(store.loading).toBe(false);
        }
    );

    it('drops a late rejection for a payment sent before reset() when no payment followed', async () => {
        const store = newStore('lnd');
        const first = await startFirst(store, clearPaths[2][1]);

        first.reject(new Error('stream closed'));
        await flush();
        expect(store.error).toBe(false);
        expect(store.error_msg).toBeNull();
        expect(store.loading).toBe(false);
    });

    it("doesn't show the previous payment's note while a payment is in transit", async () => {
        (BackendUtils.payLightningInvoice as jest.Mock).mockResolvedValueOnce({
            status: 'SUCCEEDED',
            payment_hash: HASH,
            payment_preimage: PREIMAGE
        });
        const store = newStore('lnd');
        store.sendPayment({ payment_request: 'lnbc1fake' });
        await flush();
        expect(store.noteKey).toBeTruthy();

        startSecond(store);
        await flush();
        expect(store.noteKey).toBeFalsy();
    });
});

describe('TransactionsStore.sendPayment held back by the graph sync prompt', () => {
    const checkGraphSync = checkGraphSyncBeforePayment as jest.Mock;

    // a store whose last payment succeeded and whose next one is held back
    const storeWithHeldPayment = async () => {
        payLightningInvoice.mockResolvedValueOnce({
            payment_hash: HASH,
            payment_preimage: 'cd'.repeat(32),
            payment_route: { total_fees: '1' },
            status: 'SUCCEEDED'
        });
        const store = newStore('embedded-lnd');
        store.sendPayment({ payment_request: 'lnbc1first' });
        await flushPromises();
        expect(store.status).toBe('SUCCEEDED');
        expect(store.payment_route).toEqual({ total_fees: '1' });
        expect(store.paymentInFlight).toBe(false);

        checkGraphSync.mockImplementationOnce(
            (_settings, _implementation, paymentData, transactionsStore) => {
                transactionsStore.pendingPaymentData = paymentData;
                transactionsStore.showGraphSyncPrompt = true;
                return false;
            }
        );
        store.sendPayment({ payment_request: 'lnbc1second' });
        return store;
    };

    beforeEach(() => {
        jest.useFakeTimers();
        payLightningInvoice.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it("clears the previous payment's outcome while the prompt is open", async () => {
        const store = await storeWithHeldPayment();

        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(store.showGraphSyncPrompt).toBe(true);
        expect(store.loading).toBe(true);
        expect(store.error).toBe(false);
        expect(store.status).toBeNull();
        expect(store.payment_hash).toBeNull();
        expect(store.payment_preimage).toBeNull();
        expect(store.payment_route).toBeNull();
    });

    it('drops the payment and reports it as not sent when the prompt is dismissed', async () => {
        const store = await storeWithHeldPayment();
        store.hideGraphSyncPrompt();

        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(store.showGraphSyncPrompt).toBe(false);
        expect(store.pendingPaymentData).toBeNull();
        expect(store.loading).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('views.GraphSyncPrompt.paymentNotSent');
        expect(store.status).toBeNull();

        // nothing is left to dispatch
        store.proceedWithPayment();
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
    });

    it("doesn't show the previous payment's tracking-stopped warning when the prompt is dismissed", async () => {
        const store = await storeWithHeldPayment();
        store.hideGraphSyncPrompt();
        // the warning belongs to the previous payment; set it the way
        // markTrackingStopped leaves it, then hold back the next payment
        store.paymentOutcomeUnverified = true;
        checkGraphSync.mockImplementationOnce(
            (_settings, _implementation, paymentData, transactionsStore) => {
                transactionsStore.pendingPaymentData = paymentData;
                transactionsStore.showGraphSyncPrompt = true;
                return false;
            }
        );
        store.sendPayment({ payment_request: 'lnbc1third' });
        expect(store.paymentOutcomeUnverified).toBe(false);

        store.hideGraphSyncPrompt();
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(store.error_msg).toBe('views.GraphSyncPrompt.paymentNotSent');
        expect(store.paymentOutcomeUnverified).toBe(false);
    });

    it('dispatches the payment when the prompt is answered', async () => {
        const store = await storeWithHeldPayment();
        payLightningInvoice.mockReturnValue(deferred().promise);
        store.proceedWithPayment();

        expect(payLightningInvoice).toHaveBeenCalledTimes(2);
        expect(payLightningInvoice).toHaveBeenLastCalledWith(
            expect.objectContaining({ payment_request: 'lnbc1second' })
        );
        expect(store.showGraphSyncPrompt).toBe(false);
        expect(store.pendingPaymentData).toBeNull();

        // the modal's onClosed fires once it has animated out
        store.hideGraphSyncPrompt();
        expect(store.loading).toBe(true);
        expect(store.error).toBe(false);
    });
});

describe('TransactionsStore payment sequence', () => {
    const { checkGraphSyncBeforePayment } = jest.requireMock(
        '../utils/GraphSyncUtils'
    );

    // what checkGraphSyncBeforePayment does when the graph sync prompt
    // holds the payment back
    const deferToGraphSyncPrompt = () =>
        checkGraphSyncBeforePayment.mockImplementationOnce(
            (_settings: any, _impl: any, paymentData: any, store: any) => {
                store.pendingPaymentData = paymentData;
                store.showGraphSyncPrompt = true;
                return false;
            }
        );

    beforeEach(() => {
        jest.useFakeTimers();
        payLightningInvoice.mockReset();
        payLightningInvoice.mockReturnValue(deferred().promise);
        checkGraphSyncBeforePayment.mockReset();
        checkGraphSyncBeforePayment.mockReturnValue(true);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('returns the sequence of a dispatched payment', () => {
        const store = newStore();

        const seq = store.sendPayment({ payment_request: 'lnbc1' });

        expect(typeof seq).toBe('number');
        expect(store.lastPaymentSequence).toBe(seq);
    });

    it('returns null for a payment dropped while another is in flight', () => {
        const store = newStore();
        const first = store.sendPayment({ payment_request: 'lnbc1' });

        const second = store.sendPayment({ payment_request: 'lnbc2' });

        expect(second).toBeNull();
        expect(store.lastPaymentSequence).toBe(first);
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
    });

    it('dispatches a payment held by the graph sync prompt under the sequence it reserved', () => {
        const store = newStore();
        deferToGraphSyncPrompt();

        const seq = store.sendPayment({ payment_request: 'lnbc1' });
        expect(typeof seq).toBe('number');
        expect(payLightningInvoice).not.toHaveBeenCalled();

        store.proceedWithPayment();

        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(store.lastPaymentSequence).toBe(seq);
        expect(store.pendingPaymentData).toBeNull();
    });

    it('releases a held payment before hiding the prompt, so the prompt does not treat it as abandoned', () => {
        const store = newStore();
        deferToGraphSyncPrompt();
        const seq = store.sendPayment({ payment_request: 'lnbc1' });

        // a hideGraphSyncPrompt that reports a still-held payment as not
        // sent when the prompt closes
        let heldWhenHidden: any = 'not called';
        jest.spyOn(store, 'hideGraphSyncPrompt').mockImplementation(() => {
            heldWhenHidden = store.pendingPaymentData;
            store.showGraphSyncPrompt = false;
            if (store.pendingPaymentData) {
                store.pendingPaymentData = null;
                store.error = true;
                store.error_msg = 'views.GraphSyncPrompt.paymentNotSent';
            }
        });

        store.proceedWithPayment();

        expect(heldWhenHidden).toBeNull();
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(payLightningInvoice).toHaveBeenCalledWith(
            expect.objectContaining({ payment_request: 'lnbc1' })
        );
        expect(store.lastPaymentSequence).toBe(seq);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBeNull();
        expect(store.loading).toBe(true);
    });

    it('does not give an abandoned held payment sequence to the next payment', () => {
        const store = newStore();
        deferToGraphSyncPrompt();
        const abandoned = store.sendPayment({ payment_request: 'lnbc1' });

        // the prompt is dismissed without sending
        store.hideGraphSyncPrompt();
        expect(store.pendingPaymentData).toBeNull();
        store.proceedWithPayment();
        expect(payLightningInvoice).not.toHaveBeenCalled();

        const next = store.sendPayment({ payment_request: 'lnbc2' });

        expect(typeof abandoned).toBe('number');
        expect(next).not.toBe(abandoned);
        expect(store.lastPaymentSequence).toBe(next);
    });

    it('does not dispatch a held payment that a later held payment replaced', () => {
        const store = newStore();
        deferToGraphSyncPrompt();
        const replaced = store.sendPayment({ payment_request: 'lnbc1' });
        deferToGraphSyncPrompt();
        const held = store.sendPayment({ payment_request: 'lnbc2' });

        store.proceedWithPayment();

        expect(held).not.toBe(replaced);
        expect(store.lastPaymentSequence).toBe(held);
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(payLightningInvoice).toHaveBeenCalledWith(
            expect.objectContaining({ payment_request: 'lnbc2' })
        );
    });
});

describe('TransactionsStore result of an earlier payment', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        payLightningInvoice.mockReset();
        // CLN has no lookupPayment, so the backstop frees the guard
        // without tracking the payment
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(
            false
        );
    });

    afterEach(() => {
        (BackendUtils.supportsPaymentLookup as jest.Mock).mockReturnValue(true);
        jest.useRealTimers();
    });

    // sends a payment whose request stays open past its backstop (e.g. a
    // hold invoice), then the next payment once the backstop frees the guard
    const sendNextPastBackstop = (store: TransactionsStore) => {
        const first = deferred();
        const second = deferred();
        payLightningInvoice
            .mockReturnValueOnce(first.promise)
            .mockReturnValueOnce(second.promise);

        const firstSeq = store.sendPayment({ payment_request: 'lnbc1' });
        // the 60 second payment timeout plus the grace period
        jest.advanceTimersByTime(120_000);
        expect(store.paymentInFlight).toBe(false);

        const secondSeq = store.sendPayment({ payment_request: 'lnbc2' });
        expect(secondSeq).not.toBe(firstSeq);
        expect(store.lastPaymentSequence).toBe(secondSeq);
        return { first, second, secondSeq };
    };

    it("ignores the earlier payment's success when it lands after the next one is sent", async () => {
        const store = newStore('cln-rest');
        const { first, second, secondSeq } = sendNextPastBackstop(store);

        first.resolve({ status: 'complete' });
        await flushPromises();

        // the screen for the second payment must not see a success
        expect(store.status).toBeNull();
        expect(store.error).toBe(false);
        expect(store.loading).toBe(true);
        expect(store.paymentInFlight).toBe(true);
        expect(store.lastPaymentSequence).toBe(secondSeq);

        second.resolve({ status: 'complete' });
        await flushPromises();

        expect(store.status).toBe('complete');
        expect(store.loading).toBe(false);
        expect(store.paymentInFlight).toBe(false);
    });

    it("ignores the earlier payment's error when it lands after the next one is sent", async () => {
        const store = newStore('cln-rest');
        const { first, second } = sendNextPastBackstop(store);

        first.reject(new Error('payment timed out'));
        await flushPromises();

        expect(store.error).toBe(false);
        expect(store.error_msg).toBeNull();
        expect(store.loading).toBe(true);
        expect(store.paymentInFlight).toBe(true);

        second.reject(new Error('no route'));
        await flushPromises();

        expect(store.error).toBe(true);
        expect(store.loading).toBe(false);
        expect(store.paymentInFlight).toBe(false);
    });

    it('keeps naming the dispatched payment while the next one is held by the graph sync prompt', async () => {
        const store = newStore('cln-rest');
        const first = deferred();
        payLightningInvoice.mockReturnValueOnce(first.promise);

        const dispatched = store.sendPayment({ payment_request: 'lnbc1' });
        jest.advanceTimersByTime(120_000);
        expect(store.paymentInFlight).toBe(false);

        (checkGraphSyncBeforePayment as jest.Mock).mockImplementationOnce(
            (_settings: any, _impl: any, paymentData: any, s: any) => {
                s.pendingPaymentData = paymentData;
                s.showGraphSyncPrompt = true;
                return false;
            }
        );
        const held = store.sendPayment({ payment_request: 'lnbc2' });
        expect(held).not.toBe(dispatched);
        expect(payLightningInvoice).toHaveBeenCalledTimes(1);

        first.resolve({ status: 'complete' });
        await flushPromises();

        // the success is the dispatched payment's: its screen donates and
        // the held payment's screen does not
        expect(store.status).toBe('complete');
        expect(store.lastPaymentSequence).toBe(dispatched);
    });
});
