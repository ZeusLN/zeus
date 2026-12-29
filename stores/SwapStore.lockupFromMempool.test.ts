jest.mock('../stores/Stores', () => ({
    alertStore: {
        setMempoolErrorFromUrl: jest.fn(),
        clearMempoolError: jest.fn()
    }
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (s: string) => s
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/UrlUtils', () => ({
    __esModule: true,
    default: {
        getMempoolApiUrl: () => 'https://mempool.test/api',
        mempoolServesNetwork: jest.fn(() => true)
    }
}));
jest.mock('react-native-blob-util', () => ({
    __esModule: true,
    default: {
        fetch: jest.fn(),
        fs: { dirs: { LibraryDir: '/lib', DocumentDir: '/docs' } }
    }
}));
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: jest.fn()
}));
jest.mock('react-native-biometrics', () => ({ BiometryType: {} }));
jest.mock('react-native-encrypted-storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(undefined),
    removeItem: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/BackendUtils', () => ({}));
jest.mock('../utils/BiometricUtils', () => ({
    getSupportedBiometryType: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/MigrationUtils', () => ({
    keychainCloudSyncMigration: jest.fn().mockResolvedValue(undefined),
    migrateRgsDefaultToZeus: jest.fn().mockResolvedValue(undefined),
    migrateInvoiceExpiryDisplay: jest.fn().mockResolvedValue(undefined),
    legacySettingsMigrations: jest.fn().mockResolvedValue({}),
    storageMigrationV2: jest.fn().mockResolvedValue(undefined)
}));
jest.mock('../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: {}
}));
jest.mock('../utils/LdkNodeUtils', () => ({
    DEFAULT_SCORER_URL: '',
    DEFAULT_VSS_SERVER: '',
    getDefaultEsploraServer: jest.fn().mockReturnValue(''),
    getDefaultRgsServer: jest.fn().mockReturnValue('')
}));
jest.mock('../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn(), setItem: jest.fn(), removeItem: jest.fn() }
}));

import ReactNativeBlobUtil from 'react-native-blob-util';
import ecc from '@bitcoinerlab/secp256k1';
import { address, initEccLib, networks, Transaction } from 'bitcoinjs-lib';

import SwapStore from './SwapStore';
import Swap from '../models/Swap';
import Storage from '../storage';
import UrlUtils from '../utils/UrlUtils';

const fetchMock = ReactNativeBlobUtil.fetch as jest.Mock;
const servesNetwork = UrlUtils.mempoolServesNetwork as jest.Mock;

// the first BIP 86 receive address
const LOCKUP_ADDRESS =
    'bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr';
const EXPECTED = 50000;

// taproot scripts need the ECC library, which SwapStore's constructor
// also sets
initEccLib(ecc);
const LOCKUP_SCRIPT = address.toOutputScript(LOCKUP_ADDRESS, networks.bitcoin);
const OTHER_SCRIPT = Buffer.from('5120' + '11'.repeat(32), 'hex');

// a transaction whose output 0 pays `value` to `script`; `n` makes each
// one a different transaction
const txPaying = (value: number, n: number, script = LOCKUP_SCRIPT) => {
    const tx = new Transaction();
    tx.addInput(Buffer.alloc(32, n), 0);
    tx.addOutput(script, value);
    return { txid: tx.getId(), hex: tx.toHex() };
};

const EXACT = txPaying(EXPECTED, 1);
const SMALL = txPaying(20000, 2);
const LARGE = txPaying(80000, 3);
const ELSEWHERE = txPaying(EXPECTED, 4, OTHER_SCRIPT);
// pays the lockup address the expected amount too, but is not EXACT
const LOOKALIKE = txPaying(EXPECTED, 5);

const newStore = () =>
    new SwapStore(
        { nodeInfo: { nodeId: 'node-pubkey', isTestNet: false } } as any,
        { settings: {}, implementation: 'lnd' } as any
    );

// as stored: a submarine swap created here has its lockup address in
// `address`, a rescued one in `lockupAddress`
const swap = (overrides: any = {}) =>
    ({
        id: 'swap',
        address: LOCKUP_ADDRESS,
        expectedAmount: EXPECTED,
        ...overrides
    } as any);

const reply = (status: number, body: any) => ({
    info: () => ({ status }),
    json: () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
});

// answers the utxo list, then the hex of whichever listed tx is asked for
const mempool = (
    utxos: any,
    {
        utxoStatus = 200,
        hexStatus = 200,
        hexOf = (txid: string) => txid,
        hexBody = (hex: string) => hex
    } = {}
) => {
    const byId: { [txid: string]: string } = {};
    [EXACT, SMALL, LARGE, ELSEWHERE, LOOKALIKE].forEach(
        (t) => (byId[t.txid] = t.hex)
    );
    fetchMock.mockImplementation(async (_method: string, url: string) => {
        if (url.endsWith('/utxo')) return reply(utxoStatus, utxos);
        const txid = url.match(/\/tx\/([0-9a-f]{64})\/hex$/)?.[1] || '';
        return reply(hexStatus, hexBody(byId[hexOf(txid)] ?? ''));
    });
};

const fetchedUrls = () => fetchMock.mock.calls.map((call) => call[1]);

// the outcomes below are normal answers, so nothing is logged as an error;
// only a request that throws is
let errorLog: jest.SpyInstance;

describe('SwapStore.getLockupTransactionFromMempool', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        servesNetwork.mockReturnValue(true);
        errorLog = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(() => errorLog.mockRestore());

    it('takes the unspent output that pays the expected amount', async () => {
        mempool([
            { txid: LARGE.txid, vout: 0, value: 80000 },
            { txid: EXACT.txid, vout: 0, value: EXPECTED }
        ]);

        const lockup = await newStore().getLockupTransactionFromMempool(swap());

        expect(lockup).toEqual({ id: EXACT.txid, hex: EXACT.hex });
        expect(fetchedUrls()).toEqual([
            `https://mempool.test/api/address/${LOCKUP_ADDRESS}/utxo`,
            `https://mempool.test/api/tx/${EXACT.txid}/hex`
        ]);
    });

    // what the refund screen passes
    it('takes the lockup address of a Swap', async () => {
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }]);

        const lockup = await newStore().getLockupTransactionFromMempool(
            new Swap(swap())
        );

        expect(lockup).toEqual({ id: EXACT.txid, hex: EXACT.hex });
    });

    it('takes the largest unspent output when none pays the expected amount', async () => {
        mempool([
            { txid: SMALL.txid, vout: 0, value: 20000 },
            { txid: LARGE.txid, vout: 0, value: 80000 }
        ]);

        const lockup = await newStore().getLockupTransactionFromMempool(
            swap({ expectedAmount: 60000 })
        );

        expect(lockup).toEqual({ id: LARGE.txid, hex: LARGE.hex });
    });

    // a malformed entry, here the largest, must not win and fail the lookup
    it('takes a usable unspent output over a malformed one listed with it', async () => {
        mempool([
            { txid: LARGE.txid, vout: -1, value: 80000 },
            { txid: SMALL.txid, vout: 0, value: 20000 }
        ]);

        const lockup = await newStore().getLockupTransactionFromMempool(
            swap({ expectedAmount: 60000 })
        );

        expect(lockup).toEqual({ id: SMALL.txid, hex: SMALL.hex });
        expect(fetchedUrls()).toEqual([
            `https://mempool.test/api/address/${LOCKUP_ADDRESS}/utxo`,
            `https://mempool.test/api/tx/${SMALL.txid}/hex`
        ]);
    });

    // a rescued submarine swap has its amount in `amount`, not in
    // `expectedAmount`, and its lockup address in `lockupAddress`
    it('takes the unspent output that pays the amount of a rescued swap', async () => {
        mempool([
            { txid: LARGE.txid, vout: 0, value: 80000 },
            { txid: EXACT.txid, vout: 0, value: EXPECTED }
        ]);

        const lockup = await newStore().getLockupTransactionFromMempool(
            swap({
                address: undefined,
                lockupAddress: LOCKUP_ADDRESS,
                expectedAmount: undefined,
                amount: EXPECTED
            })
        );

        expect(lockup).toEqual({ id: EXACT.txid, hex: EXACT.hex });
    });

    // Transaction.fromHex stops at the first non-hex character, and the
    // native builder refuses anything that is not hex
    it.each([
        ['whitespace around it', (hex: string) => `\n${hex}\n`],
        ['characters after it that are not hex', (hex: string) => `${hex}zz`]
    ])(
        'returns the hex of the checked transaction for a hex with %s',
        async (_, hexBody) => {
            mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }], {
                hexBody
            });

            const lockup = await newStore().getLockupTransactionFromMempool(
                swap()
            );

            expect(lockup).toEqual({ id: EXACT.txid, hex: EXACT.hex });
        }
    );

    it('asks nothing of a mempool instance on another network', async () => {
        servesNetwork.mockReturnValue(false);
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }]);

        await expect(
            newStore().getLockupTransactionFromMempool(swap())
        ).resolves.toBeUndefined();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it('asks nothing without a lockup address', async () => {
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }]);

        await expect(
            newStore().getLockupTransactionFromMempool(
                swap({ address: undefined })
            )
        ).resolves.toBeUndefined();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    // a rescued swap's lockup address comes from the host unchecked, and it
    // goes into the request URL
    it.each([
        [
            'an address of another network',
            address.fromOutputScript(LOCKUP_SCRIPT, networks.testnet)
        ],
        ['a path in place of an address', '../../tx/abc']
    ])('asks nothing for %s', async (_, lockupAddress) => {
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }]);

        await expect(
            newStore().getLockupTransactionFromMempool(
                swap({ address: undefined, lockupAddress })
            )
        ).resolves.toBeUndefined();
        expect(fetchMock).not.toHaveBeenCalled();
        expect(errorLog).not.toHaveBeenCalled();
    });

    it.each([
        ['no unspent output', []],
        ['a listing that is not an array', { error: 'not found' }],
        [
            'a txid that is not 64 hex characters',
            [{ txid: '../x', vout: 0, value: EXPECTED }]
        ],
        [
            'an output without a numeric value',
            [{ txid: EXACT.txid, vout: 0, value: '50000' }]
        ],
        ['an output without an index', [{ txid: EXACT.txid, value: EXPECTED }]],
        [
            'an output index that is not a whole number',
            [{ txid: EXACT.txid, vout: 0.5, value: EXPECTED }]
        ],
        [
            'a negative output index',
            [{ txid: EXACT.txid, vout: -1, value: EXPECTED }]
        ],
        [
            'a value that is not a whole number',
            [{ txid: EXACT.txid, vout: 0, value: 50000.5 }]
        ],
        [
            'a value too large to be exact',
            [{ txid: EXACT.txid, vout: 0, value: 1e20 }]
        ],
        ['a value of 0', [{ txid: EXACT.txid, vout: 0, value: 0 }]],
        ['a negative value', [{ txid: EXACT.txid, vout: 0, value: -1 }]]
    ])('returns nothing for %s, without fetching a hex', async (_, utxos) => {
        mempool(utxos);

        await expect(
            newStore().getLockupTransactionFromMempool(swap())
        ).resolves.toBeUndefined();
        expect(fetchedUrls()).toEqual([
            `https://mempool.test/api/address/${LOCKUP_ADDRESS}/utxo`
        ]);
        expect(errorLog).not.toHaveBeenCalled();
    });

    it('returns nothing when the utxo listing is not answered with 200', async () => {
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }], {
            utxoStatus: 500
        });

        await expect(
            newStore().getLockupTransactionFromMempool(swap())
        ).resolves.toBeUndefined();
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(errorLog).not.toHaveBeenCalled();
    });

    it('returns nothing when the hex is not answered with 200', async () => {
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }], {
            hexStatus: 404
        });

        await expect(
            newStore().getLockupTransactionFromMempool(swap())
        ).resolves.toBeUndefined();
        expect(errorLog).not.toHaveBeenCalled();
    });

    it('refuses a hex that is not the listed transaction, even one that also funds the lockup address', async () => {
        // the listed output is the unspent one; another transaction's
        // output to the address may already be spent
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }], {
            hexOf: () => LOOKALIKE.txid
        });

        await expect(
            newStore().getLockupTransactionFromMempool(swap())
        ).resolves.toBeUndefined();
    });

    it.each([
        [
            'an output index the transaction does not have',
            { txid: EXACT.txid, vout: 1, value: EXPECTED }
        ],
        [
            'a value the output does not pay',
            { txid: EXACT.txid, vout: 0, value: EXPECTED + 1 }
        ],
        [
            'an output that does not pay the lockup address',
            { txid: ELSEWHERE.txid, vout: 0, value: EXPECTED }
        ]
    ])('refuses a listing with %s', async (_, utxo) => {
        mempool([utxo]);

        await expect(
            newStore().getLockupTransactionFromMempool(swap())
        ).resolves.toBeUndefined();
        expect(errorLog).not.toHaveBeenCalled();
    });

    it('returns nothing when the request fails', async () => {
        fetchMock.mockRejectedValue(new Error('Network request failed'));

        await expect(
            newStore().getLockupTransactionFromMempool(swap())
        ).resolves.toBeUndefined();
        expect(errorLog).toHaveBeenCalled();
    });

    it('does not store what it found with the swap', async () => {
        mempool([{ txid: EXACT.txid, vout: 0, value: EXPECTED }]);

        await newStore().getLockupTransactionFromMempool(swap());

        expect(Storage.setItem).not.toHaveBeenCalled();
    });
});
