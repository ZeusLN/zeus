// Import-time scaffolding for the native modules EmbeddedLND.ts and its LND
// base class pull in. listPeers only touches lndMobile.index.listPeers;
// closeChannel and openChannelStream only use the injected stream call, the
// stream decoder and the event emitter mocked below; getTransactions and
// sendCoins only the injected onchain calls.
const mockTrackPaymentV2 = jest.fn();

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

const mockCloseChannel = jest.fn();
const mockSendPaymentV2Sync = jest.fn();
const mockSendKeysendPaymentV2 = jest.fn();
const mockListPayments = jest.fn();
const mockGetTransactions = jest.fn();
const mockGetInfo = jest.fn();
const mockAddInvoice = jest.fn();
const mockSendCoins = jest.fn();
const mockOpenChannel = jest.fn();
const mockAbandonChannel = jest.fn();
const mockFundingStateStep = jest.fn();
const mockQueryRoutes = jest.fn();
const mockSignMessageNodePubkey = jest.fn();
const mockVerifyMessageNodePubkey = jest.fn();
const mockPublishTransaction = jest.fn();
const mockCreateOffer = jest.fn();
const mockListOffers = jest.fn();
const mockDisableOffer = jest.fn();
const mockEnableOffer = jest.fn();
const mockDecodeOffer = jest.fn();
jest.mock('../lndmobile/LndMobileInjection', () => ({
    __esModule: true,
    default: {
        index: {
            listPeers: jest.fn(),
            fundingStateStep: (...args: any[]) => mockFundingStateStep(...args),
            queryRoutes: (...args: any[]) => mockQueryRoutes(...args),
            getInfo: (...args: any[]) => mockGetInfo(...args),
            addInvoice: (...args: any[]) => mockAddInvoice(...args),
            listPayments: (...args: any[]) => mockListPayments(...args),
            trackPaymentV2: (...args: any[]) => mockTrackPaymentV2(...args),
            sendPaymentV2Sync: (...args: any[]) =>
                mockSendPaymentV2Sync(...args),
            sendKeysendPaymentV2: (...args: any[]) =>
                mockSendKeysendPaymentV2(...args),
            createOffer: (...args: any[]) => mockCreateOffer(...args),
            listOffers: (...args: any[]) => mockListOffers(...args),
            disableOffer: (...args: any[]) => mockDisableOffer(...args),
            enableOffer: (...args: any[]) => mockEnableOffer(...args),
            decodeOffer: (...args: any[]) => mockDecodeOffer(...args)
        },
        channel: {
            closeChannel: (...args: any[]) => mockCloseChannel(...args),
            openChannel: (...args: any[]) => mockOpenChannel(...args),
            abandonChannel: (...args: any[]) => mockAbandonChannel(...args),
            // test events carry the decoded update as JSON
            decodeCloseStatusUpdate: (data: string) => JSON.parse(data),
            decodeOpenStatusUpdate: (data: string) => JSON.parse(data)
        },
        wallet: {
            signMessageNodePubkey: (...args: any[]) =>
                mockSignMessageNodePubkey(...args),
            verifyMessageNodePubkey: (...args: any[]) =>
                mockVerifyMessageNodePubkey(...args),
            publishTransaction: (...args: any[]) =>
                mockPublishTransaction(...args)
        },
        onchain: {
            getTransactions: (...args: any[]) => mockGetTransactions(...args),
            sendCoins: (...args: any[]) => mockSendCoins(...args)
        },
        wtclient: {}
    }
}));
jest.mock('../lndmobile/onchain', () => ({
    decodeSubscribeTransactionsResult: jest.fn()
}));
jest.mock('../lndmobile/wallet', () => ({
    signMessageWithAddr: jest.fn(),
    verifyMessageWithAddr: jest.fn()
}));

const mockListeners: Array<{
    name: string;
    handler: (event: any) => void;
    removed: boolean;
}> = [];
jest.mock('../utils/LndMobileUtils', () => ({
    LndMobileEventEmitter: {
        addListener: (name: string, handler: (event: any) => void) => {
            const listener = { name, handler, removed: false };
            mockListeners.push(listener);
            return {
                remove: () => {
                    listener.removed = true;
                }
            };
        }
    },
    // reduced to the two outcomes the stream handlers distinguish: end of stream
    // and an error
    checkLndStreamErrorResponse: (_name: string, event: any) => {
        if (!event.error_code) return null;
        return event.error_desc === 'EOF' ? 'EOF' : new Error(event.error_desc);
    }
}));

import Long from 'long';
import lndMobile from '../lndmobile/LndMobileInjection';
import { lnrpc } from '../proto/lightning';
import EmbeddedLND from './EmbeddedLND';
import Base64Utils from '../utils/Base64Utils';
import { LNURLAUTH_CANONICAL_PHRASE } from '../utils/LnurlAuthUtils';
import Peer from '../models/Peer';
import {
    isNodeResponse,
    isPaymentRefusedAsDuplicate
} from '../utils/PaymentLookupUtils';

const PUBKEY =
    '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

// Round-trip through the generated codec so the peer looks exactly like
// what lndmobile/utils.ts sendCommand returns: a decoded message whose
// int64 fields are Long instances.
const decodedListPeers = (peer: lnrpc.IPeer) =>
    lnrpc.ListPeersResponse.decode(
        lnrpc.ListPeersResponse.encode(
            lnrpc.ListPeersResponse.create({ peers: [peer] })
        ).finish()
    );

describe('EmbeddedLND.createInvoice', () => {
    const HASH_HEX = 'ab'.repeat(32);

    beforeEach(() => {
        mockAddInvoice.mockReset().mockResolvedValue({});
    });

    it('passes the description hash to the node', async () => {
        await new EmbeddedLND().createInvoice({
            memo: 'zap',
            value: '21',
            expiry_seconds: 3600,
            description_hash: HASH_HEX
        });

        expect(mockAddInvoice.mock.calls[0][0]).toMatchObject({
            memo: 'zap',
            description_hash: HASH_HEX
        });
    });

    it('passes no description hash when there is none', async () => {
        await new EmbeddedLND().createInvoice({ memo: 'plain', value: '21' });

        expect(
            mockAddInvoice.mock.calls[0][0].description_hash
        ).toBeUndefined();
    });

    it('supports description hash invoices', () => {
        expect(new EmbeddedLND().supportsDescriptionHashInvoices()).toBe(true);
        expect(new EmbeddedLND().supportsDescriptionHashOnlyInvoices()).toBe(
            true
        );
    });
});

describe('EmbeddedLND.listPeers', () => {
    const embeddedLnd = new EmbeddedLND();
    const listPeersMock = jest.mocked(lndMobile.index.listPeers);

    afterEach(() => listPeersMock.mockReset());

    it('reads sat_sent and sat_recv from a decoded protobuf response', async () => {
        const response = decodedListPeers({
            pub_key: PUBKEY,
            address: '127.0.0.1:9735',
            bytes_sent: Long.fromNumber(1000, true),
            bytes_recv: Long.fromNumber(2000, true),
            sat_sent: Long.fromNumber(12345),
            sat_recv: Long.fromNumber(67890),
            ping_time: Long.fromNumber(150),
            flap_count: 3
        });
        expect(Long.isLong(response.peers[0].sat_sent)).toBe(true);
        listPeersMock.mockResolvedValue(response);

        const [peer] = await embeddedLnd.listPeers();

        expect(peer.sat_sent).toBe('12345');
        expect(peer.sat_recv).toBe('67890');
        expect(peer.bytes_sent).toBe('1000');
        expect(peer.bytes_recv).toBe('2000');
        expect(peer.ping_time).toBe('150');
        expect(peer.pub_key).toBe(PUBKEY);
        expect(peer.flap_count).toBe(3);

        const model = new Peer(peer);
        expect(model.sats_sent).toBe('12345');
        expect(model.sats_recv).toBe('67890');
    });

    it('reads sat_sent and sat_recv given as plain numbers or strings', async () => {
        listPeersMock.mockResolvedValue({
            peers: [{ pub_key: PUBKEY, sat_sent: 500, sat_recv: '700' }]
        } as any);

        const [peer] = await embeddedLnd.listPeers();

        expect(peer.sat_sent).toBe('500');
        expect(peer.sat_recv).toBe('700');
    });

    it('defaults sat_sent and sat_recv to "0" when absent', async () => {
        listPeersMock.mockResolvedValue({
            peers: [{ pub_key: PUBKEY }]
        } as any);

        const [peer] = await embeddedLnd.listPeers();

        expect(peer.sat_sent).toBe('0');
        expect(peer.sat_recv).toBe('0');
    });
});

describe('EmbeddedLND.getTransactions', () => {
    const embeddedLnd = new EmbeddedLND();

    // what sendCommand returns: a decoded message with snake_case fields
    const decodedTransactions = (transactions: lnrpc.ITransaction[]) =>
        lnrpc.TransactionDetails.decode(
            lnrpc.TransactionDetails.encode(
                lnrpc.TransactionDetails.create({ transactions })
            ).finish()
        );

    afterEach(() => {
        mockGetTransactions.mockReset();
        mockGetInfo.mockReset();
    });

    it('requests the newest mined page, then the unconfirmed ones when it is full', async () => {
        mockGetTransactions.mockImplementation(async (request: any) =>
            request.end_height === 1
                ? decodedTransactions([
                      { tx_hash: 'tx2', num_confirmations: 1 },
                      { tx_hash: 'tx1', num_confirmations: 2 }
                  ])
                : decodedTransactions([
                      { tx_hash: 'tx2', num_confirmations: 0 },
                      { tx_hash: 'pending0', num_confirmations: 0 }
                  ])
        );

        const { transactions } = await embeddedLnd.getTransactions({
            max_transactions: 2
        });

        expect(mockGetTransactions.mock.calls.map(([r]) => r)).toEqual([
            { start_height: -1, end_height: 1, max_transactions: 2 },
            { start_height: -1, end_height: -1, max_transactions: 0 }
        ]);
        expect(
            transactions.map((tx: any) => [tx.tx_hash, tx.num_confirmations])
        ).toEqual([
            ['tx2', 0],
            ['pending0', 0]
        ]);
    });

    it('reads the recent blocks forwards, then older ones backwards, when the newest page has no mined ones', async () => {
        mockGetInfo.mockResolvedValue({ block_height: 900_000 });
        mockGetTransactions.mockImplementation(async (request: any) =>
            request.start_height === -1
                ? decodedTransactions([
                      { tx_hash: 'pending0', num_confirmations: 0 }
                  ])
                : request.max_transactions === 1
                ? decodedTransactions([
                      { tx_hash: 'tx0', num_confirmations: 5000 }
                  ])
                : request.end_height === -1
                ? decodedTransactions([
                      { tx_hash: 'pending0', num_confirmations: 0 },
                      { tx_hash: 'tx1', num_confirmations: 2 }
                  ])
                : decodedTransactions([
                      { tx_hash: 'tx0', num_confirmations: 5000 }
                  ])
        );

        const { transactions } = await embeddedLnd.getTransactions();

        expect(mockGetTransactions.mock.calls.map(([r]) => r)).toEqual([
            { start_height: -1, end_height: 1, max_transactions: 500 },
            { start_height: 0, end_height: -1, max_transactions: 1 },
            { start_height: 895_969, end_height: -1, max_transactions: 0 },
            { start_height: 895_968, end_height: 1, max_transactions: 198 }
        ]);
        expect(transactions.map((tx: any) => tx.tx_hash)).toEqual([
            'pending0',
            'tx1',
            'tx0'
        ]);
    });

    it('passes an explicit range through as one request', async () => {
        mockGetTransactions.mockResolvedValue(decodedTransactions([]));

        await embeddedLnd.getTransactions({ start_height: 100 });

        expect(mockGetTransactions).toHaveBeenCalledTimes(1);
        expect(mockGetTransactions).toHaveBeenCalledWith({
            start_height: 100,
            end_height: undefined,
            max_transactions: 500
        });
    });

    it('returns an empty list for a wallet with no transactions', async () => {
        mockGetInfo.mockResolvedValue({ block_height: 900_000 });
        mockGetTransactions.mockResolvedValue({});

        const { transactions } = await embeddedLnd.getTransactions();

        expect(transactions).toEqual([]);
        // the empty newest page could be lnd on a SQL database, until the
        // oldest transaction shows there is no mined one
        expect(mockGetTransactions.mock.calls.map(([r]) => r)).toEqual([
            { start_height: -1, end_height: 1, max_transactions: 500 },
            { start_height: 0, end_height: -1, max_transactions: 1 }
        ]);
        expect(mockGetInfo).not.toHaveBeenCalled();
    });
});

describe('EmbeddedLND.closeChannel', () => {
    let lnd: EmbeddedLND;

    // the request id the backend passed for its nth close
    const requestIdOf = (n = -1) => mockCloseChannel.mock.calls.at(n)[5];
    // the native module tags each event with its stream's request id; null
    // sends an untagged event, as from a stream started without one
    const emit = (event: any, request_id: string | null = requestIdOf()) =>
        mockListeners
            .filter((l) => l.name === 'CloseChannel' && !l.removed)
            .forEach((l) =>
                l.handler(
                    request_id === null ? event : { ...event, request_id }
                )
            );
    const update = (data: any) => ({ data: JSON.stringify(data) });
    const listening = () =>
        mockListeners.some((l) => l.name === 'CloseChannel' && !l.removed);

    // Tracks the close without awaiting it, so tests can check that it is
    // still waiting
    const track = (close: Promise<any>) => {
        const state: { settled: boolean; error?: any } = { settled: false };
        close.then(
            () => (state.settled = true),
            (error) => {
                state.settled = true;
                state.error = error;
            }
        );
        return state;
    };

    beforeEach(() => {
        jest.clearAllMocks();
        jest.useFakeTimers();
        mockListeners.length = 0;
        lnd = new EmbeddedLND();
        // the native module resolves as soon as the request is handed over
        mockCloseChannel.mockResolvedValue('done');
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('resolves once LND reports the close as pending', async () => {
        const close = track(lnd.closeChannel(['txid', '1', '']));
        await jest.advanceTimersByTimeAsync(0);

        expect(close.settled).toBe(false);

        emit(update({ close_pending: { txid: 'closing-txid' } }));
        await jest.advanceTimersByTimeAsync(0);

        expect(close.settled).toBe(true);
        expect(close.error).toBeUndefined();
        expect(listening()).toBe(false);
    });

    it('passes the fee rate and delivery address for a cooperative close', async () => {
        track(lnd.closeChannel(['txid', '1', '', '10', 'tb1qdelivery']));
        await jest.advanceTimersByTimeAsync(0);

        expect(mockCloseChannel).toHaveBeenCalledWith(
            'txid',
            1,
            false,
            10,
            'tb1qdelivery',
            expect.any(String)
        );
    });

    it('drops the fee rate for a force close', async () => {
        track(lnd.closeChannel(['txid', '1', 'true', '10']));
        await jest.advanceTimersByTimeAsync(0);

        expect(mockCloseChannel).toHaveBeenCalledWith(
            'txid',
            1,
            true,
            undefined,
            undefined,
            expect.any(String)
        );
    });

    it('rejects with the error LND reports on the stream', async () => {
        const close = track(lnd.closeChannel(['txid', '1', '']));
        await jest.advanceTimersByTimeAsync(0);

        emit({
            error_code: 'Error',
            error_desc:
                'unable to gracefully close channel while peer is offline (try force closing it instead): channel link not found'
        });
        await jest.advanceTimersByTimeAsync(0);

        expect(close.error?.message).toContain(
            'unable to gracefully close channel while peer is offline'
        );
        expect(listening()).toBe(false);
    });

    it('keeps waiting on EOF and on chan_close from an earlier close', async () => {
        const close = track(lnd.closeChannel(['txid', '1', '']));
        await jest.advanceTimersByTimeAsync(0);

        emit({ error_code: 'Error', error_desc: 'EOF' });
        emit(update({ chan_close: { closing_txid: 'earlier-close' } }));
        await jest.advanceTimersByTimeAsync(0);

        expect(close.settled).toBe(false);
        expect(listening()).toBe(true);
    });

    it("ignores another close's updates and errors", async () => {
        const first = track(lnd.closeChannel(['txid', '1', '']));
        const second = track(lnd.closeChannel(['txid', '2', '']));
        await jest.advanceTimersByTimeAsync(0);
        const firstId = requestIdOf(0);
        const secondId = requestIdOf(1);
        expect(secondId).not.toEqual(firstId);

        emit({ error_code: 'Error', error_desc: 'peer offline' }, secondId);
        await jest.advanceTimersByTimeAsync(0);

        expect(second.error?.message).toEqual('peer offline');
        expect(first.settled).toBe(false);

        emit(update({ close_pending: { txid: 'other' } }), null);
        await jest.advanceTimersByTimeAsync(0);
        expect(first.settled).toBe(false);

        emit(update({ close_pending: { txid: 'first' } }), firstId);
        await jest.advanceTimersByTimeAsync(0);
        expect(first.settled).toBe(true);
        expect(first.error).toBeUndefined();
    });

    it('rejects and stops listening when the native call fails', async () => {
        mockCloseChannel.mockRejectedValue(new Error('LND not running'));

        const close = track(lnd.closeChannel(['txid', '1', '']));
        await jest.advanceTimersByTimeAsync(0);

        expect(close.error?.message).toEqual('LND not running');
        expect(listening()).toBe(false);
    });

    it('resolves after six seconds without a reply', async () => {
        const close = track(lnd.closeChannel(['txid', '1', '']));

        await jest.advanceTimersByTimeAsync(5_999);
        expect(close.settled).toBe(false);

        await jest.advanceTimersByTimeAsync(1);
        expect(close.settled).toBe(true);
        expect(close.error).toBeUndefined();
        expect(listening()).toBe(false);
    });
});

describe('EmbeddedLND payment rejections', () => {
    // lndmobile rejects with the stream's error, which may be a string
    it('tags a rejected invoice payment as a response from the node', async () => {
        mockSendPaymentV2Sync.mockRejectedValue('invoice expired');

        const error = await new EmbeddedLND()
            .payLightningInvoice({ payment_request: 'lnbc1fake' })
            .catch((e: any) => e);

        expect(error.message).toBe('invoice expired');
        expect(isNodeResponse(error)).toBe(true);
        expect(isPaymentRefusedAsDuplicate(error)).toBe(false);
    });

    it('tags an AlreadyExists rejection as a duplicate refusal', async () => {
        // checkLndStreamErrorResponse carries the natively parsed code name
        const refusal = new Error('invoice is already paid');
        (refusal as any).grpcCode = 'AlreadyExists';
        mockSendPaymentV2Sync.mockRejectedValue(refusal);

        const error = await new EmbeddedLND()
            .payLightningInvoice({ payment_request: 'lnbc1fake' })
            .catch((e: any) => e);

        expect(error.message).toBe('invoice is already paid');
        expect(isPaymentRefusedAsDuplicate(error)).toBe(true);
    });

    it('passes the payment timeout to keysend', async () => {
        mockSendKeysendPaymentV2.mockResolvedValue({ status: 'SUCCEEDED' });

        await new EmbeddedLND().sendKeysend({
            pubkey: PUBKEY,
            amt: 1000,
            timeout_seconds: 30
        });

        expect(mockSendKeysendPaymentV2).toHaveBeenCalledWith(
            expect.objectContaining({ timeout_seconds: 30 })
        );
    });

    it('tags a rejected keysend as a response from the node', async () => {
        mockSendKeysendPaymentV2.mockRejectedValue(
            new Error('insufficient local balance')
        );

        const error = await new EmbeddedLND()
            .sendKeysend({ pubkey: PUBKEY, amt: 1000 })
            .catch((e: any) => e);

        expect(error.message).toBe('insufficient local balance');
        expect(isNodeResponse(error)).toBe(true);
    });
});

describe('EmbeddedLND.lookupPayment', () => {
    const HASH = 'ab'.repeat(32);
    const NOT_FOUND = new Error("payment isn't initiated");

    const fullPage = {
        payments: Array.from({ length: 50 }, (_, i) => ({
            payment_hash: i.toString(16).padStart(64, '0')
        }))
    };

    beforeEach(() => {
        mockTrackPaymentV2.mockReset();
        mockListPayments.mockReset();
    });

    it('resolves the tracked payment without scanning', async () => {
        const payment = { payment_hash: HASH, status: 'IN_FLIGHT' };
        mockTrackPaymentV2.mockResolvedValue(payment);

        await expect(
            new EmbeddedLND().lookupPayment({ payment_hash: HASH })
        ).resolves.toBe(payment);
        expect(mockListPayments).not.toHaveBeenCalled();
    });

    it('passes trackTimeoutMs to the track stream', async () => {
        mockTrackPaymentV2.mockResolvedValue({ payment_hash: HASH });

        await new EmbeddedLND().lookupPayment({
            payment_hash: HASH,
            trackTimeoutMs: 2000
        });
        expect(mockTrackPaymentV2).toHaveBeenCalledWith(HASH, 2000);
    });

    it('answers null when NOT_FOUND and the scan agrees', async () => {
        mockTrackPaymentV2.mockRejectedValue(NOT_FOUND);
        mockListPayments.mockResolvedValue({ payments: [] });

        await expect(
            new EmbeddedLND().lookupPayment({
                payment_hash: HASH,
                creation_date_start: 1700000000
            })
        ).resolves.toBeNull();
    });

    // the NOT_FOUND event carries no hash and may belong to another lookup
    it('returns the scanned payment when NOT_FOUND was another stream', async () => {
        const payment = { payment_hash: HASH, status: 'SUCCEEDED' };
        mockTrackPaymentV2.mockRejectedValue(NOT_FOUND);
        mockListPayments.mockResolvedValue({ payments: [payment] });

        await expect(
            new EmbeddedLND().lookupPayment({ payment_hash: HASH })
        ).resolves.toBe(payment);
    });

    // the NOT_FOUND may be another stream's, so an unconfirmed absence
    // must not read as no record: that counts toward never-dispatched
    it('rejects when the scan confirming a NOT_FOUND fails', async () => {
        mockTrackPaymentV2.mockRejectedValue(NOT_FOUND);
        mockListPayments.mockRejectedValue(new Error('rpc error'));

        await expect(
            new EmbeddedLND().lookupPayment({ payment_hash: HASH })
        ).rejects.toThrow('rpc error');
    });

    it('does not answer null when NOT_FOUND meets a full page that missed', async () => {
        mockTrackPaymentV2.mockRejectedValue(NOT_FOUND);
        mockListPayments
            .mockResolvedValueOnce(fullPage)
            .mockResolvedValueOnce({ payments: [] });

        await expect(
            new EmbeddedLND().lookupPayment({
                payment_hash: HASH,
                creation_date_start: 1700000000
            })
        ).rejects.toMatchObject({ name: 'PaymentLookupInconclusive' });
    });

    it('falls back to the scan when the stream times out', async () => {
        const payment = { payment_hash: HASH, status: 'IN_FLIGHT' };
        mockTrackPaymentV2.mockRejectedValue(new Error('Request timeout'));
        mockListPayments.mockResolvedValue({ payments: [payment] });

        await expect(
            new EmbeddedLND().lookupPayment({ payment_hash: HASH })
        ).resolves.toBe(payment);
    });

    // the track stream times out while the payment is in flight; the
    // fallback scan keeps the dispatch-time bound
    it('scans ascending from creation_date_start when the stream times out', async () => {
        const target = { payment_hash: HASH, status: 'IN_FLIGHT' };
        mockTrackPaymentV2.mockRejectedValue(new Error('Request timeout'));
        mockListPayments.mockResolvedValue({ payments: [target] });

        await expect(
            new EmbeddedLND().lookupPayment({
                payment_hash: HASH,
                creation_date_start: 1700000000
            })
        ).resolves.toBe(target);
        // the bound keeps newer payments from other clients from evicting
        // the tracked one from the page
        expect(mockListPayments).toHaveBeenCalledWith({
            maxPayments: 50,
            reversed: false,
            creationDateStart: 1700000000
        });
    });

    it('scans the newest page without a bound when the stream times out', async () => {
        mockTrackPaymentV2.mockRejectedValue(new Error('Request timeout'));
        mockListPayments.mockResolvedValue({ payments: [] });

        await expect(
            new EmbeddedLND().lookupPayment({ payment_hash: HASH })
        ).resolves.toBeNull();
        expect(mockListPayments).toHaveBeenCalledTimes(1);
        expect(mockListPayments.mock.calls[0][0].creationDateStart).toBe(
            undefined
        );
    });
});

describe('EmbeddedLND on-chain sends', () => {
    beforeEach(() => mockSendCoins.mockReset());

    it('passes the send label to SendCoins', async () => {
        await new EmbeddedLND().sendCoins({
            addr: 'bcrt1qrecipient',
            amount: '100000',
            sat_per_vbyte: '2',
            label: 'ZEUS send 0123456789abcdef'
        });

        expect(mockSendCoins).toHaveBeenCalledWith(
            'bcrt1qrecipient',
            '100000',
            '2',
            undefined,
            undefined,
            undefined,
            'ZEUS send 0123456789abcdef'
        );
    });
});

describe('EmbeddedLND.fundingStateStep', () => {
    const pending_chan_id = Base64Utils.hexToBase64('ab'.repeat(32));

    const sentFor = async (data: any) => {
        mockFundingStateStep.mockReset();
        mockFundingStateStep.mockResolvedValue({});

        await new EmbeddedLND().fundingStateStep(data);

        expect(mockFundingStateStep).toHaveBeenCalledTimes(1);
        return mockFundingStateStep.mock.calls[0][0];
    };

    // TransactionsStore passes the raw transaction as hex
    it('sends a hex final_raw_tx as base64', async () => {
        expect(
            await sentFor({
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

    it('sends a hex signed_psbt as base64', async () => {
        expect(
            await sentFor({
                psbt_finalize: {
                    signed_psbt: '70736274ff010071',
                    pending_chan_id
                }
            })
        ).toEqual({
            psbt_finalize: { signed_psbt: 'cHNidP8BAHE=', pending_chan_id }
        });
    });

    it.each([
        [
            'a base64 final_raw_tx',
            { psbt_finalize: { final_raw_tx: 'AgAAAAABAf8=', pending_chan_id } }
        ],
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
    ])('sends %s unchanged', async (_, data) => {
        const expected = JSON.parse(JSON.stringify(data));
        expect(await sentFor(data)).toEqual(expected);
    });
});

describe('EmbeddedLND.publishTransaction', () => {
    const sentFor = async (data: any) => {
        mockPublishTransaction.mockReset();
        // TransactionsStore shows lnd's publish_error to the user
        mockPublishTransaction.mockResolvedValue({
            publish_error: 'insufficient fee'
        });

        await expect(
            new EmbeddedLND().publishTransaction(data)
        ).resolves.toEqual({ publish_error: 'insufficient fee' });

        expect(mockPublishTransaction).toHaveBeenCalledTimes(1);
        return mockPublishTransaction.mock.calls[0][0];
    };

    // lndmobile's protobuf encoder base64-decodes a string bytes field
    it('sends a hex tx_hex as base64', async () => {
        expect(await sentFor({ tx_hex: '02000000000101ff' })).toEqual({
            tx_hex: 'AgAAAAABAf8='
        });
    });

    // lndmobile then sends only tx_hex to lnd, so a label is dropped there
    it('passes the other fields to lndmobile', async () => {
        expect(
            await sentFor({ tx_hex: '02000000000101ff', label: 'ZEUS send' })
        ).toEqual({ tx_hex: 'AgAAAAABAf8=', label: 'ZEUS send' });
    });
});

describe('EmbeddedLND.abandonChannel', () => {
    beforeEach(() => {
        mockAbandonChannel.mockReset();
        mockAbandonChannel.mockResolvedValue({ status: 'abandoned' });
    });

    // as ChannelsStore abandons a PSBT channel lnd verified but never
    // funded: lnd refuses pending_funding_shim_only for it
    it('abandons a verified PSBT channel with i_know_what_i_am_doing only', async () => {
        await new EmbeddedLND().abandonChannel([
            'ab'.repeat(32),
            '2',
            false,
            true
        ]);

        expect(mockAbandonChannel).toHaveBeenCalledWith(
            'ab'.repeat(32),
            2,
            undefined,
            true
        );
    });

    // as Developer Tools passes the flags the user ticked
    it('sends pending_funding_shim_only when asked for it', async () => {
        await new EmbeddedLND().abandonChannel([
            'ab'.repeat(32),
            '2',
            true,
            undefined
        ]);

        expect(mockAbandonChannel).toHaveBeenCalledWith(
            'ab'.repeat(32),
            2,
            true,
            undefined
        );
    });
});

describe('EmbeddedLND.openChannelStream', () => {
    let lnd: EmbeddedLND;

    // the request id the backend passed for its nth open, the last argument
    const requestIdOf = (n: number) => mockOpenChannel.mock.calls[n].at(-1);
    const emit = (event: any, request_id: string | null) =>
        mockListeners
            .filter((l) => l.name === 'OpenChannel' && !l.removed)
            .forEach((l) =>
                l.handler(
                    request_id === null ? event : { ...event, request_id }
                )
            );
    // lets the async wrapper around the stream promise settle
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    const psbtFund = (psbt: string) => ({
        data: JSON.stringify({ psbt_fund: { psbt } })
    });

    const track = (open: Promise<any>) => {
        const state: { settled: boolean; value?: any; error?: any } = {
            settled: false
        };
        open.then(
            (value) => {
                state.settled = true;
                state.value = value;
            },
            (error) => {
                state.settled = true;
                state.error = error;
            }
        );
        return state;
    };

    const request = (node_pubkey_string: string) =>
        ({
            node_pubkey_string,
            local_funding_amount: '100000'
        } as any);

    beforeEach(() => {
        jest.clearAllMocks();
        mockListeners.length = 0;
        lnd = new EmbeddedLND();
        mockOpenChannel.mockResolvedValue('done');
    });

    it('passes a distinct request id to each open', async () => {
        lnd.openChannelStream(request(PUBKEY));
        lnd.openChannelStream(request(PUBKEY));
        await flush();

        expect(mockOpenChannel).toHaveBeenCalledTimes(2);
        expect(requestIdOf(0)).toEqual(expect.any(String));
        expect(requestIdOf(0)).not.toEqual('');
        expect(requestIdOf(1)).not.toEqual(requestIdOf(0));
    });

    it('settles concurrent opens with their own psbt_fund or error', async () => {
        const first = track(lnd.openChannelStream(request(PUBKEY)));
        const second = track(lnd.openChannelStream(request(PUBKEY)));
        await flush();
        const firstId = requestIdOf(0);
        const secondId = requestIdOf(1);

        emit(psbtFund('first-psbt'), firstId);
        await flush();

        expect(first.value.result).toEqual({
            psbt_fund: { psbt: 'first-psbt' }
        });
        expect(second.settled).toBe(false);

        // untagged events come from streams started without an id
        emit(psbtFund('untagged-psbt'), null);
        emit({ error_code: 'Error', error_desc: 'untagged' }, null);
        await flush();
        expect(second.settled).toBe(false);

        emit({ error_code: 'Error', error_desc: 'peer offline' }, secondId);
        await flush();

        expect(second.error?.message).toEqual('peer offline');
    });

    it('hands the close address to lndmobile', () => {
        const funding_shim = { psbt_shim: { pending_chan_id: 'id' } };

        lnd.openChannelStream({
            node_pubkey_string: PUBKEY,
            local_funding_amount: '500000',
            close_address: 'bc1qclose',
            funding_shim
        } as any);

        // the request id comes last
        const args = mockOpenChannel.mock.calls[0];
        expect(args.slice(-3, -1)).toEqual([funding_shim, 'bc1qclose']);
    });

    // a batch publishes only once every earlier channel is pending (#5240)
    describe('chanPending', () => {
        const fundedOpen = async () => {
            const open = track(lnd.openChannelStream(request(PUBKEY)));
            await flush();
            const requestId = requestIdOf(0);
            emit(psbtFund('psbt'), requestId);
            await flush();
            return { pending: track(open.value.chanPending), requestId };
        };
        const chanPending = (output_index: number) => ({
            data: JSON.stringify({ chan_pending: { output_index } })
        });

        it("resolves with this open's chan_pending update", async () => {
            const { pending, requestId } = await fundedOpen();

            emit(chanPending(0), 'other-request');
            emit(chanPending(0), null);
            // an update of this open without chan_pending
            emit(
                { data: JSON.stringify({ pending_chan_id: 'cGVuZGluZw==' }) },
                requestId
            );
            await flush();
            expect(pending.settled).toBe(false);

            emit(chanPending(1), requestId);
            await flush();
            expect(pending.value).toEqual({
                result: { chan_pending: { output_index: 1 } }
            });
        });

        it('rejects with the stream error when the peer fails before signing', async () => {
            const { pending, requestId } = await fundedOpen();

            emit(
                { error_code: 'Error', error_desc: 'remote canceled funding' },
                requestId
            );
            await flush();
            expect(pending.error?.message).toEqual('remote canceled funding');
        });

        it('rejects when the stream ends before chan_pending', async () => {
            const { pending, requestId } = await fundedOpen();

            emit({ error_code: 'Error', error_desc: 'EOF' }, requestId);
            await flush();
            expect(pending.error).toBeInstanceOf(Error);
        });
    });
});

describe('EmbeddedLND message signing', () => {
    const embeddedLnd = new EmbeddedLND();

    beforeEach(() => {
        mockSignMessageNodePubkey.mockReset().mockResolvedValue({
            signature: 'sig'
        });
        mockVerifyMessageNodePubkey.mockReset().mockResolvedValue({
            valid: true
        });
    });

    const signedBytes = () =>
        Buffer.from(mockSignMessageNodePubkey.mock.calls[0][0]);

    it('signs the UTF-8 bytes of the message', async () => {
        await embeddedLnd.signMessage('héllo ⚡');

        expect(signedBytes().equals(Buffer.from('héllo ⚡', 'utf-8'))).toBe(
            true
        );
    });

    it('does not sign a low-byte look-alike as the LNURL-auth phrase', async () => {
        await embeddedLnd.signMessage(
            '\u0144' + LNURLAUTH_CANONICAL_PHRASE.slice(1)
        );

        expect(
            signedBytes().equals(Buffer.from(LNURLAUTH_CANONICAL_PHRASE))
        ).toBe(false);
    });

    it('signs the phrase itself as the same bytes as before, for lnurlAuth', async () => {
        await embeddedLnd.signMessage(LNURLAUTH_CANONICAL_PHRASE);

        expect(
            signedBytes().equals(Buffer.from(LNURLAUTH_CANONICAL_PHRASE))
        ).toBe(true);
    });

    it('verifies against the UTF-8 bytes of the message', async () => {
        await embeddedLnd.verifyMessage({ signature: 'sig', msg: 'héllo ⚡' });

        const [signature, msg] = mockVerifyMessageNodePubkey.mock.calls[0];
        expect(signature).toBe('sig');
        expect(Buffer.from(msg).equals(Buffer.from('héllo ⚡', 'utf-8'))).toBe(
            true
        );
    });
});

describe('EmbeddedLND.getRoutes', () => {
    beforeEach(() => {
        mockQueryRoutes.mockReset();
        mockQueryRoutes.mockResolvedValue({ routes: [] });
    });

    it('passes the fee limit to queryRoutes', async () => {
        await new EmbeddedLND().getRoutes(['02ab', 5000, 5000]);

        expect(mockQueryRoutes).toHaveBeenCalledWith(
            '02ab',
            5000,
            undefined,
            5000
        );
    });

    it('passes no fee limit when none is given', async () => {
        await new EmbeddedLND().getRoutes(['02ab', 5000]);

        expect(mockQueryRoutes).toHaveBeenCalledWith(
            '02ab',
            5000,
            undefined,
            undefined
        );
    });
});

describe('EmbeddedLND BOLT 12 offers', () => {
    const HASH_HEX = '34'.repeat(32);
    const HASH_BYTES = Uint8Array.from(Buffer.from(HASH_HEX, 'hex'));
    const { settingsStore, nodeInfoStore } = require('../stores/Stores');

    beforeEach(() => {
        mockCreateOffer.mockReset();
        mockListOffers.mockReset();
        mockDisableOffer.mockReset();
        mockEnableOffer.mockReset();
        mockDecodeOffer.mockReset();
        settingsStore.isSqlite = true;
        nodeInfoStore.nodeInfo = { version: '0.22.0-beta-zeus.1' };
    });

    it('enables receiving offers only on SQLite wallets running LND v0.22+', () => {
        const backend = new EmbeddedLND();

        expect(backend.supportsOffers()).toBe(true);
        expect(backend.supportsListingOffers()).toBe(true);
        expect(backend.supportsEnablingOffers()).toBe(true);
        expect(backend.supportsBolt12Address()).toBe(true);
        expect(backend.supportsPayingOffers()).toBe(false);
        expect(backend.supportsOfferLabels()).toBe(false);
        expect(backend.supportsSingleUseOffers()).toBe(false);

        settingsStore.isSqlite = false;
        expect(backend.supportsOffers()).toBe(false);
        expect(backend.supportsListingOffers()).toBe(false);
        expect(backend.supportsEnablingOffers()).toBe(false);
        expect(backend.supportsBolt12Address()).toBe(false);

        settingsStore.isSqlite = true;
        nodeInfoStore.nodeInfo = { version: '0.21.0-beta' };
        expect(backend.supportsOffers()).toBe(false);
        expect(backend.supportsListingOffers()).toBe(false);
    });

    it('routes create, list, disable, enable, and decode through lndmobile', async () => {
        const backend = new EmbeddedLND();

        mockCreateOffer.mockResolvedValueOnce({
            offer: 'lno1embedded',
            offer_hash: HASH_BYTES
        });
        expect(await backend.createOffer({ description: 'Coffee' })).toEqual({
            bolt12: 'lno1embedded',
            offer_id: HASH_HEX,
            description: 'Coffee',
            active: true
        });
        expect(mockCreateOffer).toHaveBeenCalledWith({ description: 'Coffee' });

        mockListOffers.mockResolvedValueOnce({
            offers: [
                {
                    index: 2,
                    offer: 'lno1embedded',
                    offer_hash: HASH_BYTES,
                    disabled: true,
                    creation_date: 1766000000
                }
            ],
            last_index_offset: 2
        });
        expect(await backend.listOffers()).toEqual({
            offers: [
                {
                    offer_id: HASH_HEX,
                    bolt12: 'lno1embedded',
                    active: false,
                    description: '',
                    creation_date: 1766000000,
                    index: 2
                }
            ],
            last_index_offset: 2
        });

        mockDisableOffer.mockResolvedValueOnce({});
        expect(await backend.disableOffer({ offer_id: HASH_HEX })).toEqual({
            offer_id: HASH_HEX,
            active: false
        });
        expect(mockDisableOffer).toHaveBeenCalledWith(HASH_HEX);

        mockEnableOffer.mockResolvedValueOnce({});
        expect(await backend.enableOffer({ offer_id: HASH_HEX })).toEqual({
            offer_id: HASH_HEX,
            active: true
        });
        expect(mockEnableOffer).toHaveBeenCalledWith(HASH_HEX);

        mockDecodeOffer.mockResolvedValueOnce({
            offer_hash: HASH_BYTES,
            description: 'Coffee',
            amount: 5000
        });
        expect(
            await backend.decodeOffer({ offer: 'lno1embedded' })
        ).toMatchObject({
            offerId: HASH_HEX,
            description: 'Coffee',
            amountType: 'bitcoin',
            amountMsats: 5000
        });
        expect(mockDecodeOffer).toHaveBeenCalledWith('lno1embedded');
    });
});
