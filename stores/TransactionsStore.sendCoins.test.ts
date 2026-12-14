jest.mock('../stores/Stores', () => ({}));
jest.mock('react-native-blob-util', () => ({ fetch: jest.fn() }));
jest.mock('bitcoinjs-lib', () => ({
    Transaction: {
        fromHex: (hex: string) => ({
            getId: () => (hex === '0200' ? 'batchtxid' : `txid-${hex}`)
        })
    },
    Psbt: {
        fromBase64: (b64: string) => ({
            data: { inputs: [] },
            finalizeInput: jest.fn(),
            extractTransaction: () => ({
                toHex: () => (b64 === 'cHNidP8B' ? '0200' : b64),
                getId: () => (b64 === 'cHNidP8B' ? 'batchtxid' : `txid-${b64}`)
            })
        })
    }
}));
jest.mock('react-native-randombytes', () => ({
    randomBytes: (n: number) => jest.requireActual('crypto').randomBytes(n)
}));
jest.mock('./SettingsStore', () => ({}));
jest.mock('./NodeInfoStore', () => ({}));
jest.mock('./ChannelsStore', () => ({}));
jest.mock('./BalanceStore', () => ({}));
jest.mock('./ModalStore', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        isLNDBased: jest.fn(() => true),
        supportsOnchainSendMax: jest.fn(() => true),
        supportsOffersDirectPay: jest.fn(() => false),
        supportsPaymentLookup: jest.fn(() => false),
        sendCoins: jest.fn(),
        payLightningInvoice: jest.fn(),
        getTransactions: jest.fn(),
        getClass: jest.fn(() => ({ publishTransaction: true })),
        fundPsbt: jest.fn(),
        finalizePsbt: jest.fn(),
        publishTransaction: jest.fn(),
        lookupPayment: jest.fn(),
        fundingStateStep: jest.fn()
    }
}));
jest.mock('../utils/GraphSyncUtils', () => ({
    checkGraphSyncBeforePayment: jest.fn(() => true)
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (s: string) => s
}));
jest.mock('../utils/ErrorUtils', () => ({
    ...jest.requireActual('../utils/ErrorUtils'),
    errorToUserFriendly: (error: any) =>
        typeof error === 'string' ? error : error?.message
}));
jest.mock('../utils/UrlUtils', () => ({
    __esModule: true,
    default: { getMempoolApiUrl: () => 'https://mempool.space/api' }
}));

import TransactionsStore, {
    ONCHAIN_SEND_BACKSTOP_MS,
    PAYMENT_TRACK_POLL_MS
} from './TransactionsStore';
import BackendUtils from '../utils/BackendUtils';
import { checkGraphSyncBeforePayment } from '../utils/GraphSyncUtils';
import { SEND_LABEL_PREFIX } from '../utils/OnchainSendUtils';
import {
    markHttpStatus,
    markJsonRpcCode,
    markRequestNotSent,
    markRestErrorResponse
} from '../utils/PaymentLookupUtils';

const isLNDBased = BackendUtils.isLNDBased as jest.Mock;
const sendCoins = BackendUtils.sendCoins as jest.Mock;
const getTransactions = BackendUtils.getTransactions as jest.Mock;
const fundPsbt = BackendUtils.fundPsbt as jest.Mock;
const finalizePsbt = BackendUtils.finalizePsbt as jest.Mock;
const publishTransaction = BackendUtils.publishTransaction as jest.Mock;
const payLightningInvoice = BackendUtils.payLightningInvoice as jest.Mock;
const lookupPayment = BackendUtils.lookupPayment as jest.Mock;
const fundingStateStep = BackendUtils.fundingStateStep as jest.Mock;
const supportsPaymentLookup = BackendUtils.supportsPaymentLookup as jest.Mock;
const getClass = BackendUtils.getClass as jest.Mock;
const blobFetch = jest.requireMock('react-native-blob-util').fetch as jest.Mock;

const newStore = (currentBlockHeight = 800000, implementation = 'lnd') =>
    new TransactionsStore(
        { implementation, settings: {} } as any,
        { nodeInfo: { currentBlockHeight } } as any,
        { resetOpenChannel: jest.fn() } as any,
        { getCombinedBalance: jest.fn() } as any,
        { checkAndTriggerRatingModal: jest.fn() } as any
    );

const request = () => ({
    addr: 'bc1qrecipient',
    amount: '100000',
    sat_per_vbyte: '2'
});

// lnd's REST gateway answers a refused send with HTTP 500 and a gRPC code
const lndError = (message: string) =>
    markRestErrorResponse(new Error(message), 2, 500);

// clnrest answers a refused withdraw with HTTP 500 and a JSON-RPC body
const clnError = (message: string) =>
    markJsonRpcCode(markHttpStatus(new Error(message), 500), {
        code: 301,
        message
    });

// LND's REST gateway answers with a gRPC transport code when it can't reach
// lnd, or the call to lnd broke off
const gatewayError = (code: number, status: number, message: string) =>
    markRestErrorResponse(new Error(message), code, status);

// runs the send, then every lookup and the 5s waits between them
const settle = async () => {
    for (let i = 0; i < 4; i++) await jest.advanceTimersByTimeAsync(5000);
};

describe('TransactionsStore.sendCoins', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        isLNDBased.mockReset().mockReturnValue(true);
        sendCoins.mockReset();
        getTransactions.mockReset();
        fundPsbt.mockReset().mockResolvedValue({ funded_psbt: 'cHNidP8B' });
        finalizePsbt.mockReset().mockResolvedValue({ raw_final_tx: '0200' });
        publishTransaction.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('labels sends on LND backends', async () => {
        sendCoins.mockResolvedValue({ txid: 'abc' });
        newStore().sendCoins(request());
        await settle();

        const sent = sendCoins.mock.calls[0][0];
        expect(sent.label.startsWith(SEND_LABEL_PREFIX)).toBe(true);
        expect(sent).toMatchObject(request());
    });

    it('does not label sends on other backends', async () => {
        isLNDBased.mockReturnValue(false);
        sendCoins.mockResolvedValue({ txid: 'abc' });
        newStore().sendCoins(request());
        await settle();

        expect(sendCoins.mock.calls[0][0]).not.toHaveProperty('label');
    });

    it('reports a send that answers in time', async () => {
        sendCoins.mockResolvedValue({ txid: 'abc' });
        const store = newStore();
        store.sendCoins(request());
        await settle();

        expect(store.publishSuccess).toBe(true);
        expect(store.txid).toBe('abc');
        expect(getTransactions).not.toHaveBeenCalled();
    });

    it('reports a timed out send that was broadcast as sent', async () => {
        sendCoins.mockRejectedValue(
            new Error('lnrpc.Lightning.SendCoins timed out after 60000ms')
        );
        getTransactions.mockImplementation(async () => ({
            transactions: [
                {
                    tx_hash: 'broadcast',
                    label: sendCoins.mock.calls[0][0].label
                }
            ]
        }));
        const store = newStore();
        store.sendCoins(request());
        await settle();

        expect(store.publishSuccess).toBe(true);
        expect(store.txid).toBe('broadcast');
        expect(store.error).toBe(false);
        expect(store.sendOutcomeUnknown).toBe(false);
        expect(store.loading).toBe(false);
    });

    it('only looks in recent blocks and unconfirmed transactions', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({ transactions: [] });
        newStore(800000).sendCoins(request());
        await settle();

        expect(getTransactions).toHaveBeenCalledWith({
            start_height: 799994
        });
    });

    it('looks through all transactions when the height is unknown', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({ transactions: [] });
        newStore(0).sendCoins(request());
        await settle();

        expect(getTransactions).toHaveBeenCalledWith(undefined);
    });

    it('offers no retry when a timed out send cannot be found', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({
            transactions: [{ tx_hash: 'older', label: 'ZEUS send ffff' }]
        });
        const store = newStore();
        store.sendCoins(request());
        await settle();

        expect(getTransactions).toHaveBeenCalledTimes(3);
        expect(store.publishSuccess).toBe(false);
        expect(store.error).toBe(true);
        expect(store.sendOutcomeUnknown).toBe(true);
        expect(store.error_msg).toBe(
            'stores.TransactionsStore.sendOutcomeUnknown'
        );
        expect(store.loading).toBe(false);
    });

    it('offers no retry when the lookups fail too', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockRejectedValue(new Error('Request timeout'));
        const store = newStore();
        store.sendCoins(request());
        await settle();

        expect(store.sendOutcomeUnknown).toBe(true);
        expect(store.error).toBe(true);
    });

    it('shows a node error as before, without looking it up', async () => {
        sendCoins.mockRejectedValue(
            lndError('insufficient funds available to construct transaction')
        );
        const store = newStore();
        store.sendCoins(request());
        await settle();

        expect(getTransactions).not.toHaveBeenCalled();
        expect(store.error).toBe(true);
        expect(store.sendOutcomeUnknown).toBe(false);
        expect(store.error_msg).toBe(
            'insufficient funds available to construct transaction'
        );
    });

    it('offers no retry for a timeout on backends that do not label', async () => {
        // e.g. CLN's withdraw past the 30s REST timeout
        isLNDBased.mockReturnValue(false);
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        const store = newStore(800000, 'cln-rest');
        store.sendCoins(request());
        await settle();

        expect(getTransactions).not.toHaveBeenCalled();
        expect(store.sendOutcomeUnknown).toBe(true);
        expect(store.error).toBe(true);
        expect(store.loading).toBe(false);
        expect(store.error_msg).toBe(
            'stores.TransactionsStore.sendOutcomeUnknown'
        );
    });

    it('shows a node error as before on backends that do not label', async () => {
        isLNDBased.mockReturnValue(false);
        sendCoins.mockRejectedValue(clnError('insufficient funds'));
        const store = newStore(800000, 'cln-rest');
        store.sendCoins(request());
        await settle();

        expect(store.sendOutcomeUnknown).toBe(false);
        expect(store.error_msg).toBe('insufficient funds');
    });

    it('drops a lookup result that lands after a reset', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockImplementation(async () => ({
            transactions: [
                {
                    tx_hash: 'old',
                    label: sendCoins.mock.calls[0][0].label
                }
            ]
        }));
        const store = newStore();
        store.sendCoins(request());
        // the send has timed out and the lookup is waiting on its first call
        store.reset();
        await settle();

        expect(store.txid).toBe(null);
        expect(store.publishSuccess).toBe(false);
        expect(store.loading).toBe(false);
    });

    it('drops an unknown outcome that lands after a reset', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({ transactions: [] });
        const store = newStore();
        store.sendCoins(request());
        await jest.advanceTimersByTimeAsync(0);
        store.reset();
        await settle();

        expect(store.sendOutcomeUnknown).toBe(false);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe(null);
    });

    it("does not report an earlier send's txid for the next send", async () => {
        sendCoins.mockRejectedValueOnce(new Error('Request timeout'));
        let answerLookup: (result: any) => void = () => undefined;
        getTransactions.mockReturnValueOnce(
            new Promise((resolve) => {
                answerLookup = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(request());
        await jest.advanceTimersByTimeAsync(0);
        expect(getTransactions).toHaveBeenCalledTimes(1);

        // the earlier send's lookup finds it after a reset; the guard holds
        // the next send until then
        store.reset();
        answerLookup({
            transactions: [
                { tx_hash: 'old', label: sendCoins.mock.calls[0][0].label }
            ]
        });
        await settle();
        expect(store.txid).toBe(null);
        expect(store.publishSuccess).toBe(false);

        sendCoins.mockReturnValueOnce(new Promise(() => undefined));
        store.sendCoins(request());
        await settle();

        expect(sendCoins).toHaveBeenCalledTimes(2);
        expect(store.txid).toBe(null);
        expect(store.publishSuccess).toBe(false);
        expect(store.loading).toBe(true);
    });

    it("does not end the next send with an earlier send's error", async () => {
        let rejectFirst: (error: Error) => void = () => undefined;
        sendCoins.mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectFirst = reject;
            })
        );
        const store = newStore();
        store.sendCoins(request());

        store.reset();
        rejectFirst(new Error('insufficient funds'));
        await settle();
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe(null);

        sendCoins.mockReturnValueOnce(new Promise(() => undefined));
        store.sendCoins(request());
        await settle();

        expect(sendCoins).toHaveBeenCalledTimes(2);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe(null);
        expect(store.loading).toBe(true);
    });

    it('clears an unknown outcome when the next send starts', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({ transactions: [] });
        const store = newStore();
        store.sendCoins(request());
        await settle();
        expect(store.sendOutcomeUnknown).toBe(true);

        sendCoins.mockReturnValue(new Promise(() => undefined));
        store.sendCoins(request());
        expect(store.sendOutcomeUnknown).toBe(false);
    });

    it('clears an unknown outcome on reset', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({ transactions: [] });
        const store = newStore();
        store.sendCoins(request());
        await settle();

        store.reset();
        expect(store.sendOutcomeUnknown).toBe(false);
    });
    it('drops a send that answers after a reset', async () => {
        let answer: (data: any) => void = () => undefined;
        sendCoins.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(request());
        store.reset();
        answer({ txid: 'old' });
        await settle();

        expect(store.txid).toBe(null);
        expect(store.publishSuccess).toBe(false);
    });

    it("does not report an earlier send's answer for the next send", async () => {
        let answer: (data: any) => void = () => undefined;
        sendCoins.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(request());

        store.reset();
        answer({ txid: 'old' });
        await settle();

        sendCoins.mockReturnValueOnce(new Promise(() => undefined));
        store.sendCoins(request());
        await settle();

        expect(sendCoins).toHaveBeenCalledTimes(2);
        expect(store.txid).toBe(null);
        expect(store.publishSuccess).toBe(false);
        expect(store.loading).toBe(true);
    });

    it('skips the lookup for a send that timed out after a reset', async () => {
        let rejectFirst: (error: Error) => void = () => undefined;
        sendCoins.mockReturnValueOnce(
            new Promise((_, reject) => {
                rejectFirst = reject;
            })
        );
        const store = newStore();
        store.sendCoins(request());
        store.reset();
        rejectFirst(new Error('Request timeout'));
        await settle();

        expect(getTransactions).not.toHaveBeenCalled();
        expect(store.sendOutcomeUnknown).toBe(false);
    });

    describe('after a failure other than a timeout', () => {
        const foundByLabel = () =>
            getTransactions.mockImplementation(async () => ({
                transactions: [
                    {
                        tx_hash: 'broadcast',
                        label: sendCoins.mock.calls[0][0].label
                    }
                ]
            }));

        it.each([
            [
                'a dropped connection over REST',
                'lnd',
                new Error('unexpected end of stream')
            ],
            [
                "a proxy's gateway error over REST",
                'lnd',
                markHttpStatus(new Error('Bad Gateway'), 502)
            ],
            [
                'a dropped LNC connection',
                'lightning-node-connect',
                new Error(
                    'rpc error: code = Unavailable desc = transport is closing'
                )
            ],
            [
                "the REST gateway's Canceled",
                'lnd',
                gatewayError(1, 499, 'context canceled')
            ],
            [
                "the REST gateway's DeadlineExceeded",
                'lnd',
                gatewayError(4, 504, 'context deadline exceeded')
            ],
            [
                "the REST gateway's Internal",
                'lnd',
                gatewayError(13, 500, 'stream terminated by RST_STREAM')
            ],
            [
                "the REST gateway's Unavailable",
                'lnd',
                gatewayError(14, 503, 'transport is closing')
            ],
            [
                "Cloudflare's 520 over REST",
                'lnd',
                markHttpStatus(new Error('error code: 520'), 520)
            ]
        ])(
            'reports a send found after %s as sent',
            async (_, implementation, error) => {
                sendCoins.mockRejectedValue(error);
                foundByLabel();
                const store = newStore(800000, implementation as string);
                store.sendCoins(request());
                await settle();

                expect(store.publishSuccess).toBe(true);
                expect(store.txid).toBe('broadcast');
                expect(store.error).toBe(false);
            }
        );

        it("offers no retry when a send after the REST gateway's Unavailable is not found", async () => {
            sendCoins.mockRejectedValue(
                gatewayError(14, 503, 'transport is closing')
            );
            getTransactions.mockResolvedValue({ transactions: [] });
            const store = newStore();
            store.sendCoins(request());
            await settle();

            expect(getTransactions).toHaveBeenCalledTimes(3);
            expect(store.sendOutcomeUnknown).toBe(true);
        });

        it('offers no retry when a send after a dropped connection is not found', async () => {
            sendCoins.mockRejectedValue(new Error('connection closed'));
            getTransactions.mockResolvedValue({ transactions: [] });
            const store = newStore();
            store.sendCoins(request());
            await settle();

            expect(getTransactions).toHaveBeenCalledTimes(3);
            expect(store.sendOutcomeUnknown).toBe(true);
            expect(store.error_msg).toBe(
                'stores.TransactionsStore.sendOutcomeUnknown'
            );
        });

        it.each([
            [
                'an LNC node error',
                'lightning-node-connect',
                new Error(
                    'rpc error: code = Unknown desc = insufficient funds available to construct transaction'
                )
            ],
            [
                'an LNC connection that is not ready',
                'lightning-node-connect',
                new Error('RPC connection not ready')
            ],
            [
                "a proxy's refusal over REST",
                'lnd',
                markHttpStatus(new Error('Unauthorized'), 401)
            ],
            [
                'an LNC client that is reconnecting',
                'lightning-node-connect',
                markRequestNotSent(
                    new Error(
                        'Failed to connect the LNC client to the proxy server'
                    )
                )
            ],
            ['Tor not running', 'lnd', new Error('Tor service not running')],
            [
                'a CLN refusal over Tor',
                'cln-rest',
                // as doTorRequest tags clnrest's 500 { code, message }
                markJsonRpcCode(
                    markRestErrorResponse(
                        new Error('Could not afford 500000000sat'),
                        undefined,
                        500
                    ),
                    { code: 301, message: 'Could not afford 500000000sat' }
                )
            ],
            [
                'a refused connection to an offline node',
                'lnd',
                new Error(
                    'Failed to connect to node.example.com/203.0.113.5:8080'
                )
            ],
            [
                'an unresolved CLNRest host on iOS',
                'cln-rest',
                new Error(
                    'A server with the specified hostname could not be found.'
                )
            ],
            [
                'an embedded LND error',
                'embedded-lnd',
                new Error(
                    'insufficient funds available to construct transaction'
                )
            ]
        ])('offers Try Again after %s', async (_, implementation, error) => {
            sendCoins.mockRejectedValue(error);
            const store = newStore(800000, implementation as string);
            store.sendCoins(request());
            await settle();

            expect(getTransactions).not.toHaveBeenCalled();
            expect(store.error).toBe(true);
            expect(store.sendOutcomeUnknown).toBe(false);
        });

        it("offers no retry after Cloudflare's 520 in front of CLNRest", async () => {
            isLNDBased.mockReturnValue(false);
            sendCoins.mockRejectedValue(
                markHttpStatus(new Error('error code: 520'), 520)
            );
            const store = newStore(800000, 'cln-rest');
            store.sendCoins(request());
            await settle();

            expect(store.sendOutcomeUnknown).toBe(true);
        });

        it('offers no retry after a dropped CLNRest connection', async () => {
            isLNDBased.mockReturnValue(false);
            sendCoins.mockRejectedValue(new Error('unexpected end of stream'));
            const store = newStore(800000, 'cln-rest');
            store.sendCoins(request());
            await settle();

            expect(getTransactions).not.toHaveBeenCalled();
            expect(store.sendOutcomeUnknown).toBe(true);
        });

        it('judges the failure by the backend the send went to', async () => {
            let rejectSend: (error: Error) => void = () => undefined;
            sendCoins.mockReturnValue(
                new Promise((_, reject) => {
                    rejectSend = reject;
                })
            );
            getTransactions.mockResolvedValue({ transactions: [] });
            const store = newStore();
            store.sendCoins(request());
            // the wallet switches to embedded LND while the send is in flight
            store.settingsStore.implementation = 'embedded-lnd';
            rejectSend(new Error('unexpected end of stream'));
            await settle();

            expect(getTransactions).toHaveBeenCalledTimes(3);
            expect(store.sendOutcomeUnknown).toBe(true);
        });
    });
});

describe('TransactionsStore.sendCoins with additional outputs', () => {
    const batchedRequest = () => ({
        ...request(),
        account: 'default',
        additional_outputs: [
            { address: 'bc1qsecond', amount: '5000', satAmount: '5000' }
        ]
    });

    beforeEach(() => {
        jest.useFakeTimers();
        isLNDBased.mockReset().mockReturnValue(true);
        sendCoins.mockReset();
        getTransactions.mockReset();
        fundPsbt.mockReset().mockResolvedValue({ funded_psbt: 'cHNidP8B' });
        finalizePsbt.mockReset().mockResolvedValue({ raw_final_tx: '0200' });
        publishTransaction.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('reports a published transaction', async () => {
        publishTransaction.mockResolvedValue({});
        const store = newStore();
        store.sendCoins(batchedRequest());
        await settle();

        expect(sendCoins).not.toHaveBeenCalled();
        expect(store.publishSuccess).toBe(true);
        expect(store.txid).toBe('batchtxid');
        expect(getTransactions).not.toHaveBeenCalled();
    });

    it('reports a timed out publish that went out as sent', async () => {
        publishTransaction.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({
            transactions: [
                { tx_hash: 'other', label: '' },
                { tx_hash: 'batchtxid', label: '' }
            ]
        });
        const store = newStore();
        store.sendCoins(batchedRequest());
        await settle();

        expect(store.publishSuccess).toBe(true);
        expect(store.txid).toBe('batchtxid');
        expect(store.error).toBe(false);
        expect(store.sendOutcomeUnknown).toBe(false);
        expect(store.loading).toBe(false);
    });

    it('offers no retry when a timed out publish cannot be found', async () => {
        publishTransaction.mockRejectedValue(
            new Error(
                'lnrpc.WalletKit.PublishTransaction timed out after 60000ms'
            )
        );
        getTransactions.mockResolvedValue({
            transactions: [{ tx_hash: 'other', label: '' }]
        });
        const store = newStore();
        store.sendCoins(batchedRequest());
        await settle();

        expect(getTransactions).toHaveBeenCalledTimes(3);
        expect(store.publishSuccess).toBe(false);
        expect(store.error).toBe(true);
        expect(store.sendOutcomeUnknown).toBe(true);
        expect(store.error_msg).toBe(
            'stores.TransactionsStore.sendOutcomeUnknown'
        );
        expect(store.loading).toBe(false);
    });

    it('looks up a publish whose connection dropped', async () => {
        publishTransaction.mockRejectedValue(
            new Error('unexpected end of stream')
        );
        getTransactions.mockResolvedValue({
            transactions: [{ tx_hash: 'batchtxid', label: '' }]
        });
        const store = newStore();
        store.sendCoins(batchedRequest());
        await settle();

        expect(store.publishSuccess).toBe(true);
        expect(store.txid).toBe('batchtxid');
        expect(store.sendOutcomeUnknown).toBe(false);
    });

    it('judges a failed publish by the backend it went to', async () => {
        let rejectPublish: (error: Error) => void = () => undefined;
        publishTransaction.mockReturnValue(
            new Promise((_, reject) => {
                rejectPublish = reject;
            })
        );
        getTransactions.mockResolvedValue({
            transactions: [{ tx_hash: 'batchtxid', label: '' }]
        });
        const store = newStore();
        store.sendCoins(batchedRequest());
        await jest.advanceTimersByTimeAsync(0);
        expect(publishTransaction).toHaveBeenCalledTimes(1);

        // the wallet switches to embedded LND while the publish is in flight
        store.settingsStore.implementation = 'embedded-lnd';
        rejectPublish(new Error('unexpected end of stream'));
        await settle();

        expect(store.publishSuccess).toBe(true);
        expect(store.txid).toBe('batchtxid');
    });

    it('shows a publish error as before, without looking it up', async () => {
        publishTransaction.mockResolvedValue({
            publish_error: 'insufficient fee'
        });
        const store = newStore();
        store.sendCoins(batchedRequest());
        await settle();

        expect(getTransactions).not.toHaveBeenCalled();
        expect(store.error).toBe(true);
        expect(store.sendOutcomeUnknown).toBe(false);
        expect(store.error_msg).toBe('insufficient fee');
    });

    // Send A's finalizePsbt answers after a reset; send B starts once A
    // has settled and is still waiting on the node
    const finalizeAfterReset = async () => {
        let finalizeA: (data: any) => void = () => undefined;
        finalizePsbt.mockReturnValueOnce(
            new Promise((resolve) => {
                finalizeA = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(batchedRequest());
        await jest.advanceTimersByTimeAsync(0);
        expect(finalizePsbt).toHaveBeenCalledTimes(1);

        store.reset();
        finalizeA({ raw_final_tx: '0200' });
        await settle();
        return store;
    };

    const startNextSend = async (store: any) => {
        sendCoins.mockReturnValueOnce(new Promise(() => undefined));
        store.sendCoins(request());
        await settle();
        expect(sendCoins).toHaveBeenCalledTimes(1);
    };

    const expectNewerSendPending = (store: any) => {
        expect(store.txid).toBe(null);
        expect(store.publishSuccess).toBe(false);
        expect(store.error).toBe(false);
        expect(store.sendOutcomeUnknown).toBe(false);
        expect(store.loading).toBe(true);
    };

    it.each([
        ['found', [{ tx_hash: 'batchtxid' }]],
        ['missing', []]
    ])(
        'does not publish an earlier send finalized after a reset (lookup %s)',
        async (_, transactions) => {
            publishTransaction.mockRejectedValue(new Error('Request timeout'));
            getTransactions.mockResolvedValue({ transactions });
            const store = await finalizeAfterReset();
            await startNextSend(store);

            expect(publishTransaction).not.toHaveBeenCalled();
            expect(getTransactions).not.toHaveBeenCalled();
            expectNewerSendPending(store);
        }
    );

    it.each([
        ['found', [{ tx_hash: 'batchtxid' }]],
        ['missing', []]
    ])(
        'does not end the next send with an earlier publish timeout (lookup %s)',
        async (_, transactions) => {
            let rejectPublish: (error: Error) => void = () => undefined;
            publishTransaction.mockReturnValueOnce(
                new Promise((_resolve, reject) => {
                    rejectPublish = reject;
                })
            );
            getTransactions.mockResolvedValue({ transactions });
            const store = newStore();
            store.sendCoins(batchedRequest());
            await jest.advanceTimersByTimeAsync(0);
            expect(publishTransaction).toHaveBeenCalledTimes(1);

            store.reset();
            rejectPublish(new Error('Request timeout'));
            await settle();
            await startNextSend(store);

            expect(getTransactions).not.toHaveBeenCalled();
            expectNewerSendPending(store);
        }
    );

    it('does not end the next send with an earlier finalize error', async () => {
        let rejectFinalize: (error: Error) => void = () => undefined;
        finalizePsbt.mockReturnValueOnce(
            new Promise((_resolve, reject) => {
                rejectFinalize = reject;
            })
        );
        const store = newStore();
        store.sendCoins(batchedRequest());
        await jest.advanceTimersByTimeAsync(0);

        store.reset();
        rejectFinalize(new Error('finalize failed'));
        await settle();
        await startNextSend(store);

        expectNewerSendPending(store);
    });

    it('does not end the next send with an earlier publish error', async () => {
        let answerPublish: (data: any) => void = () => undefined;
        publishTransaction.mockReturnValueOnce(
            new Promise((resolve) => {
                answerPublish = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(batchedRequest());
        await jest.advanceTimersByTimeAsync(0);

        store.reset();
        answerPublish({ publish_error: 'insufficient fee' });
        await settle();
        await startNextSend(store);

        expectNewerSendPending(store);
    });

    it('does not finalize an earlier send funded after a reset', async () => {
        let answerFund: (data: any) => void = () => undefined;
        fundPsbt.mockReturnValueOnce(
            new Promise((resolve) => {
                answerFund = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(batchedRequest());
        store.reset();
        answerFund({ funded_psbt: 'cHNidP8B' });
        await settle();

        expect(finalizePsbt).not.toHaveBeenCalled();
        expect(publishTransaction).not.toHaveBeenCalled();
    });

    it('drops a publish lookup result that lands after a reset', async () => {
        publishTransaction.mockRejectedValue(new Error('Request timeout'));
        let answerLookup: (result: any) => void = () => undefined;
        getTransactions.mockReturnValueOnce(
            new Promise((resolve) => {
                answerLookup = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(batchedRequest());
        await jest.advanceTimersByTimeAsync(0);
        expect(getTransactions).toHaveBeenCalledTimes(1);

        store.reset();
        answerLookup({ transactions: [{ tx_hash: 'batchtxid' }] });
        await settle();

        expect(store.txid).toBe(null);
        expect(store.publishSuccess).toBe(false);
        expect(store.sendOutcomeUnknown).toBe(false);
    });
});

describe('TransactionsStore.sendCoins double-submission guard', () => {
    const batchedRequest = () => ({
        ...request(),
        account: 'default',
        additional_outputs: [
            { address: 'bc1qsecond', amount: '5000', satAmount: '5000' }
        ]
    });

    beforeEach(() => {
        jest.useFakeTimers();
        isLNDBased.mockReset().mockReturnValue(true);
        sendCoins.mockReset();
        getTransactions.mockReset();
        fundPsbt.mockReset().mockResolvedValue({ funded_psbt: 'cHNidP8B' });
        finalizePsbt.mockReset().mockResolvedValue({ raw_final_tx: '0200' });
        publishTransaction.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('refuses a second send while the first is waiting on the node', async () => {
        sendCoins.mockReturnValue(new Promise(() => undefined));
        const store = newStore();
        store.sendCoins(request());
        store.sendCoins(request());
        await settle();

        expect(sendCoins).toHaveBeenCalledTimes(1);
        expect(store.onchainSendInFlight).toBe(true);
    });

    it('refuses a second send while a timed out send is looked up', async () => {
        sendCoins.mockRejectedValueOnce(new Error('Request timeout'));
        getTransactions.mockReturnValue(new Promise(() => undefined));
        const store = newStore();
        store.sendCoins(request());
        await jest.advanceTimersByTimeAsync(0);
        expect(getTransactions).toHaveBeenCalledTimes(1);

        store.sendCoins(request());
        expect(sendCoins).toHaveBeenCalledTimes(1);
    });

    it('allows the next send once the first was sent', async () => {
        sendCoins.mockResolvedValue({ txid: 'abc' });
        const store = newStore();
        store.sendCoins(request());
        await settle();
        expect(store.onchainSendInFlight).toBe(false);

        store.sendCoins(request());
        expect(sendCoins).toHaveBeenCalledTimes(2);
    });

    it('allows Try Again once the first send failed', async () => {
        sendCoins.mockRejectedValueOnce(new Error('insufficient funds'));
        const store = newStore();
        store.sendCoins(request());
        await settle();
        expect(store.error).toBe(true);
        expect(store.onchainSendInFlight).toBe(false);

        sendCoins.mockResolvedValue({ txid: 'abc' });
        store.sendCoins(request());
        await settle();
        expect(sendCoins).toHaveBeenCalledTimes(2);
        expect(store.txid).toBe('abc');
    });

    it('releases the guard once an unknown outcome is shown', async () => {
        sendCoins.mockRejectedValue(new Error('Request timeout'));
        getTransactions.mockResolvedValue({ transactions: [] });
        const store = newStore();
        store.sendCoins(request());
        await settle();

        expect(store.sendOutcomeUnknown).toBe(true);
        expect(store.onchainSendInFlight).toBe(false);
    });

    it('refuses a second batched send while the first is being published', async () => {
        publishTransaction.mockReturnValue(new Promise(() => undefined));
        const store = newStore();
        store.sendCoins(batchedRequest());
        await jest.advanceTimersByTimeAsync(0);
        expect(publishTransaction).toHaveBeenCalledTimes(1);

        store.sendCoins(batchedRequest());
        await settle();
        expect(fundPsbt).toHaveBeenCalledTimes(1);
        expect(store.onchainSendInFlight).toBe(true);
    });

    it('releases the guard once a batched send is published', async () => {
        publishTransaction.mockResolvedValue({});
        const store = newStore();
        store.sendCoins(batchedRequest());
        await settle();
        expect(store.publishSuccess).toBe(true);
        expect(store.onchainSendInFlight).toBe(false);

        store.sendCoins(batchedRequest());
        await settle();
        expect(fundPsbt).toHaveBeenCalledTimes(2);
    });

    it('releases the guard when an external account PSBT is funded', async () => {
        const store = newStore();
        store.sendCoins({ ...batchedRequest(), account: 'external' });
        await settle();

        expect(store.funded_psbt).not.toBe('');
        expect(finalizePsbt).not.toHaveBeenCalled();
        expect(store.onchainSendInFlight).toBe(false);
    });

    it('releases the guard when the dispatch throws synchronously', async () => {
        sendCoins.mockImplementationOnce(() => {
            throw new Error('not connected');
        });
        const store = newStore();
        expect(() => store.sendCoins(request())).not.toThrow();
        expect(store.error).toBe(true);
        // the throw's own text is not the node's answer
        expect(store.error_msg).toBe('error.sendingPayment');
        expect(store.loading).toBe(false);
        expect(store.onchainSendInFlight).toBe(false);

        sendCoins.mockResolvedValue({ txid: 'abc' });
        store.sendCoins(request());
        await settle();
        expect(sendCoins).toHaveBeenCalledTimes(2);
        expect(store.txid).toBe('abc');
    });

    it('shows an error, not a success, on a backend without sendCoins', async () => {
        // the dispatcher returns false when the backend lacks the method
        sendCoins.mockReturnValueOnce(false);
        const store = newStore();
        store.sendCoins(request());
        await settle();

        expect(store.error).toBe(true);
        expect(store.error_msg).toBe('error.sendingPayment');
        expect(store.publishSuccess).toBe(false);
        expect(store.onchainSendInFlight).toBe(false);
    });

    it('releases the guard when funding a batched send throws synchronously', async () => {
        fundPsbt.mockReturnValueOnce(false);
        const store = newStore();
        store.sendCoins(batchedRequest());
        expect(store.error).toBe(true);
        expect(store.crafting).toBe(false);
        expect(store.onchainSendInFlight).toBe(false);

        publishTransaction.mockResolvedValue({});
        store.sendCoins(batchedRequest());
        await settle();
        expect(fundPsbt).toHaveBeenCalledTimes(2);
        expect(store.publishSuccess).toBe(true);
    });

    it('keeps the guard across a reset until the pending send settles', async () => {
        let answer: (data: any) => void = () => undefined;
        sendCoins.mockReturnValueOnce(
            new Promise((resolve) => {
                answer = resolve;
            })
        );
        const store = newStore();
        store.sendCoins(request());
        store.reset();
        expect(store.onchainSendInFlight).toBe(true);

        // the earlier send may still go out, so a send after the reset is
        // refused until it answers
        store.sendCoins(request());
        expect(sendCoins).toHaveBeenCalledTimes(1);

        answer({ txid: 'old' });
        await settle();
        expect(store.onchainSendInFlight).toBe(false);
        expect(store.txid).toBe(null);

        sendCoins.mockReturnValueOnce(new Promise(() => undefined));
        store.sendCoins(request());
        expect(sendCoins).toHaveBeenCalledTimes(2);
        expect(store.onchainSendInFlight).toBe(true);
    });

    describe('backstop', () => {
        it('ends a send the node never answers as an unknown outcome', async () => {
            sendCoins.mockReturnValueOnce(new Promise(() => undefined));
            const store = newStore();
            store.sendCoins(request());

            await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS - 1);
            expect(store.onchainSendInFlight).toBe(true);
            expect(store.loading).toBe(true);

            await jest.advanceTimersByTimeAsync(1);
            expect(store.onchainSendInFlight).toBe(false);
            expect(store.loading).toBe(false);
            expect(store.error).toBe(true);
            expect(store.sendOutcomeUnknown).toBe(true);
            expect(store.error_msg).toBe(
                'stores.TransactionsStore.sendNoAnswer'
            );

            sendCoins.mockResolvedValueOnce({ txid: 'next' });
            store.sendCoins(request());
            await settle();
            expect(sendCoins).toHaveBeenCalledTimes(2);
            expect(store.txid).toBe('next');
        });

        it('ends a batched send stuck in funding', async () => {
            fundPsbt.mockReturnValueOnce(new Promise(() => undefined));
            const store = newStore();
            store.sendCoins(batchedRequest());
            expect(store.crafting).toBe(true);

            await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);
            expect(store.crafting).toBe(false);
            expect(store.sendOutcomeUnknown).toBe(true);
            expect(store.onchainSendInFlight).toBe(false);
        });

        it('drops the late answer of a send it ended', async () => {
            let answer: (data: any) => void = () => undefined;
            sendCoins.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            const store = newStore();
            store.sendCoins(request());
            await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);

            answer({ txid: 'late' });
            await settle();
            expect(store.txid).toBe(null);
            expect(store.publishSuccess).toBe(false);
            expect(store.sendOutcomeUnknown).toBe(true);
        });

        it("keeps the next send's guard when the ended send answers", async () => {
            let answer: (data: any) => void = () => undefined;
            sendCoins.mockReturnValueOnce(
                new Promise((resolve) => {
                    answer = resolve;
                })
            );
            const store = newStore();
            store.sendCoins(request());
            await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);

            sendCoins.mockReturnValueOnce(new Promise(() => undefined));
            store.sendCoins(request());
            expect(sendCoins).toHaveBeenCalledTimes(2);

            answer({ txid: 'late' });
            await settle();
            expect(store.onchainSendInFlight).toBe(true);
            store.sendCoins(request());
            expect(sendCoins).toHaveBeenCalledTimes(2);
        });

        it('leaves a send that answered in time alone', async () => {
            sendCoins.mockResolvedValueOnce({ txid: 'abc' });
            const store = newStore();
            store.sendCoins(request());
            await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);

            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('abc');
            expect(store.error).toBe(false);
            expect(store.sendOutcomeUnknown).toBe(false);
        });

        it("only releases the guard after a reset, leaving the next wallet's screen alone", async () => {
            sendCoins.mockReturnValueOnce(new Promise(() => undefined));
            const store = newStore();
            store.sendCoins(request());
            store.reset();

            await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);
            expect(store.onchainSendInFlight).toBe(false);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.sendOutcomeUnknown).toBe(false);
        });

        describe('after a Lightning send', () => {
            beforeEach(() => {
                payLightningInvoice.mockReset();
            });

            it("leaves the Lightning payment's outcome on screen", async () => {
                sendCoins.mockReturnValueOnce(new Promise(() => undefined));
                const store = newStore();
                store.sendCoins(request());
                payLightningInvoice.mockResolvedValueOnce({
                    status: 'SUCCEEDED'
                });
                store.sendPayment({ payment_request: 'lnbc1' });
                await jest.advanceTimersByTimeAsync(0);
                expect(store.status).toBe('SUCCEEDED');

                await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);
                expect(store.onchainSendInFlight).toBe(false);
                expect(store.error).toBe(false);
                expect(store.error_msg).toBe(null);
                expect(store.sendOutcomeUnknown).toBe(false);
                expect(store.status).toBe('SUCCEEDED');
            });

            it('leaves a Lightning payment that is still out loading', async () => {
                fundPsbt.mockReturnValueOnce(new Promise(() => undefined));
                const store = newStore();
                store.sendCoins(batchedRequest());
                payLightningInvoice.mockReturnValueOnce(
                    new Promise(() => undefined)
                );
                store.sendPayment({ payment_request: 'lnbc1' });

                await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);
                expect(store.onchainSendInFlight).toBe(false);
                expect(store.crafting).toBe(false);
                expect(store.loading).toBe(true);
                expect(store.error).toBe(false);
            });

            it('drops the late answer of the send it ended', async () => {
                let answer: (data: any) => void = () => undefined;
                sendCoins.mockReturnValueOnce(
                    new Promise((resolve) => {
                        answer = resolve;
                    })
                );
                const store = newStore();
                store.sendCoins(request());
                payLightningInvoice.mockReturnValueOnce(
                    new Promise(() => undefined)
                );
                store.sendPayment({ payment_request: 'lnbc1' });
                await jest.advanceTimersByTimeAsync(ONCHAIN_SEND_BACKSTOP_MS);

                answer({ txid: 'late' });
                await settle();
                expect(store.loading).toBe(true);
                expect(store.txid).toBe(null);
                expect(store.publishSuccess).toBe(false);
            });
        });
    });
});

// SendingOnChain and SendingLightning read the same error, error_msg and
// loading. The user can leave either screen while its send is still out
// (Android's back button on SendingOnChain, the pending exit on
// SendingLightning) and start the other kind of send. The earlier send's
// late result must then leave the later send's screen alone (#5940).
describe('TransactionsStore send screens shared by on-chain and Lightning sends', () => {
    const batchedRequest = (account = 'default') => ({
        ...request(),
        account,
        additional_outputs: [
            { address: 'bc1qsecond', amount: '5000', satAmount: '5000' }
        ]
    });
    // on LND a keysend's hash is known before dispatch, so it is tracked
    const keysend = () => ({ pubkey: '02' + 'ab'.repeat(32), amount: '1000' });
    const nodeRefusal = 'insufficient funds available to construct transaction';

    const deferred = () => {
        let resolve!: (value: any) => void;
        let reject!: (err: any) => void;
        const promise = new Promise((res, rej) => {
            resolve = res;
            reject = rej;
        });
        return { promise, resolve, reject };
    };

    beforeEach(() => {
        jest.useFakeTimers();
        isLNDBased.mockReset().mockReturnValue(true);
        sendCoins.mockReset();
        getTransactions.mockReset();
        fundPsbt.mockReset().mockResolvedValue({ funded_psbt: 'cHNidP8B' });
        finalizePsbt.mockReset().mockResolvedValue({ raw_final_tx: '0200' });
        publishTransaction.mockReset();
        payLightningInvoice.mockReset();
        lookupPayment.mockReset();
        fundingStateStep.mockReset();
        supportsPaymentLookup.mockReset().mockReturnValue(false);
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    describe('a Lightning payment started while an on-chain send is out', () => {
        type OnchainCase = {
            request: () => any;
            // which call holds the on-chain send until the payment is sent
            held: jest.Mock;
            setup?: () => void;
            end: (held: ReturnType<typeof deferred>) => void;
            published?: boolean;
        };

        const cases: Array<[string, OnchainCase]> = [
            [
                'sent',
                {
                    request,
                    held: sendCoins,
                    end: (held) => held.resolve({ txid: 'abc' })
                }
            ],
            [
                'refused by the node',
                {
                    request,
                    held: sendCoins,
                    end: (held) => held.reject(lndError(nodeRefusal))
                }
            ],
            [
                'timed out and not found',
                {
                    request,
                    held: sendCoins,
                    setup: () =>
                        getTransactions.mockResolvedValue({
                            transactions: []
                        }),
                    end: (held) => held.reject(new Error('Request timeout'))
                }
            ],
            [
                'batched and published',
                {
                    request: () => batchedRequest(),
                    held: fundPsbt,
                    setup: () => publishTransaction.mockResolvedValue({}),
                    end: (held) => held.resolve({ funded_psbt: 'cHNidP8B' }),
                    published: true
                }
            ],
            [
                'batched and refused by the publish',
                {
                    request: () => batchedRequest(),
                    held: fundPsbt,
                    setup: () =>
                        publishTransaction.mockResolvedValue({
                            publish_error: 'txn-mempool-conflict'
                        }),
                    end: (held) => held.resolve({ funded_psbt: 'cHNidP8B' }),
                    published: true
                }
            ],
            [
                'batched and its publish refused by the node',
                {
                    request: () => batchedRequest(),
                    held: fundPsbt,
                    setup: () =>
                        publishTransaction.mockRejectedValue(
                            lndError('bad-txns-inputs-missingorspent')
                        ),
                    end: (held) => held.resolve({ funded_psbt: 'cHNidP8B' }),
                    published: true
                }
            ],
            [
                'batched and its publish timed out and not found',
                {
                    request: () => batchedRequest(),
                    held: fundPsbt,
                    setup: () => {
                        publishTransaction.mockRejectedValue(
                            new Error('Request timeout')
                        );
                        getTransactions.mockResolvedValue({
                            transactions: []
                        });
                    },
                    end: (held) => held.resolve({ funded_psbt: 'cHNidP8B' }),
                    published: true
                }
            ],
            [
                'batched and its publish timed out but found',
                {
                    request: () => batchedRequest(),
                    held: fundPsbt,
                    setup: () => {
                        publishTransaction.mockRejectedValue(
                            new Error('Request timeout')
                        );
                        getTransactions.mockResolvedValue({
                            transactions: [{ tx_hash: 'batchtxid' }]
                        });
                    },
                    end: (held) => held.resolve({ funded_psbt: 'cHNidP8B' }),
                    published: true
                }
            ],
            [
                'batched and its finalize failed',
                {
                    request: () => batchedRequest(),
                    held: fundPsbt,
                    setup: () =>
                        finalizePsbt.mockRejectedValue(
                            new Error('finalize failed')
                        ),
                    end: (held) => held.resolve({ funded_psbt: 'cHNidP8B' })
                }
            ],
            [
                'batched and its funding failed',
                {
                    request: () => batchedRequest(),
                    held: fundPsbt,
                    end: (held) => held.reject(new Error('insufficient funds'))
                }
            ],
            [
                'funded for an external account',
                {
                    request: () => batchedRequest('imported'),
                    held: fundPsbt,
                    end: (held) => held.resolve({ funded_psbt: 'cHNidP8B' })
                }
            ]
        ];

        it.each(cases)(
            "keeps the payment's success on screen when the on-chain send ends: %s",
            async (_name, c) => {
                const held = deferred();
                c.held.mockReturnValueOnce(held.promise);
                c.setup?.();
                const store = newStore();
                store.sendCoins(c.request());

                payLightningInvoice.mockResolvedValueOnce({
                    status: 'SUCCEEDED'
                });
                store.sendPayment({ payment_request: 'lnbc1' });
                await jest.advanceTimersByTimeAsync(0);
                expect(store.status).toBe('SUCCEEDED');
                expect(store.loading).toBe(false);

                c.end(held);
                await settle();

                // the on-chain send went its own way to the end
                expect(store.onchainSendInFlight).toBe(false);
                if (c.published) {
                    expect(publishTransaction).toHaveBeenCalledTimes(1);
                }
                // and left the payment's screen alone
                expect(store.status).toBe('SUCCEEDED');
                expect(store.loading).toBe(false);
                expect(store.error).toBe(false);
                expect(store.error_msg).toBe(null);
                expect(store.publishSuccess).toBe(false);
                expect(store.sendOutcomeUnknown).toBe(false);
                expect(store.txid).toBe(null);
                expect(store.funded_psbt).toBe('');
            }
        );

        it('leaves a payment that is still out loading when the on-chain send is sent', async () => {
            const held = deferred();
            sendCoins.mockReturnValueOnce(held.promise);
            const store = newStore();
            store.sendCoins(request());
            payLightningInvoice.mockReturnValueOnce(
                new Promise(() => undefined)
            );
            store.sendPayment({ payment_request: 'lnbc1' });

            held.resolve({ txid: 'abc' });
            await settle();

            expect(store.loading).toBe(true);
            expect(store.publishSuccess).toBe(false);
            expect(store.txid).toBe(null);
            // the balance still takes the send in
            expect(
                (store.balanceStore.getCombinedBalance as jest.Mock).mock.calls
            ).toHaveLength(1);
        });

        it('takes the screens over when held back by the graph sync prompt', async () => {
            const held = deferred();
            sendCoins.mockReturnValueOnce(held.promise);
            const store = newStore();
            store.sendCoins(request());

            (checkGraphSyncBeforePayment as jest.Mock).mockImplementationOnce(
                (_settings: any, _impl: any, paymentData: any, s: any) => {
                    s.pendingPaymentData = paymentData;
                    s.showGraphSyncPrompt = true;
                    return false;
                }
            );
            store.sendPayment({ payment_request: 'lnbc1' });

            held.reject(lndError(nodeRefusal));
            await settle();

            expect(store.onchainSendInFlight).toBe(false);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(true);
        });
    });

    describe('an on-chain send started while a Lightning payment is out', () => {
        const cases: Array<
            [string, (held: ReturnType<typeof deferred>) => void]
        > = [
            [
                'failed',
                (held) =>
                    held.resolve({
                        status: 'FAILED',
                        failure_reason:
                            'FAILURE_REASON_INCORRECT_PAYMENT_DETAILS'
                    })
            ],
            ['succeeded', (held) => held.resolve({ status: 'SUCCEEDED' })],
            ['rejected', (held) => held.reject(new Error('no route'))],
            [
                'timed out with nothing to track',
                (held) => held.resolve({ payment_timed_out: true })
            ]
        ];

        it.each(cases)(
            "keeps the on-chain send's screen when the payment ends: %s",
            async (_name, end) => {
                const payment = deferred();
                payLightningInvoice.mockReturnValueOnce(payment.promise);
                const store = newStore();
                store.sendPayment({ payment_request: 'lnbc1' });

                const send = deferred();
                sendCoins.mockReturnValueOnce(send.promise);
                store.sendCoins(request());

                end(payment);
                await jest.advanceTimersByTimeAsync(0);

                // its guard is released, its result goes nowhere
                expect(store.paymentInFlight).toBe(false);
                expect(store.loading).toBe(true);
                expect(store.error).toBe(false);
                expect(store.error_msg).toBe(null);
                expect(store.status).toBe(null);
                expect(store.payment_error).toBe(null);
                expect(store.paymentRejectedByRecipient).toBe(false);
                expect(store.paymentOutcomeUnverified).toBe(false);

                send.resolve({ txid: 'abc' });
                await settle();

                expect(store.publishSuccess).toBe(true);
                expect(store.txid).toBe('abc');
                expect(store.loading).toBe(false);
                expect(store.error).toBe(false);
            }
        );

        it('keeps the on-chain screen when the payment is reported in flight', async () => {
            supportsPaymentLookup.mockReturnValue(true);
            lookupPayment.mockReturnValue(new Promise(() => undefined));
            const payment = deferred();
            payLightningInvoice.mockReturnValueOnce(payment.promise);
            const store = newStore();
            store.sendPayment(keysend());

            sendCoins.mockReturnValueOnce(new Promise(() => undefined));
            store.sendCoins(request());

            payment.resolve({ status: 'IN_FLIGHT' });
            await jest.advanceTimersByTimeAsync(0);

            // tracked, with the guard held
            expect(lookupPayment).toHaveBeenCalledTimes(1);
            expect(store.paymentInFlight).toBe(true);
            expect(store.paymentInFlightConfirmed).toBe(true);
            // but not on the on-chain send's screen
            expect(store.status).toBe(null);
            expect(store.loading).toBe(true);
        });

        it('keeps an on-chain error on screen while tracking finds the payment failed', async () => {
            supportsPaymentLookup.mockReturnValue(true);
            payLightningInvoice.mockResolvedValueOnce({ status: 'IN_FLIGHT' });
            lookupPayment
                .mockResolvedValueOnce({ status: 'IN_FLIGHT' })
                .mockResolvedValueOnce({ status: 'IN_FLIGHT' })
                .mockResolvedValueOnce({ status: 'FAILED' });
            const store = newStore();
            store.sendPayment(keysend());
            await jest.advanceTimersByTimeAsync(0);
            expect(store.status).toBe('IN_FLIGHT');
            expect(store.paymentInFlight).toBe(true);

            sendCoins.mockRejectedValueOnce(lndError(nodeRefusal));
            store.sendCoins(request());
            await jest.advanceTimersByTimeAsync(0);
            expect(store.error_msg).toBe(nodeRefusal);

            // still in flight
            await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_POLL_MS);
            expect(lookupPayment).toHaveBeenCalledTimes(2);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe(nodeRefusal);

            // failed, with no reason on record
            await jest.advanceTimersByTimeAsync(PAYMENT_TRACK_POLL_MS);
            expect(lookupPayment).toHaveBeenCalledTimes(3);
            expect(store.paymentInFlight).toBe(false);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe(nodeRefusal);
            expect(store.payment_error).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('does not report a payment tracking found never sent on the on-chain screen', async () => {
            supportsPaymentLookup.mockReturnValue(true);
            // the node answers and has no record of it
            lookupPayment.mockResolvedValue(null);
            payLightningInvoice.mockRejectedValueOnce(
                new Error('socket hang up')
            );
            const store = newStore();
            store.sendPayment(keysend());
            await jest.advanceTimersByTimeAsync(0);
            expect(store.error).toBe(true);
            expect(store.paymentInFlight).toBe(true);

            sendCoins.mockResolvedValueOnce({ txid: 'abc' });
            store.sendCoins(request());
            await jest.advanceTimersByTimeAsync(0);
            expect(store.publishSuccess).toBe(true);
            expect(store.error).toBe(false);

            await jest.advanceTimersByTimeAsync(2 * PAYMENT_TRACK_POLL_MS);
            expect(lookupPayment).toHaveBeenCalledTimes(3);
            expect(store.paymentInFlight).toBe(false);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.publishSuccess).toBe(true);
        });

        it('takes the screens over for a broadcast started from TxHex', async () => {
            const payment = deferred();
            payLightningInvoice.mockReturnValueOnce(payment.promise);
            const store = newStore();
            store.sendPayment({ payment_request: 'lnbc1' });

            publishTransaction.mockResolvedValueOnce({});
            await expect(store.broadcast('0200')).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);

            payment.reject(new Error('no route'));
            await jest.advanceTimersByTimeAsync(0);
            expect(store.paymentInFlight).toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.error).toBe(false);
            expect(store.loading).toBe(false);
        });

        it('clears a previous payment error when a standalone TxHex broadcast takes over', async () => {
            payLightningInvoice.mockRejectedValueOnce(new Error('no route'));
            const store = newStore();
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('no route');

            publishTransaction.mockResolvedValueOnce({});
            await expect(store.broadcast('0200')).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('batchtxid');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        const publishAnswers: Array<
            [string, (published: ReturnType<typeof deferred>) => void]
        > = [
            ['accepted', (published) => published.resolve({})],
            [
                'refused with publish_error',
                (published) =>
                    published.resolve({
                        publish_error: 'bad-txns-inputs-missingorspent'
                    })
            ],
            [
                'rejected by the node',
                (published) =>
                    published.reject(lndError('bad-txns-inputs-missingorspent'))
            ],
            [
                'timed out and not found',
                (published) => {
                    getTransactions.mockResolvedValue({ transactions: [] });
                    published.reject(new Error('Request timeout'));
                }
            ],
            [
                'timed out and found',
                (published) => {
                    getTransactions.mockResolvedValue({
                        transactions: [{ tx_hash: 'batchtxid' }]
                    });
                    published.reject(new Error('Request timeout'));
                }
            ]
        ];

        it.each(publishAnswers)(
            'reports a superseded TxHex broadcast as not applied when %s',
            async (_name, answer) => {
                const published = deferred();
                publishTransaction.mockReturnValueOnce(published.promise);
                const store = newStore();
                const broadcasting = store.broadcast('0200');
                expect(store.loading).toBe(true);

                payLightningInvoice.mockReturnValueOnce(
                    new Promise(() => undefined)
                );
                store.sendPayment({ payment_request: 'lnbc1' });

                answer(published);
                await settle();
                await expect(broadcasting).resolves.toBe(false);
                expect(store.loading).toBe(true);
                expect(store.publishSuccess).toBe(false);
                expect(store.txid).toBeFalsy();
                expect(store.error).toBe(false);
                expect(store.error_msg).toBe(null);
            }
        );

        const mempoolAnswers: Array<
            [string, (fetched: ReturnType<typeof deferred>) => void]
        > = [
            [
                'accepted',
                (fetched) =>
                    fetched.resolve({
                        info: () => ({ status: 200 }),
                        data: 'mempooltxid'
                    })
            ],
            [
                'refused',
                (fetched) =>
                    fetched.resolve({
                        info: () => ({ status: 400 }),
                        data: 'bad-txns-inputs-missingorspent'
                    })
            ],
            [
                'unreachable',
                (fetched) => fetched.reject(new Error('Network request failed'))
            ]
        ];

        it.each(mempoolAnswers)(
            'leaves a later payment alone when a TxHex broadcast through mempool.space is %s',
            async (_name, answer) => {
                // a backend without publishTransaction
                getClass.mockReturnValueOnce({});
                const fetched = deferred();
                blobFetch.mockReturnValueOnce(fetched.promise);
                const store = newStore();
                const broadcasting = store.broadcast('0200');
                expect(store.loading).toBe(true);

                payLightningInvoice.mockReturnValueOnce(
                    new Promise(() => undefined)
                );
                store.sendPayment({ payment_request: 'lnbc1' });

                answer(fetched);
                await expect(broadcasting).resolves.toBe(false);
                expect(store.loading).toBe(true);
                expect(store.publishSuccess).toBe(false);
                expect(store.txid).toBeFalsy();
                expect(store.error).toBe(false);
                expect(store.error_msg).toBe(null);
            }
        );

        it('takes the screens over for a PSBT finalized from the PSBT screen', async () => {
            const payment = deferred();
            payLightningInvoice.mockReturnValueOnce(payment.promise);
            const store = newStore();
            store.sendPayment({ payment_request: 'lnbc1' });

            publishTransaction.mockResolvedValueOnce({});
            await store.finalizePsbtAndBroadcast('cHNidP8B', true);
            await jest.advanceTimersByTimeAsync(0);
            expect(store.publishSuccess).toBe(true);

            payment.reject(new Error('no route'));
            await jest.advanceTimersByTimeAsync(0);
            expect(store.publishSuccess).toBe(true);
            expect(store.error).toBe(false);
            expect(store.loading).toBe(false);
        });

        it('clears a previous payment error when a standalone PSBT finalize takes over', async () => {
            payLightningInvoice.mockRejectedValueOnce(new Error('no route'));
            const store = newStore();
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('no route');

            publishTransaction.mockResolvedValueOnce({});
            await store.finalizePsbtAndBroadcast('cHNidP8B', true);
            await jest.advanceTimersByTimeAsync(0);
            expect(store.publishSuccess).toBe(true);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('keeps loading when an earlier in-flight payment is released while an on-chain send is waiting', async () => {
            supportsPaymentLookup.mockReturnValue(true);
            payLightningInvoice.mockResolvedValueOnce({ status: 'IN_FLIGHT' });
            lookupPayment.mockReturnValueOnce(new Promise(() => undefined));
            const store = newStore();
            store.sendPayment(keysend());
            await jest.advanceTimersByTimeAsync(0);
            expect(store.paymentInFlight).toBe(true);
            expect(store.paymentInFlightConfirmed).toBe(true);

            const send = deferred();
            sendCoins.mockReturnValueOnce(send.promise);
            store.sendCoins(request());
            expect(store.loading).toBe(true);

            expect(store.releasePaymentInFlight()).toBe(true);
            expect(store.paymentInFlight).toBe(false);
            expect(store.loading).toBe(true);

            send.resolve({ txid: 'abc' });
            await settle();
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('abc');
            expect(store.loading).toBe(false);
            expect(store.error).toBe(false);
        });

        it('does not let a held payment take the screens over while another payment is in flight', async () => {
            const payment = deferred();
            payLightningInvoice.mockReturnValueOnce(payment.promise);
            const store = newStore();
            store.sendPayment({ payment_request: 'lnbc1' });

            const send = deferred();
            sendCoins.mockReturnValueOnce(send.promise);
            store.sendCoins(request());

            (checkGraphSyncBeforePayment as jest.Mock).mockImplementationOnce(
                (_settings: any, _impl: any, paymentData: any, s: any) => {
                    s.pendingPaymentData = paymentData;
                    s.showGraphSyncPrompt = true;
                    return false;
                }
            );
            store.sendPayment({ payment_request: 'lnbc2' });
            await store.proceedWithPayment();
            expect(payLightningInvoice).toHaveBeenCalledTimes(1);

            send.resolve({ txid: 'abc' });
            await settle();
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('abc');
            expect(store.loading).toBe(false);
            expect(store.error).toBe(false);

            payment.reject(new Error('no route'));
            await jest.advanceTimersByTimeAsync(0);
            expect(store.paymentInFlight).toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.error).toBe(false);
            expect(store.loading).toBe(false);
        });

        it('does not let a dismissed graph sync prompt overwrite the on-chain screen after an earlier payment settles', async () => {
            const payment = deferred();
            payLightningInvoice.mockReturnValueOnce(payment.promise);
            const store = newStore();
            store.sendPayment({ payment_request: 'lnbc1' });

            const send = deferred();
            sendCoins.mockReturnValueOnce(send.promise);
            store.sendCoins(request());

            (checkGraphSyncBeforePayment as jest.Mock).mockImplementationOnce(
                (_settings: any, _impl: any, paymentData: any, s: any) => {
                    s.pendingPaymentData = paymentData;
                    s.showGraphSyncPrompt = true;
                    return false;
                }
            );
            store.sendPayment({ payment_request: 'lnbc2' });

            payment.resolve({ status: 'SUCCEEDED' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.paymentInFlight).toBe(false);
            expect(store.loading).toBe(true);

            store.hideGraphSyncPrompt();
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(true);

            send.resolve({ txid: 'abc' });
            await settle();
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('abc');
            expect(store.loading).toBe(false);
            expect(store.error).toBe(false);
        });
    });

    describe('reset', () => {
        it('clears the send screen owner on reset', () => {
            sendCoins.mockReturnValueOnce(new Promise(() => undefined));
            const store = newStore();
            store.sendCoins(request());

            store.reset();

            store.handlePayment({ status: 'SUCCEEDED' });
            expect(store.status).toBe('SUCCEEDED');
            expect(store.loading).toBe(false);
        });
    });

    describe('a coin control send started after a Lightning payment', () => {
        // dispatchSendCoins takes the screens over before it branches to the
        // coin control path, so a payment that had them does not hide its
        // result
        const payFirst = async (store: ReturnType<typeof newStore>) => {
            payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.status).toBe('SUCCEEDED');
        };

        it('shows a batched send it published', async () => {
            publishTransaction.mockResolvedValue({});
            const store = newStore();
            await payFirst(store);

            store.sendCoins(batchedRequest());
            await settle();

            expect(publishTransaction).toHaveBeenCalledTimes(1);
            expect(store.publishSuccess).toBe(true);
            expect(store.loading).toBe(false);
            expect(store.error).toBe(false);
        });

        it('shows the funded PSBT of an external account send', async () => {
            const store = newStore();
            await payFirst(store);

            store.sendCoins(batchedRequest('external'));
            await settle();

            expect(store.funded_psbt).toBe('cHNidP8B');
            expect(store.loading).toBe(false);
        });

        it('shows a batched send whose funding failed', async () => {
            fundPsbt.mockRejectedValue(new Error('insufficient funds'));
            const store = newStore();
            await payFirst(store);

            store.sendCoins(batchedRequest());
            await settle();

            expect(store.error).toBe(true);
            expect(store.loading).toBe(false);
        });
    });

    describe('channel funding finalize', () => {
        const newChannelStore = () =>
            new TransactionsStore(
                { implementation: 'lnd', settings: {} } as any,
                { nodeInfo: { currentBlockHeight: 800000 } } as any,
                {
                    resetOpenChannel: jest.fn(),
                    resetFinalizedChannels: jest.fn(),
                    pending_chan_ids: ['chan']
                } as any,
                { getCombinedBalance: jest.fn() } as any,
                { checkAndTriggerRatingModal: jest.fn() } as any
            );

        it('takes the screens over from a Lightning payment that is out', async () => {
            const payment = deferred();
            payLightningInvoice.mockReturnValueOnce(payment.promise);
            const store = newChannelStore();
            store.sendPayment({ payment_request: 'lnbc1' });

            fundingStateStep.mockResolvedValueOnce({});
            await expect(
                store.finalizeTxHexAndBroadcastChannel('0200', ['chan'])
            ).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);

            payment.reject(new Error('no route'));
            await jest.advanceTimersByTimeAsync(0);
            expect(store.publishSuccess).toBe(true);
            expect(store.error).toBe(false);
            expect(store.loading).toBe(false);
        });

        it('clears a previous payment error when a standalone PSBT finalize takes over', async () => {
            payLightningInvoice.mockRejectedValueOnce(new Error('no route'));
            const store = newStore();
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('no route');

            publishTransaction.mockResolvedValueOnce({});
            await store.finalizePsbtAndBroadcast('cHNidP8B', true);
            await jest.advanceTimersByTimeAsync(0);
            expect(store.publishSuccess).toBe(true);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('keeps loading when an earlier in-flight payment is released while an on-chain send is waiting', async () => {
            supportsPaymentLookup.mockReturnValue(true);
            payLightningInvoice.mockResolvedValueOnce({ status: 'IN_FLIGHT' });
            lookupPayment.mockReturnValueOnce(new Promise(() => undefined));
            const store = newStore();
            store.sendPayment(keysend());
            await jest.advanceTimersByTimeAsync(0);
            expect(store.paymentInFlight).toBe(true);
            expect(store.paymentInFlightConfirmed).toBe(true);

            const send = deferred();
            sendCoins.mockReturnValueOnce(send.promise);
            store.sendCoins(request());
            expect(store.loading).toBe(true);

            expect(store.releasePaymentInFlight()).toBe(true);
            expect(store.paymentInFlight).toBe(false);
            expect(store.loading).toBe(true);

            send.resolve({ txid: 'abc' });
            await settle();
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('abc');
            expect(store.loading).toBe(false);
            expect(store.error).toBe(false);
        });

        it('drops its result once a Lightning payment has the screens', async () => {
            const step = deferred();
            fundingStateStep.mockReturnValueOnce(step.promise);
            const store = newChannelStore();
            const finalized = store.finalizeTxHexAndBroadcastChannel('0200', [
                'chan'
            ]);

            payLightningInvoice.mockReturnValueOnce(
                new Promise(() => undefined)
            );
            store.sendPayment({ payment_request: 'lnbc1' });

            step.resolve({});
            await expect(finalized).resolves.toBe(false);
            expect(store.publishSuccess).toBe(false);
            expect(store.txid).toBe(null);
            expect(store.loading).toBe(true);
            // the funded channels are still done with
            expect(
                (store.channelsStore.resetFinalizedChannels as jest.Mock).mock
                    .calls
            ).toHaveLength(1);
        });
    });

    describe('screen ownership generation across foreground operations', () => {
        const newChannelStore = () =>
            new TransactionsStore(
                { implementation: 'lnd', settings: {} } as any,
                { nodeInfo: { currentBlockHeight: 800000 } } as any,
                {
                    resetOpenChannel: jest.fn(),
                    resetFinalizedChannels: jest.fn(),
                    pending_chan_ids: ['chan']
                } as any,
                { getCombinedBalance: jest.fn() } as any,
                { checkAndTriggerRatingModal: jest.fn() } as any
            );

        it('drops a superseded standalone broadcast after Lightning and a newer standalone broadcast', async () => {
            const pubA = deferred();
            publishTransaction.mockReturnValueOnce(pubA.promise);
            const store = newStore();
            const broadcastA = store.broadcast('0201');
            expect(store.loading).toBe(true);

            payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.status).toBe('SUCCEEDED');

            publishTransaction.mockResolvedValueOnce({});
            await expect(store.broadcast('0202')).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.loading).toBe(false);

            pubA.resolve({ publish_error: 'bad-txns-inputs-missingorspent' });
            await expect(broadcastA).resolves.toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('drops a superseded standalone broadcast when a newer standalone broadcast succeeds directly', async () => {
            const pubA = deferred();
            publishTransaction.mockReturnValueOnce(pubA.promise);
            const store = newStore();
            const broadcastA = store.broadcast('0201');

            publishTransaction.mockResolvedValueOnce({});
            await expect(store.broadcast('0202')).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');

            pubA.resolve({});
            await expect(broadcastA).resolves.toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.loading).toBe(false);
        });

        it('drops a superseded standalone PSBT finalize (defaultAccount) error after Lightning and a newer PSBT finalize', async () => {
            const finalizeA = deferred();
            finalizePsbt.mockReturnValueOnce(finalizeA.promise);
            const store = newStore();
            const psbtA = store.finalizePsbtAndBroadcast('psbtA', true);

            payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.status).toBe('SUCCEEDED');

            finalizePsbt.mockResolvedValueOnce({ raw_final_tx: '0202' });
            publishTransaction.mockResolvedValueOnce({});
            await expect(
                store.finalizePsbtAndBroadcast('psbtB', true)
            ).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');

            finalizeA.reject(new Error('finalize failed'));
            await psbtA;
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('drops a superseded standalone PSBT finalize (defaultAccount) broadcast after Lightning and a newer PSBT finalize', async () => {
            const finalizeA = deferred();
            finalizePsbt.mockReturnValueOnce(finalizeA.promise);
            const store = newStore();
            const psbtA = store.finalizePsbtAndBroadcast('psbtA', true);

            payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.status).toBe('SUCCEEDED');

            finalizePsbt.mockResolvedValueOnce({ raw_final_tx: '0202' });
            publishTransaction.mockResolvedValueOnce({});
            await expect(
                store.finalizePsbtAndBroadcast('psbtB', true)
            ).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');

            publishTransaction.mockResolvedValueOnce({
                publish_error: 'bad-txns-inputs-missingorspent'
            });
            finalizeA.resolve({ raw_final_tx: '0201' });
            await expect(psbtA).resolves.toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('drops a superseded standalone PSBT finalize (PSBT screen path) after Lightning and a newer PSBT finalize', async () => {
            const pubA = deferred();
            publishTransaction.mockReturnValueOnce(pubA.promise);
            const store = newStore();
            await store.finalizePsbtAndBroadcast('psbtA');
            expect(store.loading).toBe(true);

            payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);
            expect(store.status).toBe('SUCCEEDED');

            publishTransaction.mockResolvedValueOnce({});
            await store.finalizePsbtAndBroadcast('psbtB');
            await settle();
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-psbtB');
            expect(store.error).toBe(false);
            expect(store.loading).toBe(false);

            pubA.resolve({ publish_error: 'bad-txns-inputs-missingorspent' });
            await settle();
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-psbtB');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('does not let an earlier sendCoins overwrite a later standalone broadcast', async () => {
            const send = deferred();
            sendCoins.mockReturnValueOnce(send.promise);
            const store = newStore();
            store.sendCoins(request());

            payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);

            publishTransaction.mockResolvedValueOnce({});
            await expect(store.broadcast('0202')).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');

            send.reject(lndError(nodeRefusal));
            await settle();
            expect(store.onchainSendInFlight).toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('drops a superseded channel funding finalize after Lightning and a standalone broadcast', async () => {
            const step = deferred();
            fundingStateStep.mockReturnValueOnce(step.promise);
            const store = newChannelStore();
            const finalized = store.finalizeTxHexAndBroadcastChannel('0201', [
                'chan'
            ]);

            payLightningInvoice.mockResolvedValueOnce({ status: 'SUCCEEDED' });
            store.sendPayment({ payment_request: 'lnbc1' });
            await jest.advanceTimersByTimeAsync(0);

            publishTransaction.mockResolvedValueOnce({});
            await expect(store.broadcast('0202')).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');

            step.resolve({ publish_error: 'bad-txns-inputs-missingorspent' });
            await expect(finalized).resolves.toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });

        it('drops a superseded standalone broadcast after a channel funding finalize takes over', async () => {
            const pubA = deferred();
            publishTransaction.mockReturnValueOnce(pubA.promise);
            const store = newChannelStore();
            const broadcastA = store.broadcast('0201');

            fundingStateStep.mockResolvedValueOnce({});
            await expect(
                store.finalizeTxHexAndBroadcastChannel('0202', ['chan'])
            ).resolves.toBe(true);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');

            pubA.resolve({ publish_error: 'bad-txns-inputs-missingorspent' });
            await expect(broadcastA).resolves.toBe(false);
            expect(store.publishSuccess).toBe(true);
            expect(store.txid).toBe('txid-0202');
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe(null);
            expect(store.loading).toBe(false);
        });
    });
});
