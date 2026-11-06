// First test file for SwapStore. The mocks below are import-time
// scaffolding: SwapStore pulls in native modules (blob-util, encrypted
// storage via SettingsStore) and ESM-only crypto packages that jest's
// transformIgnorePatterns does not cover (ecpair). getLockupTransaction
// uses only ReactNativeBlobUtil and Storage, both of which are driven
// directly by these tests.
jest.mock('react-native-blob-util', () => ({
    __esModule: true,
    default: { fetch: jest.fn(), config: jest.fn() }
}));
// SwapUtils' rescue-key export pulls these in at import time; neither is
// covered by transformIgnorePatterns. The tests below never reach them.
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: jest.fn()
}));
jest.mock('../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    isOnionHttpsUrl: jest.fn(),
    RequestMethod: {}
}));
jest.mock('../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() }
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/BackendUtils', () => ({ lookupInvoice: jest.fn() }));
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
// the real UrlUtils imports the whole store graph via Stores
jest.mock('../utils/UrlUtils', () => ({
    __esModule: true,
    default: { getMempoolApiUrl: () => 'https://mempool.test/api' }
}));
// models/Swap formats dates with DateTimeUtils, which reads display
// settings from the store graph
jest.mock('./Stores', () => ({}));
jest.mock('ecpair', () => ({ ECPairFactory: () => ({}) }));
jest.mock('@bitcoinerlab/secp256k1', () => ({ __esModule: true, default: {} }));
jest.mock('bitcoinjs-lib', () => ({
    crypto: { sha256: jest.fn() },
    initEccLib: jest.fn()
}));
jest.mock('./SettingsStore', () => ({
    __esModule: true,
    default: class {},
    DEFAULT_SWAP_HOST_MAINNET: 'https://satsrouting.exchange/v2',
    DEFAULT_SWAP_HOST_TESTNET: 'https://api.testnet.boltz.exchange/v2',
    LEGACY_ZEUS_SWAP_HOST_MAINNET: 'https://swaps.zeuslsp.com/api/v2',
    LEGACY_ZEUS_SWAP_HOST_TESTNET: 'https://testnet-swaps.zeuslsp.com/api/v2',
    RETIRED_SWAP_HOSTS_MAINNET: ['https://boltz-api.eldamar.icu/v2'],
    RETIRED_SWAP_HOSTS_MAINNET_V2: [
        'https://api.boltz.exchange/v2',
        'https://api.middle-way.space/v2'
    ],
    SWAP_HOST_KEYS_MAINNET: [
        {
            key: 'SATS Routing',
            value: 'https://satsrouting.exchange/v2',
            pro: false,
            supportsRescue: true
        },
        {
            key: 'Custom',
            value: 'Custom',
            pro: true,
            supportsRescue: true
        }
    ],
    SWAP_HOST_KEYS_TESTNET: [
        {
            key: 'Boltz',
            value: 'https://api.testnet.boltz.exchange/v2',
            pro: false,
            supportsRescue: true
        },
        {
            key: 'Custom',
            value: 'Custom',
            pro: true,
            supportsRescue: true
        }
    ]
}));

import { createHash } from 'crypto';
import { observable, runInAction } from 'mobx';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { crypto } from 'bitcoinjs-lib';
import Storage from '../storage';
import BackendUtils from '../utils/BackendUtils';
import SwapStore, { SHORTCUT_RATES_TTL_MS } from './SwapStore';
import Swap, { SwapState, SwapType } from '../models/Swap';
import {
    REVERSE_SWAPS_KEY,
    SWAPS_KEY,
    SWAPS_RESCUE_KEY
} from '../utils/SwapUtils';

const SWAP_ID = 'swap-abc';
const LOCKUP = {
    id: 'lockup-tx-id',
    hex: 'deadbeef',
    timeoutBlockHeight: 800000,
    timeoutEta: 1700000000
};

const buildStore = (swaps: any = {}, isTestNet = false) =>
    new SwapStore(
        { nodeInfo: { isTestNet } } as any,
        { settings: { swaps } } as any
    );

/** Returns the swap array handed to Storage.setItem by the call. */
const runGetLockupTransaction = async (
    storedSwaps: any[],
    httpStatus = 200
): Promise<any[]> => {
    (Storage.getItem as jest.Mock).mockResolvedValue(
        JSON.stringify(storedSwaps)
    );
    (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
        info: () => ({ status: httpStatus }),
        json: () => LOCKUP
    });

    await buildStore().getLockupTransaction(SWAP_ID, 'https://host.example/v2');

    const call = (Storage.setItem as jest.Mock).mock.calls.at(-1);
    return call ? JSON.parse(call[1]) : [];
};

describe('SwapStore.getLockupTransaction', () => {
    beforeEach(() => jest.clearAllMocks());

    it('leaves the swap state untouched while storing the lockup tx', async () => {
        // Regression: the HTTP status was spread onto the swap because the
        // local was named `status`, replacing the SwapState with 200.
        const swaps = await runGetLockupTransaction([
            {
                id: SWAP_ID,
                type: SwapType.Submarine,
                status: SwapState.TransactionClaimed
            }
        ]);

        expect(swaps[0].status).toBe(SwapState.TransactionClaimed);
        expect(swaps[0].status).not.toBe(200);
        expect(swaps[0].lockupTransaction).toEqual(LOCKUP);
    });

    it.each([
        SwapState.TransactionClaimed,
        SwapState.TransactionRefunded,
        SwapState.SwapExpired,
        SwapState.InvoiceFailedToPay
    ])(
        'preserves terminal state %s, which SwapDetails tests by membership',
        async (state) => {
            // SwapDetails decides a swap is settled with
            // finalStatus.includes(swapData?.status) against SwapState
            // strings, so a numeric status silently un-settles the swap
            // and makes it resubscribe.
            const swaps = await runGetLockupTransaction([
                { id: SWAP_ID, type: SwapType.Submarine, status: state }
            ]);

            expect(swaps[0].status).toBe(state);
        }
    );

    it('does not add a status to a swap that had none', async () => {
        const swaps = await runGetLockupTransaction([
            { id: SWAP_ID, type: SwapType.Submarine }
        ]);

        expect(swaps[0].status).toBeUndefined();
        expect(swaps[0].lockupTransaction).toEqual(LOCKUP);
    });

    it('only touches the matching swap', async () => {
        const swaps = await runGetLockupTransaction([
            {
                id: 'other-swap',
                type: SwapType.Submarine,
                status: SwapState.InvoiceSettled
            },
            {
                id: SWAP_ID,
                type: SwapType.Submarine,
                status: SwapState.TransactionMempool
            }
        ]);

        expect(swaps[0]).toEqual({
            id: 'other-swap',
            type: SwapType.Submarine,
            status: SwapState.InvoiceSettled
        });
        expect(swaps[1].status).toBe(SwapState.TransactionMempool);
        expect(swaps[1].lockupTransaction).toEqual(LOCKUP);
    });

    it('writes nothing on a non-200 response', async () => {
        await runGetLockupTransaction(
            [
                {
                    id: SWAP_ID,
                    type: SwapType.Submarine,
                    status: SwapState.TransactionMempool
                }
            ],
            404
        );

        expect(Storage.setItem as jest.Mock).not.toHaveBeenCalled();
    });

    it('returns the lockup transaction to the caller', async () => {
        (Storage.getItem as jest.Mock).mockResolvedValue(JSON.stringify([]));
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
            info: () => ({ status: 200 }),
            json: () => LOCKUP
        });

        await expect(
            buildStore().getLockupTransaction(
                SWAP_ID,
                'https://host.example/v2'
            )
        ).resolves.toEqual(LOCKUP);
    });
});

// regtest invoice whose payment hash is SWAP_INVOICE_HASH
const SWAP_INVOICE =
    'lnbcrt1230n1pj429x7pp57t97q4awqj3f529snr0pa6senk83sq5pp760qf5a4jzvd7xgwcksdqqcqzzsxqrrsssp57eqtv7vxr46arupna3w4ct0lkf2mqmz9wt044cwkks0rwlnhfr5s9qyyssqragwpwav7nfwv2xyuuamxxj4pnnpzv2hlw7j473repd3sq7st698ta9kmzmygt0w7tmncl56a6mnma0w7e5dlpqd0wy6x3v35rssldspjhh8p0';
const SWAP_INVOICE_HASH =
    'f2cbe057ae04a29a28b098de1eea199d8f1802810fb4f0269dac84c6f8c8762d';
const HOST = 'https://host.example/v2';

const lookupInvoice = BackendUtils.lookupInvoice as jest.Mock;
const blobFetch = ReactNativeBlobUtil.fetch as jest.Mock;

const useRealSha256 = () =>
    (crypto.sha256 as jest.Mock).mockImplementation((data: Buffer) =>
        createHash('sha256').update(data).digest()
    );

// a preimage the host gives for the swap; none of these hash to the
// invoice's payment hash
const hostPreimage = (preimage?: string) =>
    blobFetch.mockResolvedValue({ json: () => ({ preimage }) });

describe('SwapStore.checkSubmarineSwapInvoice', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        useRealSha256();
        lookupInvoice.mockRejectedValue(new Error('unable to locate invoice'));
        hostPreimage(undefined);
    });

    const check = () =>
        buildStore().checkSubmarineSwapInvoice(SWAP_ID, SWAP_INVOICE, HOST);

    it('is paid when the node reports the invoice paid', async () => {
        lookupInvoice.mockResolvedValue({ state: 'SETTLED', settled: true });

        await expect(check()).resolves.toBe('paid');
        expect(lookupInvoice).toHaveBeenCalledWith({
            r_hash: SWAP_INVOICE_HASH
        });
        expect(blobFetch).not.toHaveBeenCalled();
    });

    it("is paid when the host's preimage hashes to the payment hash", async () => {
        // stand in for SHA256 so this preimage hashes to the invoice's
        // payment hash
        const preimage = '11'.repeat(32);
        (crypto.sha256 as jest.Mock).mockImplementation((data: Buffer) =>
            data.toString('hex') === preimage
                ? Buffer.from(SWAP_INVOICE_HASH, 'hex')
                : createHash('sha256').update(data).digest()
        );
        hostPreimage(preimage);

        await expect(check()).resolves.toBe('paid');
        expect(blobFetch.mock.calls[0].slice(0, 2)).toEqual([
            'GET',
            `${HOST}/swap/submarine/${SWAP_ID}/preimage`
        ]);
    });

    it('is unpaid while the node holds the invoice unpaid and the host has no preimage', async () => {
        lookupInvoice.mockResolvedValue({ state: 'OPEN', settled: false });

        await expect(check()).resolves.toBe('unpaid');
    });

    it('is unpaid for a preimage of another payment hash', async () => {
        hostPreimage('22'.repeat(32));

        await expect(check()).resolves.toBe('unpaid');
    });

    it('is unpaid for a malformed preimage', async () => {
        hostPreimage('not hex');

        await expect(check()).resolves.toBe('unpaid');
    });

    it('is unknown when the host cannot be reached', async () => {
        blobFetch.mockRejectedValue(new Error('offline'));

        await expect(check()).resolves.toBe('unknown');
    });

    it('is unknown when the host does not answer with JSON', async () => {
        blobFetch.mockResolvedValue({
            json: () => {
                throw new SyntaxError('Unexpected token <');
            }
        });

        await expect(check()).resolves.toBe('unknown');
    });

    it('is unknown when the host holds the preimage request', async () => {
        jest.useFakeTimers();
        try {
            const cancel = jest.fn();
            blobFetch.mockReturnValue(
                Object.assign(new Promise(() => undefined), { cancel })
            );

            const result = check();
            await jest.advanceTimersByTimeAsync(5000);

            await expect(result).resolves.toBe('unknown');
            expect(cancel).toHaveBeenCalledTimes(1);
        } finally {
            jest.useRealTimers();
        }
    });

    it('is unpaid for an invoice that does not decode', async () => {
        await expect(
            buildStore().checkSubmarineSwapInvoice(SWAP_ID, 'lnbc-bad', HOST)
        ).resolves.toBe('unpaid');
        expect(lookupInvoice).not.toHaveBeenCalled();
    });
});

describe('SwapStore.fetchAndUpdateSwaps and transaction.claimed', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        useRealSha256();
    });

    const submarineSwap = {
        id: SWAP_ID,
        type: SwapType.Submarine,
        status: SwapState.TransactionMempool,
        invoice: SWAP_INVOICE,
        endpoint: HOST
    };

    // Polls one stored swap; the host reports hostStatus and has no
    // preimage to give. Returns the swap as stored afterwards.
    const poll = async (swap: any, hostStatus: string) => {
        const key =
            swap.type === SwapType.Reverse ? REVERSE_SWAPS_KEY : SWAPS_KEY;
        (Storage.getItem as jest.Mock).mockImplementation(async (k) =>
            k === key ? JSON.stringify([swap]) : null
        );
        blobFetch.mockImplementation(async (_method: string, url: string) => ({
            json: () =>
                url.endsWith('/preimage') ? {} : { status: hostStatus }
        }));

        await buildStore().fetchAndUpdateSwaps();

        const call = (Storage.setItem as jest.Mock).mock.calls.find(
            ([k]) => k === key
        );
        return JSON.parse(call[1])[0];
    };

    it('records a claim once the node reports the invoice paid', async () => {
        lookupInvoice.mockResolvedValue({ state: 'SETTLED', settled: true });

        const swap = await poll(submarineSwap, SwapState.TransactionClaimed);

        expect(swap.status).toBe(SwapState.TransactionClaimed);
        expect(swap.claimVerified).toBe(true);
    });

    it('keeps the stored status of a claim nothing confirms', async () => {
        lookupInvoice.mockResolvedValue({ state: 'OPEN', settled: false });

        const swap = await poll(submarineSwap, SwapState.TransactionClaimed);

        expect(swap.status).toBe(SwapState.TransactionMempool);
    });

    it('keeps the stored status when the node did not issue the invoice', async () => {
        lookupInvoice.mockRejectedValue(new Error('unable to locate invoice'));

        const swap = await poll(submarineSwap, SwapState.TransactionClaimed);

        expect(swap.status).toBe(SwapState.TransactionMempool);
        expect(swap.claimVerified).toBeUndefined();
    });

    it('keeps the stored status when the preimage request fails', async () => {
        lookupInvoice.mockRejectedValue(new Error('unable to locate invoice'));
        (Storage.getItem as jest.Mock).mockImplementation(async (k) =>
            k === SWAPS_KEY ? JSON.stringify([submarineSwap]) : null
        );
        blobFetch.mockImplementation(async (_method: string, url: string) => {
            if (url.endsWith('/preimage')) throw new Error('offline');
            return { json: () => ({ status: SwapState.TransactionClaimed }) };
        });

        await buildStore().fetchAndUpdateSwaps();

        const call = (Storage.setItem as jest.Mock).mock.calls.find(
            ([k]) => k === SWAPS_KEY
        );
        expect(JSON.parse(call[1])[0].status).toBe(
            SwapState.TransactionMempool
        );
    });

    it('records the claim of a swap without an invoice, as before', async () => {
        const { invoice: _invoice, ...rescued } = submarineSwap;

        const swap = await poll(rescued, SwapState.TransactionClaimed);

        expect(swap.status).toBe(SwapState.TransactionClaimed);
        expect(swap.claimVerified).toBeUndefined();
        expect(lookupInvoice).not.toHaveBeenCalled();
    });

    it('records other statuses without checking the invoice', async () => {
        const swap = await poll(submarineSwap, SwapState.InvoiceFailedToPay);

        expect(swap.status).toBe(SwapState.InvoiceFailedToPay);
        expect(lookupInvoice).not.toHaveBeenCalled();
    });

    it('does not check the invoice of a reverse swap', async () => {
        const swap = await poll(
            { ...submarineSwap, type: SwapType.Reverse },
            SwapState.TransactionClaimed
        );

        expect(swap.status).toBe(SwapState.TransactionClaimed);
        expect(swap.claimVerified).toBeUndefined();
        expect(lookupInvoice).not.toHaveBeenCalled();
    });

    describe('when the node or host does not answer', () => {
        beforeEach(() => jest.useFakeTimers());
        afterEach(() => jest.useRealTimers());

        // Polls the stored submarine swap while the host reports it
        // claimed; requests matching `silent` never settle. Returns the
        // swap as stored afterwards.
        const pollWithSilent = async (silent: (url: string) => boolean) => {
            (Storage.getItem as jest.Mock).mockImplementation(async (k) =>
                k === SWAPS_KEY ? JSON.stringify([submarineSwap]) : null
            );
            const cancel = jest.fn();
            blobFetch.mockImplementation((_method: string, url: string) =>
                silent(url)
                    ? Object.assign(new Promise(() => undefined), { cancel })
                    : Promise.resolve({
                          json: () => ({
                              status: SwapState.TransactionClaimed
                          })
                      })
            );

            const done = buildStore().fetchAndUpdateSwaps();
            await jest.advanceTimersByTimeAsync(10000);
            await done;

            const call = (Storage.setItem as jest.Mock).mock.calls.find(
                ([k]) => k === SWAPS_KEY
            );
            return { swap: JSON.parse(call[1])[0], cancel };
        };

        it('does not wait for a preimage request the host holds', async () => {
            lookupInvoice.mockRejectedValue(
                new Error('unable to locate invoice')
            );

            const { swap, cancel } = await pollWithSilent((url) =>
                url.endsWith('/preimage')
            );

            expect(swap.status).toBe(SwapState.TransactionMempool);
            expect(cancel).toHaveBeenCalledTimes(1);
        });

        it('does not wait for an invoice lookup the node holds', async () => {
            lookupInvoice.mockReturnValue(new Promise(() => undefined));

            const { swap } = await pollWithSilent((url) =>
                url.endsWith('/preimage')
            );

            expect(swap.status).toBe(SwapState.TransactionMempool);
        });
    });
});

describe('SwapStore.isRetiredSwapHost', () => {
    const store = buildStore();

    it.each([
        'https://swaps.zeuslsp.com/api/v2',
        'https://testnet-swaps.zeuslsp.com/api/v2',
        'https://boltz-api.eldamar.icu/v2',
        'https://api.boltz.exchange/v2',
        'https://api.middle-way.space/v2',
        // stored with a trailing slash, without /v2, or in another case
        'https://api.boltz.exchange/v2/',
        'https://api.boltz.exchange',
        'https://API.Boltz.Exchange/v2'
    ])('is true for %s', (endpoint) => {
        expect(store.isRetiredSwapHost(endpoint)).toBe(true);
    });

    it.each([
        'https://satsrouting.exchange/v2',
        'https://api.testnet.boltz.exchange/v2',
        'https://api.boltz.exchange.example/v2',
        '',
        undefined
    ])('is false for %s', (endpoint) => {
        expect(store.isRetiredSwapHost(endpoint)).toBe(false);
    });
});

describe('SwapStore.markClaimVerified', () => {
    beforeEach(() => jest.clearAllMocks());

    it('records the check on the stored swap and keeps its other fields', async () => {
        (Storage.getItem as jest.Mock).mockImplementation(async (k) =>
            k === SWAPS_KEY
                ? JSON.stringify([
                      {
                          id: SWAP_ID,
                          status: SwapState.TransactionClaimed,
                          invoice: SWAP_INVOICE
                      },
                      { id: 'other', status: SwapState.TransactionClaimed }
                  ])
                : null
        );

        await expect(buildStore().markClaimVerified(SWAP_ID)).resolves.toBe(
            true
        );

        const call = (Storage.setItem as jest.Mock).mock.calls.find(
            ([k]) => k === SWAPS_KEY
        );
        expect(JSON.parse(call[1])).toEqual([
            {
                id: SWAP_ID,
                status: SwapState.TransactionClaimed,
                invoice: SWAP_INVOICE,
                claimVerified: true
            },
            { id: 'other', status: SwapState.TransactionClaimed }
        ]);
    });

    it('is false when storage fails', async () => {
        const error = jest
            .spyOn(console, 'error')
            .mockImplementation(() => undefined);
        (Storage.getItem as jest.Mock).mockRejectedValue(new Error('locked'));

        await expect(buildStore().markClaimVerified(SWAP_ID)).resolves.toBe(
            false
        );
        error.mockRestore();
    });
});

describe('SwapStore Pro referral gating', () => {
    beforeEach(() => jest.clearAllMocks());

    it('sends the Referral header on a pro host', () => {
        const s = buildStore({ hostMainnet: 'Custom', proEnabled: true });

        expect(s.isProHost).toBe(true);
        expect(s.getHeaders).toEqual({
            'Content-Type': 'application/json',
            Referral: 'pro'
        });
        expect(s.referralId).toBe('pro');
    });

    it('withholds the Referral header when the selected host has no pro tier', () => {
        // A migration can move a user onto a non-pro host without clearing
        // proEnabled, and the Pro switch only renders for pro hosts, so the
        // stale flag would otherwise be both live and unreachable.
        const s = buildStore({
            hostMainnet: 'https://satsrouting.exchange/v2',
            proEnabled: true
        });

        expect(s.isProHost).toBe(false);
        expect(s.getHeaders).toBeUndefined();
        expect(s.referralId).toBeUndefined();
    });

    it('resolves an unset host to the default, which has no pro tier', () => {
        const s = buildStore({ proEnabled: true });

        expect(s.isProHost).toBe(false);
        expect(s.getHeaders).toBeUndefined();
    });

    it('keeps Pro on a testnet custom host while mainnet sits on a non-pro one', () => {
        // proEnabled is one flag shared across networks, so the mainnet
        // selection must not decide the testnet header.
        const swaps = {
            hostMainnet: 'https://satsrouting.exchange/v2',
            hostTestnet: 'Custom',
            customHost: 'https://my-boltz.local/v2',
            proEnabled: true
        };

        expect(buildStore(swaps, true).isProHost).toBe(true);
        expect(buildStore(swaps, false).isProHost).toBe(false);
    });

    it('withholds the header when proEnabled is off, pro host or not', () => {
        const s = buildStore({ hostMainnet: 'Custom', proEnabled: false });

        expect(s.isProHost).toBe(true);
        expect(s.getHeaders).toBeUndefined();
        expect(s.referralId).toBeUndefined();
    });
});

describe('SwapStore host selection', () => {
    const CUSTOM_HOST = 'https://my-boltz.local/v2';

    it('uses the custom host only on the network that selected it', () => {
        // customHost is one value shared across networks, and the settings
        // screen only shows the active network's selection.
        const testnetCustom = {
            hostMainnet: 'https://satsrouting.exchange/v2',
            hostTestnet: 'Custom',
            customHost: CUSTOM_HOST
        };

        expect(buildStore(testnetCustom, true).getHost).toBe(CUSTOM_HOST);
        expect(buildStore(testnetCustom, false).getHost).toBe(
            'https://satsrouting.exchange/v2'
        );

        const mainnetCustom = {
            hostMainnet: 'Custom',
            hostTestnet: 'https://api.testnet.boltz.exchange/v2',
            customHost: CUSTOM_HOST
        };

        expect(buildStore(mainnetCustom, false).getHost).toBe(CUSTOM_HOST);
        expect(buildStore(mainnetCustom, true).getHost).toBe(
            'https://api.testnet.boltz.exchange/v2'
        );
    });
});

describe('SwapStore host-change rate refetch', () => {
    beforeEach(() => jest.clearAllMocks());

    const MAINNET_HOST = 'https://satsrouting.exchange/v2';

    // observable stores so the constructor's getHost reaction actually fires
    const buildReactiveStore = () => {
        const nodeInfoStore: any = observable({
            nodeInfo: { isTestNet: false }
        });
        const settingsStore: any = observable({
            settings: {
                swaps: {
                    hostMainnet: MAINNET_HOST,
                    hostTestnet: 'https://api.testnet.boltz.exchange/v2'
                }
            }
        });
        const store = new SwapStore(nodeInfoStore, settingsStore);
        runInAction(() => {
            // rates already loaded from mainnet this session
            store.fetchedRatesHost = MAINNET_HOST;
        });
        return { store, nodeInfoStore, settingsStore };
    };

    it('refetches when the mainnet host changes', () => {
        // control: proves the reaction fires in this harness, so the
        // testnet case below cannot pass vacuously
        const { settingsStore } = buildReactiveStore();

        runInAction(() => {
            settingsStore.settings.swaps.hostMainnet =
                'https://swap.coinos.io/v2';
        });

        expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledWith(
            'GET',
            'https://swap.coinos.io/v2/swap/submarine',
            undefined
        );
    });

    it('does not fetch rates after switching to a testnet wallet', () => {
        const { nodeInfoStore } = buildReactiveStore();

        runInAction(() => {
            nodeInfoStore.nodeInfo.isTestNet = true;
        });

        expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
    });
});

describe('SwapStore.getSwapFees', () => {
    beforeEach(() => jest.clearAllMocks());
    // drop queued responses a superseded call never asked for
    afterEach(() => (ReactNativeBlobUtil.fetch as jest.Mock).mockReset());

    const ratesResponse = (claim: number) => ({
        info: () => ({ status: 200 }),
        json: () => ({
            BTC: {
                BTC: {
                    fees: { percentage: 0.5, minerFees: { claim, lockup: 400 } }
                }
            }
        })
    });

    it('ignores an earlier call that finishes after a later one', async () => {
        const store = buildStore();
        const fetchMock = ReactNativeBlobUtil.fetch as jest.Mock;

        // the first call's submarine request stays open
        let releaseFirst: (value: any) => void = () => {};
        fetchMock.mockImplementationOnce(
            () => new Promise((resolve) => (releaseFirst = resolve))
        );
        const first = store.getSwapFees();

        fetchMock
            .mockResolvedValueOnce(ratesResponse(300))
            .mockResolvedValueOnce(ratesResponse(300));
        await store.getSwapFees();
        expect(store.reverseInfo.fees?.minerFees?.claim).toBe(300);
        expect(store.loading).toBe(false);

        // the first call now completes with another quote
        fetchMock.mockResolvedValueOnce(ratesResponse(-97800));
        releaseFirst(ratesResponse(-97800));
        await first;

        expect(store.reverseInfo.fees?.minerFees?.claim).toBe(300);
        expect(store.loading).toBe(false);
        // it stopped before asking for the reverse rates again
        expect(fetchMock).toHaveBeenCalledTimes(3);
    });

    it('ignores the error of an earlier call that fails after a later one', async () => {
        const store = buildStore();
        const fetchMock = ReactNativeBlobUtil.fetch as jest.Mock;

        let failFirst: (reason: any) => void = () => {};
        fetchMock.mockImplementationOnce(
            () => new Promise((_, reject) => (failFirst = reject))
        );
        const first = store.getSwapFees();

        fetchMock
            .mockResolvedValueOnce(ratesResponse(300))
            .mockResolvedValueOnce(ratesResponse(300));
        await store.getSwapFees();

        failFirst(new Error('timeout'));
        await first;

        expect(store.apiError).toBe('');
        expect(store.reverseInfo.fees?.minerFees?.claim).toBe(300);
    });

    it.each([
        ['submarine', 502, 200],
        ['reverse', 200, 502]
    ])(
        'sets apiError and leaves fetchedRatesHost unset when %s returns HTTP 502',
        async (_, subStatus, revStatus) => {
            const store = buildStore();
            const responseFor = (status: number) =>
                status === 200
                    ? ratesResponse(300)
                    : { info: () => ({ status }), json: () => ({}) };
            (ReactNativeBlobUtil.fetch as jest.Mock)
                .mockResolvedValueOnce(responseFor(subStatus))
                .mockResolvedValueOnce(responseFor(revStatus));

            await store.getSwapFees();

            expect(store.apiError).toBe('views.Swaps.fetchFeesFailed');
            expect(store.fetchedRatesHost).toBeUndefined();
            expect(store.fetchedRatesAt).toBeUndefined();
            expect(store.loading).toBe(false);
        }
    );
});

describe('SwapStore swap status from the host', () => {
    const STORED_SWAP = {
        id: SWAP_ID,
        type: SwapType.Submarine,
        status: SwapState.InvoiceSet,
        createdAt: 1700000000
    };
    const stored: { [key: string]: string } = {};

    beforeEach(() => {
        jest.clearAllMocks();
        for (const key of Object.keys(stored)) delete stored[key];
        stored[SWAPS_KEY] = JSON.stringify([STORED_SWAP]);
        (Storage.getItem as jest.Mock).mockImplementation(
            async (key: string) => stored[key] ?? null
        );
        (Storage.setItem as jest.Mock).mockImplementation(
            async (key: string, value: string) => {
                stored[key] = value;
                return true;
            }
        );
    });

    const storedSwaps = () => JSON.parse(stored[SWAPS_KEY]);

    const pollAnswer = (body: any) =>
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
            json: () => body
        });

    // The first cannot be converted to the object key the Activity filter
    // uses a status as, the second makes BaseModel take it for a Long.
    const NOT_A_STATUS: any[] = [
        { toString: 1 },
        { high: 0, low: 0, toString: 0 },
        ['invoice.settled'],
        200,
        true
    ];

    it('stores a polled status that is a string, known or not', async () => {
        pollAnswer({ status: 'no.such.status' });
        const store = buildStore();
        await store.fetchAndUpdateSwaps();

        expect(storedSwaps()[0].status).toBe('no.such.status');
        expect(store.swaps.map((s: any) => s.status)).toEqual([
            'no.such.status'
        ]);
    });

    it.each(NOT_A_STATUS)(
        'ignores a polled status that is not a string: %j',
        async (status) => {
            pollAnswer({ status });
            const store = buildStore();
            await store.fetchAndUpdateSwaps();

            expect(storedSwaps()).toEqual([STORED_SWAP]);
            expect(store.swaps.map((s: any) => s.status)).toEqual([
                STORED_SWAP.status
            ]);
        }
    );

    it.each(NOT_A_STATUS)(
        'drops a stored status that is not a string: %j',
        async (status) => {
            stored[SWAPS_KEY] = JSON.stringify([{ ...STORED_SWAP, status }]);
            (ReactNativeBlobUtil.fetch as jest.Mock).mockRejectedValue(
                new Error('offline')
            );
            const store = buildStore();
            await store.fetchAndUpdateSwaps();

            expect(storedSwaps()).toHaveLength(1);
            expect(storedSwaps()[0]).not.toHaveProperty('status');
            expect(store.swaps.map((s: any) => s.id)).toEqual([SWAP_ID]);
        }
    );

    it.each(NOT_A_STATUS)(
        'ignores a status update that is not a string: %j',
        async (status) => {
            await buildStore().updateSwapStatus(SWAP_ID, status, true);

            expect(storedSwaps()).toEqual([STORED_SWAP]);
        }
    );

    it.each(NOT_A_STATUS)(
        'does not store a failure reason that is not a string: %j',
        async (failureReason) => {
            await buildStore().updateSwapStatus(
                SWAP_ID,
                SwapState.InvoiceFailedToPay,
                true,
                failureReason
            );

            expect(storedSwaps()).toEqual([
                { ...STORED_SWAP, status: SwapState.InvoiceFailedToPay }
            ]);
        }
    );
});

describe('SwapStore.fetchAndUpdateSwaps', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.useFakeTimers();
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    });
    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    const SILENT_HOST = 'https://silent.example/v2';
    const HOST = 'https://host.example/v2';

    const storeSwaps = (submarineSwaps: any[], reverseSwaps: any[]) =>
        (Storage.getItem as jest.Mock).mockImplementation(async (key: string) =>
            JSON.stringify(
                key === REVERSE_SWAPS_KEY ? reverseSwaps : submarineSwaps
            )
        );

    // the silent host accepts the request and never answers; the other
    // one answers at once. Like RNBlobUtil, cancel() rejects the request
    // synchronously.
    const cancel = jest.fn();
    const heldRequest = () => {
        let rejectRequest!: (err: Error) => void;
        const request = new Promise((_, reject) => {
            rejectRequest = reject;
        });
        return Object.assign(request, {
            cancel: () => {
                cancel();
                rejectRequest(new Error('canceled'));
            }
        });
    };
    const mockHosts = () =>
        (ReactNativeBlobUtil.fetch as jest.Mock).mockImplementation(
            (_method: string, url: string) =>
                url.startsWith(SILENT_HOST)
                    ? heldRequest()
                    : Promise.resolve({
                          json: () => ({ status: SwapState.InvoicePaid })
                      })
        );

    it('does not wait for hosts that hold the status poll', async () => {
        storeSwaps(
            [
                { id: 'held-1', endpoint: SILENT_HOST },
                { id: 'held-2', endpoint: SILENT_HOST },
                { id: 'answered', endpoint: HOST }
            ].map((swap) => ({
                ...swap,
                type: SwapType.Submarine,
                status: SwapState.InvoiceSet
            })),
            []
        );
        mockHosts();

        const store = buildStore();
        const done = store.fetchAndUpdateSwaps();
        // one timeout in total, not one per swap
        await jest.advanceTimersByTimeAsync(10000);
        await done;

        expect(store.swapsLoading).toBe(false);
        expect(cancel).toHaveBeenCalledTimes(2);
        // logged as a timeout, not as the cancel that follows it
        const warned = (console.warn as jest.Mock).mock.calls.map(
            ([message, err]) => [message, err?.message]
        );
        expect(warned).toEqual([
            ['Failed to fetch status for swap held-1', 'Request timeout'],
            ['Failed to fetch status for swap held-2', 'Request timeout']
        ]);
        expect(
            Object.fromEntries(store.swaps.map((s: any) => [s.id, s.status]))
        ).toEqual({
            'held-1': SwapState.InvoiceSet,
            'held-2': SwapState.InvoiceSet,
            answered: SwapState.InvoicePaid
        });
    });
});

describe('SwapStore swap shortcuts', () => {
    // the user has set up swaps: the Swaps view created a rescue key
    const withRescueKey = (hasKey: boolean) =>
        (Storage.getItem as jest.Mock).mockImplementation(async (key) =>
            hasKey && key === SWAPS_RESCUE_KEY ? 'rescue words' : false
        );

    beforeEach(() => {
        jest.clearAllMocks();
        withRescueKey(true);
        jest.spyOn(Date, 'now').mockReturnValue(T0);
    });
    afterEach(() => {
        (ReactNativeBlobUtil.fetch as jest.Mock).mockReset();
        jest.restoreAllMocks();
    });

    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
    const fetchCount = () =>
        (ReactNativeBlobUtil.fetch as jest.Mock).mock.calls.length;
    // the clock starts at T0 in every test
    const T0 = 1_800_000_000_000;
    const later = (ms: number) =>
        (Date.now as jest.Mock).mockReturnValue(T0 + ms);

    const HOST = 'https://satsrouting.exchange/v2';
    const OTHER_HOST = 'https://swap.coinos.io/v2';
    const SUBMARINE = {
        fees: { percentage: 0.1, minerFees: 300 },
        limits: { minimal: 50000, maximal: 1000000 }
    };
    const REVERSE = {
        fees: { percentage: 0.5, minerFees: { claim: 300, lockup: 200 } },
        limits: { minimal: 25000, maximal: 25000000 }
    };
    const respond = (body: object) => ({
        info: () => ({ status: 200 }),
        json: () => ({ BTC: { BTC: body } })
    });
    const mockRates = () =>
        (ReactNativeBlobUtil.fetch as jest.Mock)
            .mockResolvedValueOnce(respond(SUBMARINE))
            .mockResolvedValueOnce(respond(REVERSE));

    const buildShortcutStore = (nodeInfo: object = { isMainNet: true }) => {
        const nodeInfoStore: any = observable({ nodeInfo });
        const settingsStore: any = observable({
            settings: { swaps: { hostMainnet: HOST } }
        });
        const store = new SwapStore(nodeInfoStore, settingsStore);
        return { store, nodeInfoStore, settingsStore };
    };

    const loadedStore = async () => {
        const built = buildShortcutStore();
        mockRates();
        await built.store.fetchSwapFeesForShortcut();
        return built;
    };

    describe('fetchSwapFeesForShortcut', () => {
        it('fetches the rates from the selected host', async () => {
            const { store } = await loadedStore();

            expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledWith(
                'GET',
                `${HOST}/swap/submarine`,
                undefined
            );
            expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledWith(
                'GET',
                `${HOST}/swap/reverse`,
                undefined
            );
            expect(store.fetchedRatesHost).toBe(HOST);
        });

        it('asks a host once while its fetch is in flight', async () => {
            const { store } = buildShortcutStore();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockReturnValue(
                new Promise(() => {})
            );

            store.fetchSwapFeesForShortcut();
            store.fetchSwapFeesForShortcut();
            await flush();

            expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledTimes(1);
        });

        it('does not ask a host again within the rates lifetime after its fetch failed', async () => {
            const { store } = buildShortcutStore();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockRejectedValue(
                new Error('offline')
            );

            await store.fetchSwapFeesForShortcut();
            expect(store.fetchedRatesHost).toBeUndefined();
            const calls = fetchCount();

            later(SHORTCUT_RATES_TTL_MS - 1);
            await store.fetchSwapFeesForShortcut();
            expect(fetchCount()).toBe(calls);

            later(SHORTCUT_RATES_TTL_MS);
            await store.fetchSwapFeesForShortcut();
            expect(fetchCount()).toBeGreaterThan(calls);
        });

        it('refetches its rates once they are too old', async () => {
            const { store } = await loadedStore();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockClear();

            later(SHORTCUT_RATES_TTL_MS - 1);
            await store.fetchSwapFeesForShortcut();
            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();

            mockRates();
            later(SHORTCUT_RATES_TTL_MS);
            await store.fetchSwapFeesForShortcut();
            expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledWith(
                'GET',
                `${HOST}/swap/submarine`,
                undefined
            );
        });

        it('does not refetch rates the Swaps view loaded from the host', async () => {
            const { store } = buildShortcutStore();
            mockRates();
            await store.getSwapFees();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockClear();

            later(SHORTCUT_RATES_TTL_MS - 1);
            await store.fetchSwapFeesForShortcut();

            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
        });

        it('refetches rates the Swaps view loaded once they are too old', async () => {
            const { store } = buildShortcutStore();
            mockRates();
            await store.getSwapFees();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockClear();

            mockRates();
            later(SHORTCUT_RATES_TTL_MS);
            await store.fetchSwapFeesForShortcut();

            expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledTimes(2);
        });

        it('never contacts the host for a user who has not set up swaps', async () => {
            withRescueKey(false);
            const { store } = buildShortcutStore();

            await store.fetchSwapFeesForShortcut();
            // Send asks on every update; the key is not read every time
            await store.fetchSwapFeesForShortcut();

            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
            expect(Storage.getItem).toHaveBeenCalledTimes(1);
        });

        it('does not fetch when the rescue key cannot be read', async () => {
            (Storage.getItem as jest.Mock).mockRejectedValue(
                new Error('keychain locked')
            );
            const { store } = buildShortcutStore();

            await expect(
                store.fetchSwapFeesForShortcut()
            ).resolves.toBeUndefined();
            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
        });

        it('asks a newly selected host', async () => {
            const { store, settingsStore } = await loadedStore();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockClear();
            // the constructor's host reaction refetches as well; hold it
            (ReactNativeBlobUtil.fetch as jest.Mock).mockReturnValue(
                new Promise(() => {})
            );
            runInAction(() => {
                settingsStore.settings.swaps.hostMainnet = OTHER_HOST;
            });
            (ReactNativeBlobUtil.fetch as jest.Mock).mockClear();

            store.fetchSwapFeesForShortcut();
            await flush();

            expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledWith(
                'GET',
                `${OTHER_HOST}/swap/submarine`,
                undefined
            );
        });

        it('never fetches off mainnet', async () => {
            for (const nodeInfo of [
                { isMainNet: false, isTestNet: true },
                { isMainNet: false },
                // node info not loaded yet
                {}
            ]) {
                const { store } = buildShortcutStore(nodeInfo);
                await store.fetchSwapFeesForShortcut();
            }

            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
        });
    });

    describe('canReverseSwap', () => {
        it('is false until the rates arrive', () => {
            const { store } = buildShortcutStore();

            expect(store.canReverseSwap(50000)).toBe(false);
        });

        it('checks the amount against the reverse limits', async () => {
            const { store } = await loadedStore();

            // network fee 500: claim 300 + lockup 200
            expect(store.canReverseSwap(24375)).toBe(true);
            expect(store.canReverseSwap(24374)).toBe(false);
            expect(store.canReverseSwap(24874500)).toBe(true);
            expect(store.canReverseSwap(24874501)).toBe(false);
            expect(store.canReverseSwap('50000')).toBe(true);
            expect(store.canReverseSwap(0)).toBe(false);
        });

        it('raises the claim fee to the entered fee rate', async () => {
            const { store } = await loadedStore();

            // 10 sat/vB raises the claim from 300 to 10 * 152 = 1520
            expect(store.canReverseSwap(24874500, '10')).toBe(false);
            expect(store.canReverseSwap(24873280, '10')).toBe(true);
            // an unusable rate keeps the host's quote, like the Swaps view
            expect(store.canReverseSwap(24874500, '')).toBe(true);
            expect(store.canReverseSwap(24874500, 'abc')).toBe(true);
        });

        it('ignores rates from a host that is no longer selected', async () => {
            const { store, settingsStore } = await loadedStore();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockReturnValue(
                new Promise(() => {})
            );

            runInAction(() => {
                settingsStore.settings.swaps.hostMainnet = OTHER_HOST;
            });

            expect(store.canReverseSwap(50000)).toBe(false);
        });

        it('is false after switching to a wallet off mainnet', async () => {
            const { store, nodeInfoStore } = await loadedStore();

            runInAction(() => {
                nodeInfoStore.nodeInfo = { isMainNet: false };
            });

            expect(store.canReverseSwap(50000)).toBe(false);
        });
    });

    describe('canSubmarineSwap', () => {
        it('is false until the rates arrive', () => {
            const { store } = buildShortcutStore();

            expect(store.canSubmarineSwap(100000)).toBe(false);
        });

        it('checks the invoice amount against the submarine limits', async () => {
            const { store } = await loadedStore();

            expect(store.canSubmarineSwap(50000)).toBe(true);
            expect(store.canSubmarineSwap(49999)).toBe(false);
            expect(store.canSubmarineSwap(1000000)).toBe(true);
            expect(store.canSubmarineSwap(1000001)).toBe(false);
        });

        it('ignores rates from a host that is no longer selected', async () => {
            const { store, settingsStore } = await loadedStore();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockReturnValue(
                new Promise(() => {})
            );

            runInAction(() => {
                settingsStore.settings.swaps.hostMainnet = OTHER_HOST;
            });

            expect(store.canSubmarineSwap(100000)).toBe(false);
        });

        it('stays false after switching to a host that returns HTTP 502', async () => {
            const { store, settingsStore } = await loadedStore();
            const badGateway = {
                info: () => ({ status: 502 }),
                json: () => ({})
            };
            (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue(
                badGateway
            );

            runInAction(() => {
                settingsStore.settings.swaps.hostMainnet = OTHER_HOST;
            });
            await store.fetchSwapFeesForShortcut();

            expect(store.fetchedRatesHost).toBe(HOST);
            expect(store.canReverseSwap(50000)).toBe(false);
            expect(store.canSubmarineSwap(100000)).toBe(false);
        });
    });
});

describe('SwapStore.fetchAndUpdateSwaps loading stored swaps', () => {
    beforeEach(() => jest.clearAllMocks());

    const loadSwaps = async (
        stored: { [key: string]: any[] },
        { nodeId, implementation }: { nodeId?: string; implementation?: string }
    ) => {
        (Storage.getItem as jest.Mock).mockImplementation(async (key: string) =>
            stored[key] ? JSON.stringify(stored[key]) : null
        );
        // every swap below is in a final state, so no status is fetched
        const store = new SwapStore(
            { nodeInfo: { nodeId, isTestNet: false } } as any,
            { settings: { swaps: {} }, implementation } as any
        );
        await store.fetchAndUpdateSwaps();
        expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
        return store;
    };

    // Swap records saved before #5334 can carry host response members
    // named like Swap getters. Assigning one in new Swap() throws, which
    // used to leave the whole list empty.
    const legacySwap = {
        id: 'legacy',
        type: SwapType.Submarine,
        status: SwapState.TransactionClaimed,
        nodePubkey: 'node-a',
        createdAt: 300,
        bip21: 'bitcoin:bc1qlegacy?amount=0.001',
        model: 'x',
        qrCodeValue: 'x'
    };

    it('loads a stored swap with members named like Swap getters', async () => {
        const store = await loadSwaps(
            {
                [SWAPS_KEY]: [
                    legacySwap,
                    {
                        id: 'good-submarine',
                        type: SwapType.Submarine,
                        status: SwapState.TransactionClaimed,
                        nodePubkey: 'node-a',
                        createdAt: 100
                    }
                ]
            },
            { nodeId: 'node-a' }
        );

        expect(store.swaps.map((swap: any) => swap.id)).toEqual([
            'legacy',
            'good-submarine'
        ]);
        // the getter answers, not the stored member
        expect(store.swaps[0].qrCodeValue).toBe(legacySwap.bip21);
    });

    it('leaves the getter-named members in storage', async () => {
        await loadSwaps({ [SWAPS_KEY]: [legacySwap] }, { nodeId: 'node-a' });

        const written = (Storage.setItem as jest.Mock).mock.calls.find(
            ([key]) => key === SWAPS_KEY
        );
        expect(JSON.parse(written[1])).toEqual([legacySwap]);
    });

    it('skips a stored swap that new Swap() still rejects and loads the rest', async () => {
        // No stored member makes new Swap() throw once getter names are
        // dropped. A setter added after SwapStore listed the getters
        // stands in for any other failure.
        Object.defineProperty(Swap.prototype, 'readOnly', {
            get: () => 'fixed',
            set: () => {
                throw new TypeError('readOnly cannot be assigned');
            },
            configurable: true
        });
        jest.spyOn(console, 'error').mockImplementation(() => {});
        try {
            const bad = {
                id: 'bad-submarine',
                type: SwapType.Submarine,
                status: SwapState.TransactionClaimed,
                nodePubkey: 'node-a',
                createdAt: 300,
                readOnly: 'x'
            };
            const store = await loadSwaps(
                {
                    [SWAPS_KEY]: [
                        bad,
                        {
                            id: 'good-submarine',
                            type: SwapType.Submarine,
                            status: SwapState.TransactionClaimed,
                            nodePubkey: 'node-a',
                            createdAt: 100
                        }
                    ],
                    [REVERSE_SWAPS_KEY]: [
                        {
                            id: 'good-reverse',
                            type: SwapType.Reverse,
                            status: SwapState.TransactionRefunded,
                            nodePubkey: 'node-a',
                            createdAt: 200
                        }
                    ]
                },
                { nodeId: 'node-a' }
            );

            expect(store.swaps.map((swap: any) => swap.id)).toEqual([
                'good-reverse',
                'good-submarine'
            ]);
            expect(store.swapsLoading).toBe(false);
            expect(console.error).toHaveBeenCalledWith(
                'Failed to load stored swap bad-submarine:',
                expect.any(TypeError)
            );
            const written = (Storage.setItem as jest.Mock).mock.calls.find(
                ([key]) => key === SWAPS_KEY
            );
            expect(JSON.parse(written[1])[0]).toEqual(bad);
        } finally {
            delete (Swap.prototype as any).readOnly;
            (console.error as jest.Mock).mockRestore();
        }
    });

    it('shows swaps of the current node, or of the implementation when a swap has no node pubkey', async () => {
        const swap = (id: string, extra: any) => ({
            id,
            type: SwapType.Submarine,
            status: SwapState.TransactionClaimed,
            createdAt: 1,
            ...extra
        });
        const store = await loadSwaps(
            {
                [SWAPS_KEY]: [
                    swap('this-node', { nodePubkey: 'node-a' }),
                    swap('other-node', {
                        nodePubkey: 'node-b',
                        implementation: 'lnd'
                    }),
                    swap('same-impl', { implementation: 'lnd' }),
                    swap('other-impl', { implementation: 'cln-rest' })
                ]
            },
            { nodeId: 'node-a', implementation: 'lnd' }
        );

        expect(store.swaps.map((s: any) => s.id).sort()).toEqual([
            'same-impl',
            'this-node'
        ]);
    });
});
