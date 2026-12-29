// Separate from SwapStore.test.ts because the mocks are incompatible:
// these tests pin a preimage derivation against known vectors, so they
// need the real ecpair, bitcoinjs-lib and @scure key material that the
// other file stubs out, and a real in-memory Storage rather than a bare
// jest.fn. Same split as UnitsUtils.alt.test.ts and
// AddressUtils-testnet.test.ts.
jest.mock('../stores/Stores');
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (s: string) => s
}));
jest.mock('../utils/LocaleUtils');
jest.mock('react-native-blob-util', () => ({
    __esModule: true,
    default: {
        fetch: jest.fn(),
        fs: { dirs: { LibraryDir: '/lib', DocumentDir: '/docs' } }
    }
}));
// SwapUtils touches the filesystem and save dialog for the rescue key
// export; neither is exercised here
jest.mock('@react-native-documents/picker', () => ({
    saveDocuments: jest.fn()
}));

// SwapStore pulls in SettingsStore, which reaches for the keychain,
// biometrics and Tor at import time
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
jest.mock('../storage', () => {
    const store: { [key: string]: string } = {};
    return {
        __esModule: true,
        default: {
            getItem: jest.fn(async (key: string) => store[key] ?? null),
            setItem: jest.fn(async (key: string, value: string) => {
                store[key] = value;
                return true;
            }),
            removeItem: jest.fn(async (key: string) => {
                delete store[key];
                return true;
            }),
            __store: store
        }
    };
});

import ReactNativeBlobUtil from 'react-native-blob-util';
import SwapStore from './SwapStore';
import Storage from '../storage';
import {
    SWAPS_KEY,
    REVERSE_SWAPS_KEY,
    SWAPS_LAST_USED_KEY,
    SWAPS_RESCUE_KEY,
    buildSubmarineSwapLeaves,
    deriveReverseSwapOutputKey,
    deriveSwapPreimage
} from '../utils/SwapUtils';
import Bolt11Utils from '../utils/Bolt11Utils';
import ecc from '../zeus_modules/noble_ecc';
import Swap from '../models/Swap';
import { ReverseClaimTransaction } from '../models/ClaimTransaction';
import { mnemonicToSeedSync } from '@scure/bip39';
import { HDKey } from '@scure/bip32';
import { crypto, payments } from 'bitcoinjs-lib';

// BIP39 canonical test mnemonic, used as a swap rescue key
const RESCUE_MNEMONIC =
    'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about';

// sha256 of m/44/0/0/0/0 under RESCUE_MNEMONIC, pinned in SwapUtils.test.ts
const KEY_0_PREIMAGE =
    '03c0b3323daab895d806870bd1f050bdca624a24882d3e317b151d537fa75bb7';
const KEY_0_PREIMAGE_HASH = crypto
    .sha256(Buffer.from(KEY_0_PREIMAGE, 'hex'))
    .toString('hex');

const storageBacking = (Storage as any).__store as { [key: string]: string };

const newStore = () =>
    new SwapStore(
        { nodeInfo: { nodeId: 'node-pubkey', isTestNet: false } } as any,
        { settings: {}, implementation: 'lnd' } as any
    );

const setStored = (key: string, swaps: any[]) => {
    storageBacking[key] = JSON.stringify(swaps);
};

const getStored = (key: string) =>
    storageBacking[key] ? JSON.parse(storageBacking[key]) : null;

beforeEach(() => {
    for (const key of Object.keys(storageBacking)) delete storageBacking[key];
    jest.clearAllMocks();
});

describe('SwapStore.getRescuableSwaps', () => {
    const restoreResponse = (swaps: any[]) => {
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
            data: JSON.stringify(swaps)
        });
    };

    it('re-derives the preimage of a rescued reverse swap', async () => {
        // A reverse swap's preimage is chosen by ZEUS and never leaves the
        // device - the host only ever sees sha256(preimage), as the hold
        // invoice's payment hash - so it cannot come back from
        // /swap/restore and has to be derived again from the rescue key.
        restoreResponse([
            {
                id: 'rescued-reverse',
                type: 'reverse',
                claimDetails: { keyIndex: 0, serverPublicKey: 'ab' }
            }
        ]);

        const result = await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        expect(result?.success).toBe(true);

        const [rescued] = getStored(SWAPS_KEY);
        expect(rescued.type).toBe('Reverse');
        // sha256 of m/44/0/0/0/0 under the canonical mnemonic, pinned in
        // SwapUtils.test.ts alongside the payment hash the host committed to
        expect(Buffer.from(rescued.preimage.data).toString('hex')).toBe(
            '03c0b3323daab895d806870bd1f050bdca624a24882d3e317b151d537fa75bb7'
        );
    });

    it('does not put a preimage on a rescued submarine swap', async () => {
        // the host picks a submarine swap's preimage and reveals it on
        // settlement, so there is nothing of ours to re-derive
        restoreResponse([
            {
                id: 'rescued-submarine',
                type: 'submarine',
                refundDetails: { keyIndex: 3 }
            }
        ]);

        await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        const [rescued] = getStored(SWAPS_KEY);
        expect(rescued.type).toBe('Submarine');
        expect(rescued.preimage).toBeUndefined();
    });

    it('takes no claim address, keys or preimage from the host', async () => {
        // A host that could set the claim address would be paid the lockup
        // and learn the preimage, which settles the user's hold invoice
        restoreResponse([
            {
                id: 'rescued-reverse',
                type: 'reverse',
                status: 'transaction.mempool',
                createdAt: 1700000000,
                destinationAddress: 'bc1qhost',
                claimAddressFromWallet: true,
                imported: false,
                preimage: { type: 'Buffer', data: [1, 2, 3] },
                keys: { privateKey: 'host' },
                refundPrivateKey: 'host',
                lockupTransaction: { hex: 'host' },
                txid: 'host',
                claimDetails: {
                    keyIndex: 0,
                    serverPublicKey: 'ab',
                    lockupAddress: 'bc1plockup',
                    timeoutBlockHeight: 900000,
                    amount: 50000,
                    tree: { claimLeaf: { output: 'c1' } },
                    preimageHash: KEY_0_PREIMAGE_HASH,
                    destinationAddress: 'bc1qhost-details',
                    claimAddressFromWallet: true
                }
            }
        ]);

        await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        const [rescued] = getStored(SWAPS_KEY);
        expect(rescued.destinationAddress).toBeUndefined();
        expect(rescued.claimAddressFromWallet).toBeUndefined();
        expect(rescued.lockupTransaction).toBeUndefined();
        expect(rescued.txid).toBeUndefined();
        expect(rescued.refundPrivateKey).toBeUndefined();
        expect(rescued.imported).toBe(true);
        expect(Buffer.from(rescued.preimage.data).toString('hex')).toBe(
            KEY_0_PREIMAGE
        );
        expect(new Swap(rescued).claimDestinationAddress).toBeUndefined();
        // the host's side of the swap is kept for the claim and its checks
        expect(rescued).toMatchObject({
            id: 'rescued-reverse',
            status: 'transaction.mempool',
            createdAt: 1700000000,
            keyIndex: 0,
            serverPublicKey: 'ab',
            lockupAddress: 'bc1plockup',
            timeoutBlockHeight: 900000,
            amount: 50000,
            tree: { claimLeaf: { output: 'c1' } },
            preimageHash: KEY_0_PREIMAGE_HASH
        });
    });

    it('takes no status that is not a string from the host', async () => {
        restoreResponse([
            {
                id: 'rescued-reverse',
                type: 'reverse',
                status: { toString: 1 },
                claimDetails: { keyIndex: 0, serverPublicKey: 'ab' }
            }
        ]);

        await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        const [rescued] = getStored(SWAPS_KEY);
        expect(rescued.id).toBe('rescued-reverse');
        expect(rescued).not.toHaveProperty('status');
    });

    it('keeps a reverse swap whose preimage hash matches, in any case', async () => {
        restoreResponse([
            {
                id: 'rescued-reverse',
                type: 'reverse',
                claimDetails: {
                    keyIndex: 0,
                    preimageHash: KEY_0_PREIMAGE_HASH.toUpperCase()
                }
            }
        ]);

        await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        expect(getStored(SWAPS_KEY).map((s: any) => s.id)).toEqual([
            'rescued-reverse'
        ]);
    });

    it('skips a reverse swap whose preimage hash is not the one at its key index', async () => {
        // the host pointed this swap at another swap's key; claiming it
        // would hand over that swap's preimage
        restoreResponse([
            {
                id: 'wrong-key',
                type: 'reverse',
                claimDetails: { keyIndex: 1, preimageHash: KEY_0_PREIMAGE_HASH }
            },
            {
                id: 'right-key',
                type: 'reverse',
                claimDetails: { keyIndex: 0, preimageHash: KEY_0_PREIMAGE_HASH }
            }
        ]);

        const result = await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        expect(result?.success).toBe(true);
        expect(getStored(SWAPS_KEY).map((s: any) => s.id)).toEqual([
            'right-key'
        ]);
    });

    describe('the key index sent by the host', () => {
        // The key index comes from the host and goes into the BIP32 path.
        // @scure/bip32 throws on most invalid values, failing the whole
        // restore, and derives a hardened or deeper key from "0'" or
        // '0/1'. So anything but a non-negative integer below 2^31 is
        // skipped before deriving, and the valid swaps listed alongside it
        // are still stored.
        it.each([
            ['missing', undefined],
            ['null', null],
            ['an empty string', ''],
            ['not a number', 'x'],
            ['negative', -1],
            ['a negative string', '-1'],
            ['fractional', 1.5],
            ['a fractional string', '1.5'],
            ['hardened', 2 ** 31],
            ['beyond 32 bits', 2 ** 32],
            ['with a hardened suffix', "0'"],
            ['a path', '0/1']
        ])(
            '%s: skips the entry and stores the valid swaps',
            async (_, keyIndex) => {
                restoreResponse([
                    {
                        id: 'valid',
                        type: 'reverse',
                        claimDetails: {
                            keyIndex: 0,
                            preimageHash: KEY_0_PREIMAGE_HASH
                        }
                    },
                    {
                        id: 'hostile',
                        type: 'submarine',
                        refundDetails: { keyIndex }
                    }
                ]);

                const result = await newStore().getRescuableSwaps({
                    seedArray: RESCUE_MNEMONIC.split(' '),
                    host: 'https://swaps.example.com'
                });

                expect(result?.success).toBe(true);
                expect(getStored(SWAPS_KEY).map((s: any) => s.id)).toEqual([
                    'valid'
                ]);
            }
        );

        it('accepts a key index sent as a string of digits', async () => {
            restoreResponse([
                {
                    id: 'string-index',
                    type: 'reverse',
                    claimDetails: {
                        keyIndex: '0',
                        preimageHash: KEY_0_PREIMAGE_HASH
                    }
                }
            ]);

            const result = await newStore().getRescuableSwaps({
                seedArray: RESCUE_MNEMONIC.split(' '),
                host: 'https://swaps.example.com'
            });

            expect(result?.success).toBe(true);
            const [rescued] = getStored(SWAPS_KEY);
            expect(rescued.id).toBe('string-index');
            expect(rescued.keyIndex).toBe(0);
            expect(Buffer.from(rescued.preimage.data).toString('hex')).toBe(
                '03c0b3323daab895d806870bd1f050bdca624a24882d3e317b151d537fa75bb7'
            );
        });
    });

    it('skips a null entry and stores the valid swaps', async () => {
        restoreResponse([
            null,
            {
                id: 'valid',
                type: 'reverse',
                claimDetails: { keyIndex: 0, preimageHash: KEY_0_PREIMAGE_HASH }
            }
        ]);

        const result = await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        expect(result?.success).toBe(true);
        expect(getStored(SWAPS_KEY).map((s: any) => s.id)).toEqual(['valid']);
    });

    it('rejects an invalid rescue key without calling the host', async () => {
        const result = await newStore().getRescuableSwaps({
            seedArray: 'not a valid bip39 mnemonic at all whatsoever'.split(
                ' '
            ),
            host: 'https://swaps.example.com'
        });

        expect(result?.success).toBe(false);
        expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
    });
});

describe('SwapStore.getRescuableSwaps, run again (#4821)', () => {
    const SEED = RESCUE_MNEMONIC.split(' ');
    const HOST = 'https://swaps.example.com';

    const restoreResponse = (swaps: any[]) => {
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
            data: JSON.stringify(swaps)
        });
    };

    const reverseAt = (keyIndex: number, id = 'rescued-reverse') => ({
        id,
        type: 'reverse',
        status: 'transaction.mempool',
        claimDetails: { keyIndex, serverPublicKey: 'ab' }
    });

    // The stored form of a swap rescued before the preimage was re-derived
    // (#4460): the same entry a rescue writes today, keys and all, with no
    // preimage
    const rescueWithoutPreimage = async (keyIndex = 0) => {
        restoreResponse([reverseAt(keyIndex)]);
        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });
        const [stored] = getStored(SWAPS_KEY);
        delete stored.preimage;
        return stored;
    };

    const allStored = () => [
        ...(getStored(SWAPS_KEY) || []),
        ...(getStored(REVERSE_SWAPS_KEY) || [])
    ];

    const preimageOf = (swap: any) =>
        swap.preimage && Buffer.from(swap.preimage.data).toString('hex');

    it('does not append a reverse swap already re-filed under the reverse list', async () => {
        restoreResponse([reverseAt(0)]);
        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });
        // fetchAndUpdateSwaps re-files it
        setStored(REVERSE_SWAPS_KEY, getStored(SWAPS_KEY));
        setStored(SWAPS_KEY, []);
        const before = getStored(REVERSE_SWAPS_KEY);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(getStored(SWAPS_KEY)).toEqual([]);
        expect(getStored(REVERSE_SWAPS_KEY)).toEqual(before);
    });

    it.each([REVERSE_SWAPS_KEY, SWAPS_KEY])(
        'repairs the missing preimage of a swap stored under %s and keeps its other fields',
        async (key) => {
            const stored = await rescueWithoutPreimage();
            const otherKey = key === SWAPS_KEY ? REVERSE_SWAPS_KEY : SWAPS_KEY;
            setStored(otherKey, []);
            setStored(key, [
                {
                    ...stored,
                    status: 'transaction.confirmed',
                    destinationAddress: 'bc1qwallet',
                    claimAddressFromWallet: true
                }
            ]);
            restoreResponse([reverseAt(0)]);

            await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

            const [repaired, ...rest] = allStored();
            expect(rest).toEqual([]);
            expect(getStored(key)).toHaveLength(1);
            expect(preimageOf(repaired)).toBe(KEY_0_PREIMAGE);
            expect(repaired).toMatchObject({
                id: 'rescued-reverse',
                status: 'transaction.confirmed',
                destinationAddress: 'bc1qwallet',
                claimAddressFromWallet: true,
                keys: stored.keys
            });
        }
    );

    it('leaves a stored reverse swap that already has a preimage unchanged', async () => {
        restoreResponse([reverseAt(0)]);
        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });
        const [stored] = getStored(SWAPS_KEY);
        const own = { ...stored, preimage: { type: 'Buffer', data: [7] } };
        setStored(SWAPS_KEY, [own]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([own]);
    });

    it('does not repair a stored swap from a key the host does not point at', async () => {
        // the stored swap uses key 1; a preimage derived at the host's key
        // index 0 would not open its lockup, and belongs to another swap
        const stored = await rescueWithoutPreimage(1);
        setStored(SWAPS_KEY, [stored]);
        restoreResponse([reverseAt(0)]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([stored]);
    });

    it('does not repair a stored swap whose preimage hash is not the derived one', async () => {
        const stored = await rescueWithoutPreimage();
        const withHash = { ...stored, preimageHash: 'ff'.repeat(32) };
        setStored(SWAPS_KEY, [withHash]);
        restoreResponse([reverseAt(0)]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([withHash]);
    });

    it('skips a submarine swap it already has and adds no preimage', async () => {
        const submarine = {
            id: 'rescued-submarine',
            type: 'Submarine',
            status: 'invoice.set'
        };
        setStored(SWAPS_KEY, [submarine]);
        restoreResponse([
            {
                id: 'rescued-submarine',
                type: 'submarine',
                refundDetails: { keyIndex: 3 }
            }
        ]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([submarine]);
    });

    it('collapses copies left by earlier runs, keeping the one with a preimage', async () => {
        restoreResponse([reverseAt(0)]);
        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });
        const [withPreimage] = getStored(SWAPS_KEY);
        const withoutPreimage = { ...withPreimage };
        delete withoutPreimage.preimage;
        const other = { id: 'other', type: 'Reverse' };
        setStored(REVERSE_SWAPS_KEY, [withoutPreimage, other]);
        setStored(SWAPS_KEY, [withPreimage]);
        restoreResponse([reverseAt(0)]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(getStored(REVERSE_SWAPS_KEY)).toEqual([other]);
        expect(getStored(SWAPS_KEY)).toEqual([withPreimage]);
    });

    const submarineAt = (keyIndex: number, lockupAddress?: string) => ({
        id: 'reused',
        type: 'submarine',
        refundDetails: { keyIndex, lockupAddress }
    });

    const storedSubmarineAt = async (
        keyIndex: number,
        lockupAddress?: string
    ) => {
        setStored(SWAPS_KEY, []);
        restoreResponse([submarineAt(keyIndex, lockupAddress)]);
        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });
        const [stored] = getStored(SWAPS_KEY);
        return stored;
    };

    it('keeps two swaps stored under one ID with different keys', async () => {
        // the host gave a later swap the ID of an earlier, funded one, and
        // sent no lockup address, so only the keys tell them apart
        const funded = await storedSubmarineAt(0);
        const later = await storedSubmarineAt(1);
        setStored(SWAPS_KEY, [later, funded]);
        restoreResponse([submarineAt(0)]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([later, funded]);
    });

    it('keeps two swaps stored under one ID and key with different lockup addresses', async () => {
        // the key index starts again at 0 after a rescue on a new install
        const funded = await storedSubmarineAt(0, 'bc1pfunded');
        const later = await storedSubmarineAt(0, 'bc1plater');
        setStored(SWAPS_KEY, [later, funded]);
        restoreResponse([submarineAt(0, 'bc1pfunded')]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([later, funded]);
    });

    it('keeps a swap created here next to a different swap under its ID', async () => {
        const rescued = await storedSubmarineAt(1, 'bc1prescued');
        const created = {
            id: 'reused',
            type: 'Submarine',
            address: 'bc1pcreated'
        };
        setStored(SWAPS_KEY, [rescued, created]);
        restoreResponse([submarineAt(1, 'bc1prescued')]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([rescued, created]);
    });

    it('collapses copies of one submarine swap with the same key and address', async () => {
        const stored = await storedSubmarineAt(0, 'bc1pfunded');
        setStored(SWAPS_KEY, [stored, { ...stored }]);
        restoreResponse([submarineAt(0, 'bc1pfunded')]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toEqual([stored]);
    });

    it('stores a swap the host lists twice only once', async () => {
        restoreResponse([reverseAt(0), reverseAt(0)]);

        await newStore().getRescuableSwaps({ seedArray: SEED, host: HOST });

        expect(allStored()).toHaveLength(1);
    });
});

describe('SwapStore.createSubmarineSwap', () => {
    // regtest BOLT11 vector: 123 sats
    const INVOICE =
        'lnbcrt1230n1pj429x7pp57t97q4awqj3f529snr0pa6senk83sq5pp760qf5a4jzvd7xgwcksdqqcqzzsxqrrsssp57eqtv7vxr46arupna3w4ct0lkf2mqmz9wt044cwkks0rwlnhfr5s9qyyssqragwpwav7nfwv2xyuuamxxj4pnnpzv2hlw7j473repd3sq7st698ta9kmzmygt0w7tmncl56a6mnma0w7e5dlpqd0wy6x3v35rssldspjhh8p0';
    const SERVER_PUBKEY = Buffer.from(
        ecc.pointFromScalar(Buffer.alloc(32, 2), true)!
    );
    const TIMEOUT = 900000;
    afterEach(() => (ReactNativeBlobUtil.fetch as jest.Mock).mockReset());

    // Answers the tip height lookup, and the swap request with the swap
    // tree a Boltz-style host builds for the request's refund key and the
    // invoice's payment hash, so the response passes its checks
    const create = async (id: string) => {
        storageBacking[SWAPS_RESCUE_KEY] = RESCUE_MNEMONIC;
        storageBacking[SWAPS_LAST_USED_KEY] = '0';
        (ReactNativeBlobUtil.fetch as jest.Mock).mockImplementation(
            async (_method: string, url: string, _headers: any, body: any) => {
                if (url.endsWith('/blocks/tip/height')) {
                    return {
                        info: () => ({ status: 200 }),
                        text: () => String(TIMEOUT - 100)
                    };
                }
                const refundPubKey = Buffer.from(
                    JSON.parse(body).refundPublicKey,
                    'hex'
                );
                const { claimLeaf, refundLeaf } = buildSubmarineSwapLeaves({
                    claimPubKey: SERVER_PUBKEY,
                    refundPubKey,
                    preimageHash: Buffer.from(
                        Bolt11Utils.decode(INVOICE).payment_hash || '',
                        'hex'
                    ),
                    timeoutBlockHeight: TIMEOUT
                });
                const pubkey = deriveReverseSwapOutputKey({
                    ourPubKey: refundPubKey,
                    serverPubKey: SERVER_PUBKEY,
                    claimLeaf,
                    refundLeaf
                });
                return {
                    data: JSON.stringify({
                        id,
                        address: payments.p2tr({ pubkey }).address,
                        expectedAmount: 424,
                        swapTree: {
                            claimLeaf: {
                                version: 192,
                                output: claimLeaf.toString('hex')
                            },
                            refundLeaf: {
                                version: 192,
                                output: refundLeaf.toString('hex')
                            }
                        },
                        claimPublicKey: SERVER_PUBKEY.toString('hex'),
                        timeoutBlockHeight: TIMEOUT
                    })
                };
            }
        );
        const store = newStore();
        // 0.5% and 300 sats: up to 424 sats to send for 123
        store.subInfo = { fees: { percentage: 0.5, minerFees: 300 } };
        const navigation = { navigate: jest.fn() };
        await store.createSubmarineSwap(INVOICE, navigation);
        return { store, navigation };
    };

    it('saves and opens a swap with a new ID', async () => {
        setStored(SWAPS_KEY, [{ id: 'funded', address: 'bc1pfunded' }]);

        const { store, navigation } = await create('new');

        expect(store.apiError).toBe('');
        expect(getStored(SWAPS_KEY).map((s: any) => s.id)).toEqual([
            'new',
            'funded'
        ]);
        expect(navigation.navigate).toHaveBeenCalledWith(
            'SwapDetails',
            expect.anything()
        );
    });

    it.each([SWAPS_KEY, REVERSE_SWAPS_KEY])(
        'does not save or open a swap whose ID is already stored under %s',
        async (key) => {
            const stored = [{ id: 'funded', address: 'bc1pfunded' }];
            setStored(key, stored);

            const { store, navigation } = await create('funded');

            expect(store.apiError).toBe('views.Swaps.swapIdInUse');
            expect(store.loading).toBe(false);
            expect([
                ...(getStored(SWAPS_KEY) || []),
                ...(getStored(REVERSE_SWAPS_KEY) || [])
            ]).toEqual(stored);
            expect(navigation.navigate).not.toHaveBeenCalled();
        }
    );
});

describe('SwapStore.updateSwapDestinationAddress', () => {
    it('records the address on a reverse swap', async () => {
        setStored(REVERSE_SWAPS_KEY, [{ id: 'other' }, { id: 'reverse-swap' }]);

        const updated = await newStore().updateSwapDestinationAddress(
            'reverse-swap',
            'bc1qclaim'
        );

        expect(updated).toBe(true);
        expect(getStored(REVERSE_SWAPS_KEY)).toEqual([
            { id: 'other' },
            {
                id: 'reverse-swap',
                destinationAddress: 'bc1qclaim',
                claimAddressFromWallet: true
            }
        ]);
    });

    it('finds a rescued swap still filed under the submarine list', async () => {
        // getRescuableSwaps writes every rescued swap to SWAPS_KEY whatever
        // its type; only the next fetchAndUpdateSwaps re-files it
        setStored(REVERSE_SWAPS_KEY, [{ id: 'unrelated' }]);
        setStored(SWAPS_KEY, [{ id: 'rescued-reverse', imported: true }]);

        const updated = await newStore().updateSwapDestinationAddress(
            'rescued-reverse',
            'bc1qclaim'
        );

        expect(updated).toBe(true);
        expect(getStored(SWAPS_KEY)).toEqual([
            {
                id: 'rescued-reverse',
                imported: true,
                destinationAddress: 'bc1qclaim',
                claimAddressFromWallet: true
            }
        ]);
        expect(getStored(REVERSE_SWAPS_KEY)).toEqual([{ id: 'unrelated' }]);
    });

    it('overwrites an address already on the swap', async () => {
        setStored(REVERSE_SWAPS_KEY, [
            { id: 'reverse-swap', destinationAddress: 'bc1qold' }
        ]);

        await newStore().updateSwapDestinationAddress(
            'reverse-swap',
            'bc1qnew'
        );

        expect(getStored(REVERSE_SWAPS_KEY)[0].destinationAddress).toBe(
            'bc1qnew'
        );
    });

    it('writes nothing when no stored swap matches', async () => {
        setStored(REVERSE_SWAPS_KEY, [{ id: 'reverse-swap' }]);
        setStored(SWAPS_KEY, [{ id: 'submarine-swap' }]);

        const updated = await newStore().updateSwapDestinationAddress(
            'unknown-swap',
            'bc1qclaim'
        );

        expect(updated).toBe(false);
        expect(Storage.setItem).not.toHaveBeenCalled();
    });
});

describe('SwapStore.resolveClaimAddress', () => {
    it('returns the address already on the swap without generating one', async () => {
        const getNewAddress = jest.fn();

        const address = await newStore().resolveClaimAddress({
            swapId: 'reverse-swap',
            destinationAddress: 'bc1qpicked',
            canReceiveOnchain: true,
            getNewAddress
        });

        expect(address).toBe('bc1qpicked');
        expect(getNewAddress).not.toHaveBeenCalled();
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('returns nothing on a wallet that cannot receive on-chain', async () => {
        setStored(REVERSE_SWAPS_KEY, [{ id: 'reverse-swap' }]);
        const getNewAddress = jest.fn();

        const address = await newStore().resolveClaimAddress({
            swapId: 'reverse-swap',
            canReceiveOnchain: false,
            getNewAddress
        });

        expect(address).toBe('');
        expect(getNewAddress).not.toHaveBeenCalled();
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('persists nothing when no address comes back', async () => {
        // InvoicesStore.getNewAddress catches backend errors and resolves
        // undefined rather than rejecting
        setStored(REVERSE_SWAPS_KEY, [{ id: 'reverse-swap' }]);

        const address = await newStore().resolveClaimAddress({
            swapId: 'reverse-swap',
            canReceiveOnchain: true,
            getNewAddress: jest.fn().mockResolvedValue(undefined)
        });

        expect(address).toBe('');
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('persists nothing when generating an address throws', async () => {
        setStored(REVERSE_SWAPS_KEY, [{ id: 'reverse-swap' }]);

        const address = await newStore().resolveClaimAddress({
            swapId: 'reverse-swap',
            canReceiveOnchain: true,
            getNewAddress: jest.fn().mockRejectedValue(new Error('offline'))
        });

        expect(address).toBe('');
        expect(Storage.setItem).not.toHaveBeenCalled();
    });

    it('persists a fresh address against the swap and returns it', async () => {
        setStored(REVERSE_SWAPS_KEY, [{ id: 'reverse-swap' }]);

        const address = await newStore().resolveClaimAddress({
            swapId: 'reverse-swap',
            canReceiveOnchain: true,
            getNewAddress: jest.fn().mockResolvedValue('bc1qfresh')
        });

        expect(address).toBe('bc1qfresh');
        expect(getStored(REVERSE_SWAPS_KEY)).toEqual([
            {
                id: 'reverse-swap',
                destinationAddress: 'bc1qfresh',
                claimAddressFromWallet: true
            }
        ]);
    });
});

describe('rescued reverse swap, from storage to claim', () => {
    it('builds a claim with the re-derived preimage and key', async () => {
        // Covers the whole path the bug broke: the rescued swap goes through
        // JSON in storage (preimage and key become { type: 'Buffer', data }
        // shapes), gets a claim address, and must still yield a buildable
        // claim carrying the preimage the host committed to.
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
            data: JSON.stringify([
                {
                    id: 'rescued-reverse',
                    type: 'reverse',
                    status: 'transaction.mempool',
                    destinationAddress: 'bc1qhost',
                    claimDetails: {
                        keyIndex: 0,
                        serverPublicKey: 'ab',
                        lockupAddress: 'bc1plockup',
                        tree: {
                            claimLeaf: { output: 'c1' },
                            refundLeaf: { output: 'r1' }
                        }
                    }
                }
            ])
        });

        const store = newStore();
        await store.getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        const [stored] = getStored(SWAPS_KEY);
        // SwapDetails reads the claim address through the model
        const destinationAddress = await store.resolveClaimAddress({
            swapId: stored.id,
            destinationAddress: new Swap(stored).claimDestinationAddress,
            canReceiveOnchain: true,
            getNewAddress: jest.fn().mockResolvedValue('bc1qclaim')
        });

        const claim = ReverseClaimTransaction.build({
            swap: new Swap({ ...getStored(SWAPS_KEY)[0] }),
            transactionHex: '00',
            feeRate: 2,
            minerFee: 200
        });

        const childPrivateKey = HDKey.fromMasterSeed(
            mnemonicToSeedSync(RESCUE_MNEMONIC)
        ).derive('m/44/0/0/0/0').privateKey!;

        expect(destinationAddress).toBe('bc1qclaim');
        expect(claim).not.toBeNull();
        expect(claim!.preimageHex).toBe(
            '03c0b3323daab895d806870bd1f050bdca624a24882d3e317b151d537fa75bb7'
        );
        expect(claim!.privateKey).toBe(
            Buffer.from(childPrivateKey).toString('hex')
        );
        expect(claim!.destinationAddress).toBe('bc1qclaim');
        expect(claim!.lockupAddress).toBe('bc1plockup');
        expect(claim!.servicePubKey).toBe('ab');
    });
});

describe('Swap.claimDestinationAddress', () => {
    it('uses the address picked for a swap created on this device', () => {
        expect(
            new Swap({ id: 's', destinationAddress: 'bc1qpicked' })
                .claimDestinationAddress
        ).toBe('bc1qpicked');
    });

    it('ignores an address a rescue stored from the host', () => {
        // rescues before the field allow-list copied /swap/restore verbatim
        expect(
            new Swap({
                id: 's',
                imported: true,
                destinationAddress: 'bc1qhost'
            }).claimDestinationAddress
        ).toBeUndefined();
    });

    it('does not trust a persisted wallet-origin marker on a rescued swap', () => {
        expect(
            new Swap({
                id: 's',
                imported: true,
                destinationAddress: 'bc1qwallet',
                claimAddressFromWallet: true
            }).claimDestinationAddress
        ).toBeUndefined();
    });

    it('replaces a host address stored by an earlier rescue with a wallet address', async () => {
        setStored(SWAPS_KEY, [
            { id: 'old-rescue', imported: true, destinationAddress: 'bc1qhost' }
        ]);
        const store = newStore();

        const address = await store.resolveClaimAddress({
            swapId: 'old-rescue',
            destinationAddress: new Swap(getStored(SWAPS_KEY)[0])
                .claimDestinationAddress,
            canReceiveOnchain: true,
            getNewAddress: jest.fn().mockResolvedValue('bc1qwallet')
        });

        expect(address).toBe('bc1qwallet');
        // A saved marker cannot distinguish a wallet address from a legacy
        // host field. A later attempt must resolve through the wallet again.
        expect(
            new Swap(getStored(SWAPS_KEY)[0]).claimDestinationAddress
        ).toBeUndefined();
    });
});

// A reverse swap's preimage is derived from the rescue key at the key index
// counter, and claiming the swap hands it to the host. The counter is
// stored apart from the key, so a restored key must not start it over.
describe('SwapStore key index after a rescue key restore', () => {
    const preimageAt = (index: number) => {
        const hdKey = HDKey.fromMasterSeed(mnemonicToSeedSync(RESCUE_MNEMONIC));
        return deriveSwapPreimage(
            hdKey.derive(`m/44/0/0/0/${index}`).privateKey!
        ).toString('hex');
    };

    const answer = (status: number, data: string) => ({
        info: () => ({ status }),
        data
    });

    const hostLists = (swaps: any[]) =>
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue(
            answer(200, JSON.stringify(swaps))
        );

    const HOST_SWAPS = [
        {
            id: 'claimed-reverse',
            type: 'reverse',
            claimDetails: { keyIndex: 0, preimageHash: KEY_0_PREIMAGE_HASH }
        },
        { id: 'refunded', type: 'submarine', refundDetails: { keyIndex: 1 } }
    ];

    beforeEach(() => {
        // restored on an empty install: the key, and no counter
        storageBacking[SWAPS_RESCUE_KEY] = RESCUE_MNEMONIC;
    });

    it('skips the indexes the host lists before deriving a new preimage', async () => {
        hostLists(HOST_SWAPS);
        const store = newStore();

        const { index } = await store.generateNewKey();

        expect(index).toBe(2);
        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBe('3');
        const preimage = await store.derivePreimageFromRescueKey(index);
        expect(preimage.toString('hex')).not.toBe(KEY_0_PREIMAGE);
        expect(preimage.toString('hex')).toBe(preimageAt(2));

        const [method, url, , body] = (ReactNativeBlobUtil.fetch as jest.Mock)
            .mock.calls[0];
        expect([method, url]).toEqual([
            'POST',
            'https://satsrouting.exchange/v2/swap/restore'
        ]);
        expect(JSON.parse(body).xpub).toBe(store.getXpub(RESCUE_MNEMONIC));
    });

    it('asks the host once, then counts on from the stored counter', async () => {
        hostLists(HOST_SWAPS);
        const store = newStore();

        await store.generateNewKey();
        const { index } = await store.generateNewKey();

        expect(index).toBe(3);
        expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledTimes(1);
    });

    it('skips the indexes of swaps rescued into storage', async () => {
        hostLists([]);
        setStored(SWAPS_KEY, [{ id: 'rescued', keyIndex: 4 }]);

        const { index } = await newStore().generateNewKey();

        expect(index).toBe(5);
    });

    it('still derives a key when the host lists the last non-hardened index', async () => {
        hostLists([
            ...HOST_SWAPS,
            {
                id: 'last',
                type: 'reverse',
                claimDetails: { keyIndex: 2147483647 }
            }
        ]);
        const store = newStore();

        const { index, keys } = await store.generateNewKey();

        expect(index).toBe(2);
        expect(keys.publicKey).toBeDefined();
        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBe('3');
    });

    it('starts at 0 when the key has no swaps', async () => {
        hostLists([]);

        const { index } = await newStore().generateNewKey();

        expect(index).toBe(0);
    });

    it.each([
        ['cannot be reached', () => Promise.reject(new Error('offline'))],
        ['answers with an error', async () => answer(400, '{"error":"nope"}')],
        ['answers 200 with an empty body', async () => answer(200, '')],
        ['answers 500 with an empty body', async () => answer(500, '')],
        ['answers a list with an error status', async () => answer(503, '[]')]
    ])(
        'creates no key while the host %s',
        async (_, answer: () => Promise<any>) => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            (ReactNativeBlobUtil.fetch as jest.Mock).mockImplementation(answer);

            await expect(newStore().generateNewKey()).rejects.toThrow(
                'views.Swaps.usedKeysUnavailable'
            );
            expect(storageBacking[SWAPS_LAST_USED_KEY]).toBeUndefined();
        }
    );

    it('does not ask the host while the counter is stored', async () => {
        storageBacking[SWAPS_LAST_USED_KEY] = '7';

        const { index } = await newStore().generateNewKey();

        expect(index).toBe(7);
        expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
    });

    it('gives two swaps created at once different indexes', async () => {
        storageBacking[SWAPS_LAST_USED_KEY] = '7';
        const store = newStore();

        const [a, b] = await Promise.all([
            store.generateNewKey(),
            store.generateNewKey()
        ]);

        expect([a.index, b.index].sort()).toEqual([7, 8]);
        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBe('9');
    });

    it('asks the host once for two swaps created at once after a restore', async () => {
        hostLists(HOST_SWAPS);
        const store = newStore();

        const [a, b] = await Promise.all([
            store.generateNewKey(),
            store.generateNewKey()
        ]);

        expect([a.index, b.index].sort()).toEqual([2, 3]);
        expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledTimes(1);
    });

    it('allocates the next index after a failed allocation', async () => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        (ReactNativeBlobUtil.fetch as jest.Mock)
            .mockRejectedValueOnce(new Error('offline'))
            .mockResolvedValue(answer(200, JSON.stringify(HOST_SWAPS)));
        const store = newStore();

        const [failed, next] = await Promise.allSettled([
            store.generateNewKey(),
            store.generateNewKey()
        ]);

        expect(failed.status).toBe('rejected');
        expect(next).toEqual({
            status: 'fulfilled',
            value: expect.objectContaining({ index: 2 })
        });
    });

    it('starts a newly generated key at 0 without asking the host', async () => {
        delete storageBacking[SWAPS_RESCUE_KEY];
        storageBacking[SWAPS_LAST_USED_KEY] = '7';
        const store = newStore();

        await store.generateRescueKey();
        const { index } = await store.generateNewKey();

        expect(index).toBe(0);
        expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
    });

    it('clears a stale counter before writing a restored rescue key', async () => {
        delete storageBacking[SWAPS_RESCUE_KEY];
        storageBacking[SWAPS_LAST_USED_KEY] = '0';
        hostLists(HOST_SWAPS);
        const store = newStore();

        await store.restoreRescueKey(RESCUE_MNEMONIC);

        expect(storageBacking[SWAPS_RESCUE_KEY]).toBe(RESCUE_MNEMONIC);
        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBeUndefined();
        const removeOrder = (Storage.removeItem as jest.Mock).mock
            .invocationCallOrder[0];
        const setOrder = (Storage.setItem as jest.Mock).mock
            .invocationCallOrder[0];
        expect(removeOrder).toBeLessThan(setOrder);

        const { index } = await store.generateNewKey();

        expect(index).toBe(2);
        expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledTimes(1);
    });

    it('moves the counter past the swaps found by Restore swaps', async () => {
        storageBacking[SWAPS_LAST_USED_KEY] = '1';
        hostLists(HOST_SWAPS);

        await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBe('2');
    });

    it('leaves a missing counter to the current host after Restore swaps from another', async () => {
        // another host lists the swap at index 1; the current host has
        // seen indexes up to 5 under the same key
        (ReactNativeBlobUtil.fetch as jest.Mock)
            .mockResolvedValueOnce(answer(200, JSON.stringify(HOST_SWAPS)))
            .mockResolvedValueOnce(
                answer(
                    200,
                    JSON.stringify([
                        {
                            id: 'current-host',
                            type: 'submarine',
                            refundDetails: { keyIndex: 5 }
                        }
                    ])
                )
            );
        const store = newStore();

        await store.getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });
        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBeUndefined();

        const { index } = await store.generateNewKey();

        expect(index).toBe(6);
        expect((ReactNativeBlobUtil.fetch as jest.Mock).mock.calls[1][1]).toBe(
            'https://satsrouting.exchange/v2/swap/restore'
        );
    });

    it('counts the swaps rescued from another host when the current host lists none', async () => {
        (ReactNativeBlobUtil.fetch as jest.Mock)
            .mockResolvedValueOnce(answer(200, JSON.stringify(HOST_SWAPS)))
            .mockResolvedValueOnce(answer(200, '[]'));
        const store = newStore();

        await store.getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });
        const { index } = await store.generateNewKey();

        expect(index).toBe(2);
    });

    it('never moves the counter back', async () => {
        storageBacking[SWAPS_LAST_USED_KEY] = '9';
        hostLists(HOST_SWAPS);

        await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBe('9');
    });

    it('leaves the counter alone for swaps of another rescue key', async () => {
        storageBacking[SWAPS_RESCUE_KEY] =
            'zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo zoo wrong';
        storageBacking[SWAPS_LAST_USED_KEY] = '1';
        hostLists(HOST_SWAPS);

        await newStore().getRescuableSwaps({
            seedArray: RESCUE_MNEMONIC.split(' '),
            host: 'https://swaps.example.com'
        });

        expect(storageBacking[SWAPS_LAST_USED_KEY]).toBe('1');
    });
});
