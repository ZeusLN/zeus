jest.mock('./Stores', () => ({
    connectivityStore: {
        isOffline: false,
        start: jest.fn(),
        stop: jest.fn(),
        onReconnect: jest.fn()
    }
}));
jest.mock('./SettingsStore', () => ({ DEFAULT_NOSTR_RELAYS: [] }));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('@nostr-dev-kit/ndk', () => ({
    __esModule: true,
    default: jest.fn()
}));
jest.mock('../utils/NostrUtils', () => ({}));
jest.mock('../utils/NostrMintBackup', () => ({}));
jest.mock('../utils/MigrationUtils', () => ({
    __esModule: true,
    default: {
        migrateLegacyCashuKeysToNodeDir: jest.fn().mockResolvedValue(undefined),
        migrateCashuSeedVersion: jest.fn().mockResolvedValue(undefined)
    }
}));
jest.mock('../utils/ThemeUtils', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {}
}));
jest.mock('../utils/LocaleUtils', () => ({ localeString: (s: string) => s }));
jest.mock('../NavigationService', () => ({}));

// The native CDK module keeps one wallet open at a time: initializeWallet
// opens that mnemonic's database and every later call acts on whichever
// database is open when it arrives
type Database = { mints: string[]; received: string[] };
const mockCdk = {
    databases: {} as Record<string, Database>,
    openMnemonic: '',
    // The first receive() waits on the mint until the test releases it
    answerFirstClaim: undefined as (() => void) | undefined,
    // Claims of these tokens fail as already spent
    spentTokens: [] as string[],
    // Claims of these tokens fail with a mint error that is neither
    // already spent nor a network error
    failTokens: [] as string[],
    // Claims of these tokens fail with a Network error
    networkErrorTokens: [] as string[],
    // The first claim of each of these tokens waits until the test answers
    // it through heldClaims
    holdTokens: [] as string[],
    heldClaims: {} as Record<string, () => void>,
    // addMint() of this mint waits until the test answers or fails it
    holdMint: '',
    answerAddMint: undefined as (() => void) | undefined,
    failAddMint: undefined as ((error: Error) => void) | undefined,
    // Runs once when the next getBalances() call arrives
    onGetBalances: undefined as (() => void) | undefined,
    // Every receive() call in the order it reached the mint, and the tokens
    // the mint has redeemed: a second claim of one fails as already spent
    submitted: [] as string[],
    redeemed: [] as string[],
    // restoreLostProofs() calls wait until the test answers them
    restoreCalls: [] as string[],
    answerRestore: undefined as
        | ((result: number | undefined | null) => void)
        | undefined
};
const mockOpenDatabase = () => mockCdk.databases[mockCdk.openMnemonic];
jest.mock('../cashu-cdk', () => ({
    isAvailable: () => true,
    initializeWallet: async (mnemonic: string) => {
        mockCdk.databases[mnemonic] ??= { mints: [], received: [] };
        mockCdk.openMnemonic = mnemonic;
    },
    addMint: async (mintUrl: string) => {
        const { mints } = mockOpenDatabase();
        if (mintUrl === mockCdk.holdMint && !mockCdk.answerAddMint) {
            await new Promise<void>((resolve, reject) => {
                mockCdk.answerAddMint = resolve;
                mockCdk.failAddMint = reject;
            });
        }
        if (!mints.includes(mintUrl)) mints.push(mintUrl);
    },
    removeMint: async () => {},
    getMintUrls: async () => [...mockOpenDatabase().mints],
    receive: async (encodedToken: string) => {
        const database = mockOpenDatabase();
        mockCdk.submitted.push(encodedToken);
        if (!mockCdk.answerFirstClaim) {
            await new Promise<void>((resolve) => {
                mockCdk.answerFirstClaim = resolve;
            });
        }
        if (mockCdk.holdTokens.includes(encodedToken)) {
            mockCdk.holdTokens = mockCdk.holdTokens.filter(
                (token) => token !== encodedToken
            );
            await new Promise<void>((resolve) => {
                mockCdk.heldClaims[encodedToken] = resolve;
            });
        }
        if (
            mockCdk.spentTokens.includes(encodedToken) ||
            mockCdk.redeemed.includes(encodedToken)
        ) {
            throw new Error('Token already spent');
        }
        if (mockCdk.networkErrorTokens.includes(encodedToken)) {
            throw Object.assign(
                new Error('Http transport error None: connection reset'),
                { type: 'Network' }
            );
        }
        if (mockCdk.failTokens.includes(encodedToken)) {
            throw new Error('Mint returned an unknown error');
        }
        mockCdk.redeemed.push(encodedToken);
        database.received.push(encodedToken);
        return 100;
    },
    restore: async () => 0,
    restoreLostProofs: async (mintUrl: string) => {
        mockCdk.restoreCalls.push(mintUrl);
        return await new Promise<number | undefined | null>((resolve) => {
            mockCdk.answerRestore = resolve;
        });
    },
    getBalances: async () => {
        const onGetBalances = mockCdk.onGetBalances;
        mockCdk.onGetBalances = undefined;
        onGetBalances?.();
        return {};
    },
    getTotalBalance: async () => 0,
    listTransactions: async () => []
}));

const mockKeychain: Record<string, string> = {};
jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(async (key: string) => mockKeychain[key] ?? false),
        setItem: jest.fn(async (key: string, value: any) => {
            mockKeychain[key] =
                typeof value === 'string' ? value : JSON.stringify(value);
            return true;
        }),
        removeItem: jest.fn(async (key: string) => {
            delete mockKeychain[key];
        })
    },
    getRawItem: jest.fn(),
    removeRawItem: jest.fn(),
    KEY_PREFIX: 'zeus:'
}));

import { Alert } from 'react-native';

import Storage from '../storage';
import CashuStore from './CashuStore';
import { connectivityStore } from './Stores';
import CashuToken from '../models/CashuToken';

// BIP-39 test vectors, never real wallets
const SEED_A = `${'abandon '.repeat(11)}about`;
const SEED_B =
    'legal winner thank year wave sausage worth useful legal winner thank yellow';

// An embedded wallet as initializeWallets() finds it in the keychain, with
// the tokens claimTokenOffline() queued while the phone had no network.
// tokenMints gives single tokens a mint other than tokenMint
const storeWallet = (
    lndDir: string,
    seed: string,
    mint: string,
    queuedTokens: string[],
    tokenMint = mint,
    tokenMints: Record<string, string> = {}
) => {
    mockKeychain[`${lndDir}-cashu-seed-phrase`] = JSON.stringify(
        seed.split(' ')
    );
    mockKeychain[`${lndDir}-cashu-seed-version`] = 'v2-bip39';
    mockKeychain[`${lndDir}-cashu-mintUrls`] = JSON.stringify([mint]);
    mockKeychain[`${lndDir}-cashu-selectedMintUrl`] = mint;
    mockKeychain[`${lndDir}-cashu-offline-pending-tokens`] = JSON.stringify(
        queuedTokens.map((encodedToken) => ({
            mint: tokenMints[encodedToken] ?? tokenMint,
            unit: 'sat',
            proofs: [
                { amount: 100, id: '00ad', secret: encodedToken, C: '02' }
            ],
            encodedToken,
            received: true,
            pendingClaim: true
        }))
    );
};

const storedTokens = (key: string) =>
    JSON.parse(mockKeychain[key] || '[]').map(
        (token: any) => token.encodedToken
    );

let settingsStore: any;
let store: CashuStore;
let sweeps: jest.SpyInstance;

// What Wallet.fetchDataCore() does when the user selects wallet B:
// SettingsStore has already loaded B's node, then the store is reset
const switchToWalletB = () => {
    settingsStore.lndDir = 'walletB';
    store.reset();
};

// Wallet B is stored with one queued token; queue wallet A's tokens and
// open the store on wallet A, which starts A's sweep. With newMint, A's
// tokens come from a mint A has not added, and adding it waits until the
// test calls answerAddMint
const startOnWalletA = async (
    queuedTokens: string[],
    newMint?: string,
    tokenMints?: Record<string, string>
) => {
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    Object.keys(mockKeychain).forEach((key) => delete mockKeychain[key]);
    mockCdk.databases = {};
    mockCdk.openMnemonic = '';
    mockCdk.answerFirstClaim = undefined;
    mockCdk.spentTokens = [];
    mockCdk.failTokens = [];
    mockCdk.networkErrorTokens = [];
    mockCdk.holdTokens = [];
    mockCdk.heldClaims = {};
    mockCdk.holdMint = newMint ?? '';
    mockCdk.answerAddMint = undefined;
    mockCdk.failAddMint = undefined;
    mockCdk.onGetBalances = undefined;
    mockCdk.submitted = [];
    mockCdk.redeemed = [];
    mockCdk.restoreCalls = [];
    mockCdk.answerRestore = undefined;

    storeWallet(
        'walletA',
        SEED_A,
        'https://mint-a.example',
        queuedTokens,
        newMint,
        tokenMints
    );
    storeWallet('walletB', SEED_B, 'https://mint-b.example', [
        'token-for-wallet-B'
    ]);

    settingsStore = {
        implementation: 'embedded-lnd',
        lndDir: 'walletA',
        settings: { ecash: { enableCashu: true } },
        updateSettingsGroup: jest.fn()
    };
    store = new CashuStore(
        settingsStore,
        {} as any,
        { channels: [] } as any,
        {} as any
    );
    sweeps = jest.spyOn(store, 'sweepOfflinePendingTokens');
    // the background mint-info fetch arms a timer that would outlive
    // the test
    jest.spyOn(store, 'fetchMintInfo').mockResolvedValue(null);

    await store.initializeWallets();
    await new Promise(setImmediate);
    expect(mockCdk.openMnemonic).toBe(SEED_A);
};

afterEach(() => jest.restoreAllMocks());

describe('CashuStore offline-token sweep across a wallet switch', () => {
    beforeEach(async () => {
        // A's sweep runs until A's first claim, which then waits on the mint
        await startOnWalletA(['token-1-for-wallet-A', 'token-2-for-wallet-A']);
        expect(mockCdk.answerFirstClaim).toBeDefined();
    });

    it("leaves wallet B's stored offline queue alone", async () => {
        switchToWalletB();

        // A's first claim returns while B's node is still starting
        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        expect(storedTokens('walletB-cashu-offline-pending-tokens')).toEqual([
            'token-for-wallet-B'
        ]);
    });

    it("does not claim wallet A's tokens into wallet B's CDK database", async () => {
        switchToWalletB();
        // B's initializeCDK waits for A's claim before it opens B's database
        const openB = store.initializeWallets();
        await new Promise(setImmediate);
        expect(mockCdk.openMnemonic).toBe(SEED_A);

        // A's first claim returns while B's node is starting
        mockCdk.answerFirstClaim!();
        await openB;
        // B's own sweep claims B's token
        await sweeps.mock.results[1].value;
        expect(mockCdk.openMnemonic).toBe(SEED_B);
        await sweeps.mock.results[0].value;

        expect(mockCdk.databases[SEED_B].received).toEqual([
            'token-for-wallet-B'
        ]);
        expect(mockCdk.databases[SEED_A].received).toEqual([
            'token-1-for-wallet-A'
        ]);
        expect(store.offlinePendingTokens).toEqual([]);
    });

    it("updates wallet A's stored queues with what its sweep got done", async () => {
        switchToWalletB();

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        // The claimed token leaves A's queue, the unclaimed one stays
        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual([
            'token-2-for-wallet-A'
        ]);
    });

    it("keeps tokens added to wallet A's stored queue after its sweep started", async () => {
        const queued = JSON.parse(
            mockKeychain['walletA-cashu-offline-pending-tokens']
        );
        mockKeychain['walletA-cashu-offline-pending-tokens'] = JSON.stringify([
            ...queued,
            { ...queued[0], encodedToken: 'token-3-for-wallet-A' }
        ]);
        switchToWalletB();

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual([
            'token-2-for-wallet-A',
            'token-3-for-wallet-A'
        ]);
    });

    it("files tokens the mint reported spent under wallet A's spent list", async () => {
        mockCdk.spentTokens = ['token-1-for-wallet-A'];
        mockKeychain['walletA-cashu-offline-spent-tokens'] = JSON.stringify([
            { encodedToken: 'token-0-for-wallet-A', spent: true }
        ]);
        switchToWalletB();

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual([
            'token-2-for-wallet-A'
        ]);
        expect(storedTokens('walletA-cashu-offline-spent-tokens')).toEqual([
            'token-0-for-wallet-A',
            'token-1-for-wallet-A'
        ]);
        // Nothing of A's reaches the store, which now belongs to B
        expect(store.offlineSpentTokens).toEqual([]);
        expect(store.showOfflineSpentAlert).toBe(false);
    });

    it("keeps a token whose claim failed in wallet A's stored queue", async () => {
        mockCdk.failTokens = ['token-1-for-wallet-A'];
        switchToWalletB();

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        // A's next sweep retries the failed token
        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);
    });

    it("keeps wallet A's spent list when the switch comes during the final write", async () => {
        mockCdk.spentTokens = ['token-1-for-wallet-A'];
        // A's spent list as initializeWallets() loaded it
        store.offlineSpentTokens = [
            new CashuToken({
                encodedToken: 'token-0-for-wallet-A',
                spent: true
            } as any)
        ];
        // A's sweep has finished claiming when B is selected, while it
        // writes A's pending queue
        const setItem = jest.mocked(Storage.setItem);
        const write = setItem.getMockImplementation()!;
        setItem.mockImplementation(async (key: string, value: any) => {
            if (key === 'walletA-cashu-offline-pending-tokens') {
                setItem.mockImplementation(write);
                switchToWalletB();
            }
            return write(key, value);
        });

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        expect(storedTokens('walletA-cashu-offline-spent-tokens')).toEqual([
            'token-0-for-wallet-A',
            'token-1-for-wallet-A'
        ]);
    });

    it("shows wallet A's claim summary when no switch comes", async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        expect(alert).toHaveBeenCalledWith(
            'cashu.offlinePending.claimedTitle',
            '2 cashu.offlinePending.claimedMessage'
        );
    });

    it("does not show wallet A's claim summary in wallet B when the switch comes during the final write", async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const setItem = jest.mocked(Storage.setItem);
        const write = setItem.getMockImplementation()!;
        setItem.mockImplementation(async (key: string, value: any) => {
            if (key === 'walletA-cashu-offline-pending-tokens') {
                setItem.mockImplementation(write);
                switchToWalletB();
            }
            return write(key, value);
        });

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual(
            []
        );
        expect(alert).not.toHaveBeenCalled();
    });

    it("does not show wallet A's claim summary in wallet B when the switch comes during the balance sync", async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        // B is selected during the balance sync that follows the final
        // write of A's pending queue
        const setItem = jest.mocked(Storage.setItem);
        const write = setItem.getMockImplementation()!;
        setItem.mockImplementation(async (key: string, value: any) => {
            if (key === 'walletA-cashu-offline-pending-tokens') {
                setItem.mockImplementation(write);
                mockCdk.onGetBalances = switchToWalletB;
            }
            return write(key, value);
        });

        mockCdk.answerFirstClaim!();
        await sweeps.mock.results[0].value;

        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual(
            []
        );
        expect(alert).not.toHaveBeenCalled();
    });

    it("keeps wallet B's sweep the only one running after wallet A's stopped sweep ends", async () => {
        mockCdk.holdTokens = ['token-for-wallet-B'];
        // A's stopped sweep holds at its final write of A's queue, after
        // its claim has returned. B's initializeCDK waits only for the claim
        const setItem = jest.mocked(Storage.setItem);
        const write = setItem.getMockImplementation()!;
        let finishWriteA: () => void = () => {};
        const writeAHeld = new Promise<void>((resolve) => {
            finishWriteA = resolve;
        });
        setItem.mockImplementation(async (key: string, value: any) => {
            if (key === 'walletA-cashu-offline-pending-tokens') {
                setItem.mockImplementation(write);
                await writeAHeld;
            }
            return write(key, value);
        });
        switchToWalletB();
        const openB = store.initializeWallets();
        await new Promise(setImmediate);
        mockCdk.answerFirstClaim!();
        await openB;
        await new Promise(setImmediate);
        expect(mockCdk.heldClaims['token-for-wallet-B']).toBeDefined();

        // A's stopped sweep ends while B's sweep waits on its claim
        finishWriteA();
        await sweeps.mock.results[0].value;

        // Another trigger, such as a reconnect, must not start a second
        // sweep that submits B's token again
        await store.sweepOfflinePendingTokens();
        mockCdk.heldClaims['token-for-wallet-B']();
        await sweeps.mock.results[1].value;

        expect(mockCdk.databases[SEED_B].received).toEqual([
            'token-for-wallet-B'
        ]);
    });
});

describe('CashuStore offline-token sweep across a wallet switch during addMint', () => {
    const MINT_C = 'https://mint-c.example';

    beforeEach(async () => {
        // A's sweep waits in addMint() instead of the claim
        await startOnWalletA(['token-from-mint-C'], MINT_C);
        expect(mockCdk.answerAddMint).toBeDefined();
        // Claims are answered at once in these tests
        mockCdk.answerFirstClaim = () => {};
    });

    it("does not claim wallet A's token into wallet B's CDK database", async () => {
        switchToWalletB();
        await store.initializeWallets();
        await sweeps.mock.results[1].value;
        expect(mockCdk.openMnemonic).toBe(SEED_B);

        mockCdk.answerAddMint!();
        await sweeps.mock.results[0].value;

        expect(mockCdk.databases[SEED_B].received).toEqual([
            'token-for-wallet-B'
        ]);
        expect(mockCdk.databases[SEED_A].received).toEqual([]);
        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual([
            'token-from-mint-C'
        ]);
    });

    it("does not count wallet A's addMint as added for wallet B", async () => {
        switchToWalletB();
        await store.initializeWallets();
        await sweeps.mock.results[1].value;

        mockCdk.answerAddMint!();
        await sweeps.mock.results[0].value;

        await store.receiveTokenCDK('token-from-mint-C-for-B', {
            mintUrl: MINT_C
        });
        expect(mockCdk.databases[SEED_B].mints).toContain(MINT_C);
    });

    it("does not mark wallet B's mint unreachable when wallet A's addMint fails", async () => {
        // Wallet B has added the mint wallet A's sweep is adding
        mockKeychain['walletB-cashu-mintUrls'] = JSON.stringify([
            'https://mint-b.example',
            MINT_C
        ]);
        switchToWalletB();
        await store.initializeWallets();
        await sweeps.mock.results[1].value;
        expect(store.cashuWallets[MINT_C].errorConnecting).toBe(false);

        mockCdk.failAddMint!(
            new Error('WalletSqliteDatabase object has already been destroyed')
        );
        await sweeps.mock.results[0].value;

        expect(store.cashuWallets[MINT_C].errorConnecting).toBe(false);
    });
});

describe('CashuStore offline-token sweep across a wallet switch with a second mint', () => {
    const MINT_C = 'https://mint-c.example';

    beforeEach(async () => {
        // A's second token comes from a mint A has not added
        await startOnWalletA(
            ['token-1-for-wallet-A', 'token-from-mint-C'],
            undefined,
            { 'token-from-mint-C': MINT_C }
        );
        expect(mockCdk.answerFirstClaim).toBeDefined();
    });

    it("does not add wallet A's next mint to wallet B's CDK database", async () => {
        switchToWalletB();
        // B's initializeCDK waits for A's first claim before it opens B's
        // database. A's sweep then goes on to the next mint
        const openB = store.initializeWallets();
        await new Promise(setImmediate);
        mockCdk.answerFirstClaim!();
        await openB;
        await sweeps.mock.results[1].value;
        expect(mockCdk.openMnemonic).toBe(SEED_B);
        await sweeps.mock.results[0].value;

        expect(mockCdk.databases[SEED_B].mints).toEqual([
            'https://mint-b.example'
        ]);
        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual([
            'token-from-mint-C'
        ]);
    });
});

describe('CashuStore offline-token sweep started during a wallet switch', () => {
    beforeEach(async () => {
        // Wallet A opens offline, so its sweep waits for a reconnect
        connectivityStore.isOffline = true;
        await startOnWalletA(['token-1-for-wallet-A', 'token-2-for-wallet-A']);
        connectivityStore.isOffline = false;
        // Claims are answered at once in these tests
        mockCdk.answerFirstClaim = () => {};
    });

    it("leaves both wallets' stored queues alone", async () => {
        // SettingsStore has loaded wallet B's node, and the reconnect
        // timer fires before Wallet.fetchDataCore() resets the store
        settingsStore.lndDir = 'walletB';
        await store.sweepOfflinePendingTokens();

        expect(storedTokens('walletB-cashu-offline-pending-tokens')).toEqual([
            'token-for-wallet-B'
        ]);
        // A's tokens wait for A's next sweep
        expect(storedTokens('walletA-cashu-offline-pending-tokens')).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);
        expect(mockCdk.databases[SEED_A].received).toEqual([]);
    });
});

// Wallet.fetchDataCore() also resets the store when the selected wallet
// connects again, and initializeWallets() then loads the stored queue, which
// still holds the token whose claim is at the mint (#5579). Its
// initializeCDK waits, at most 30 s, for that claim before it opens the
// wallet again, so the new sweep starts once the claim has ended or that
// wait has run out
describe('CashuStore offline-token sweep across a reconnect of the same wallet', () => {
    const PENDING = 'walletA-cashu-offline-pending-tokens';
    const SPENT = 'walletA-cashu-offline-spent-tokens';
    const encoded = (tokens: CashuToken[]) =>
        tokens.map((token) => token.encodedToken);

    // Ends when the reconnect has started its sweep
    const reconnectWalletA = () => {
        store.reset();
        return store.initializeWallets();
    };

    beforeEach(async () => {
        await startOnWalletA(['token-1-for-wallet-A', 'token-2-for-wallet-A']);
        expect(mockCdk.answerFirstClaim).toBeDefined();
    });

    it('submits each token once', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        const reconnected = reconnectWalletA();
        await new Promise(setImmediate);
        // The reconnect waits for the claim the first sweep has at the mint
        expect(sweeps).toHaveBeenCalledTimes(1);
        expect(mockCdk.submitted).toEqual(['token-1-for-wallet-A']);

        mockCdk.answerFirstClaim!();
        await reconnected;
        await sweeps.mock.results[0].value;
        await sweeps.mock.results[1].value;

        expect(sweeps).toHaveBeenCalledTimes(2);
        expect(mockCdk.submitted).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);
        expect(mockCdk.databases[SEED_A].received).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);
        expect(store.offlinePendingTokens).toEqual([]);
        expect(store.offlinePendingBalance).toBe(0);
        expect(store.offlineSpentTokens).toEqual([]);
        expect(store.showOfflineSpentAlert).toBe(false);
        expect(storedTokens(PENDING)).toEqual([]);
        expect(storedTokens(SPENT)).toEqual([]);
        // The summary counts the one token the second sweep claimed
        expect(alert).toHaveBeenCalledTimes(1);
        expect(alert.mock.calls[0][1]).toBe(
            '1 cashu.offlinePending.claimedMessage'
        );
        expect((store as any).isSweeping).toBe(false);
        expect((store as any).offlineSweeps.size).toBe(0);
    });

    it('shows a token the sender spent once, from the list the first sweep stored', async () => {
        mockCdk.spentTokens = ['token-1-for-wallet-A'];
        mockCdk.holdTokens = ['token-2-for-wallet-A'];
        const reconnected = reconnectWalletA();
        await new Promise(setImmediate);
        // the reconnect loaded the queue before the first sweep filed it
        expect(encoded(store.offlinePendingTokens)).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);
        expect(store.offlinePendingBalance).toBe(200);

        mockCdk.answerFirstClaim!();
        await reconnected;
        await sweeps.mock.results[0].value;
        await new Promise(setImmediate);
        // The second sweep is claiming what the first one left
        expect(mockCdk.heldClaims['token-2-for-wallet-A']).toBeDefined();
        expect(encoded(store.offlinePendingTokens)).toEqual([
            'token-2-for-wallet-A'
        ]);
        expect(store.offlinePendingBalance).toBe(100);
        mockCdk.heldClaims['token-2-for-wallet-A']();
        await sweeps.mock.results[1].value;

        expect(mockCdk.submitted).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);
        expect(encoded(store.offlineSpentTokens)).toEqual([
            'token-1-for-wallet-A'
        ]);
        expect(storedTokens(SPENT)).toEqual(['token-1-for-wallet-A']);
        expect(store.offlinePendingTokens).toEqual([]);
        expect(store.offlinePendingBalance).toBe(0);
    });

    it('leaves the queue alone when another wallet is selected while it reads the stored queue', async () => {
        const reconnected = reconnectWalletA();
        await new Promise(setImmediate);
        const getItem = Storage.getItem as jest.Mock;
        const read = getItem.getMockImplementation()!;
        getItem.mockImplementation(async (key: string) => {
            const value = await read(key);
            if (key === SPENT) {
                getItem.mockImplementation(read);
                switchToWalletB();
            }
            return value;
        });

        mockCdk.answerFirstClaim!();
        await reconnected;
        await sweeps.mock.results[0].value;
        await sweeps.mock.results[1].value;

        expect(mockCdk.submitted).toEqual(['token-1-for-wallet-A']);
        expect(storedTokens(PENDING)).toEqual(['token-2-for-wallet-A']);
        expect(store.offlinePendingTokens).toEqual([]);
        expect(store.offlineSpentTokens).toEqual([]);
    });

    it('waits for the second sweep after the first one has ended', async () => {
        mockCdk.holdTokens = ['token-2-for-wallet-A'];
        const reconnected = reconnectWalletA();
        await new Promise(setImmediate);
        mockCdk.answerFirstClaim!();
        await reconnected;
        await sweeps.mock.results[0].value;
        await new Promise(setImmediate);
        expect(mockCdk.heldClaims['token-2-for-wallet-A']).toBeDefined();

        // The wallet reconnects again during the second sweep's claim
        const reconnectedAgain = reconnectWalletA();
        await new Promise(setImmediate);
        expect(mockCdk.submitted).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);

        mockCdk.heldClaims['token-2-for-wallet-A']();
        await reconnectedAgain;
        expect(sweeps).toHaveBeenCalledTimes(3);
        await Promise.all(sweeps.mock.results.map((result) => result.value));

        expect(mockCdk.submitted).toEqual([
            'token-1-for-wallet-A',
            'token-2-for-wallet-A'
        ]);
        expect(store.offlineSpentTokens).toEqual([]);
        expect(storedTokens(PENDING)).toEqual([]);
        expect((store as any).offlineSweeps.size).toBe(0);
    });

    // Past the reconnect's 30 s wait for the stopped claim, the new sweep
    // starts while that claim is still at the mint
    describe('when the mint does not answer the stopped claim', () => {
        const reconnectPastClaimWait = async () => {
            const reconnected = reconnectWalletA();
            await jest.advanceTimersByTimeAsync(30000);
            await reconnected;
        };

        beforeEach(() => {
            jest.useFakeTimers({
                doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask']
            });
            jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        });
        afterEach(() => jest.useRealTimers());

        it('claims the stored queue after 30 s', async () => {
            await reconnectPastClaimWait();
            expect(sweeps).toHaveBeenCalledTimes(2);
            await jest.advanceTimersByTimeAsync(29999);
            expect(mockCdk.submitted).toEqual(['token-1-for-wallet-A']);
            expect((store as any).isSweeping).toBe(true);
            // A third trigger, such as a network reconnect, starts nothing
            await store.sweepOfflinePendingTokens();
            expect(mockCdk.submitted).toEqual(['token-1-for-wallet-A']);

            // The first claim is still at the mint, so its token is sent
            // again, as before #5579
            await jest.advanceTimersByTimeAsync(1);
            await sweeps.mock.results[1].value;

            expect(mockCdk.submitted).toEqual([
                'token-1-for-wallet-A',
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);
            expect(storedTokens(PENDING)).toEqual([]);
            expect(store.offlinePendingTokens).toEqual([]);
            expect((store as any).isSweeping).toBe(false);
        });

        it('leaves the queue alone when another wallet is selected while it waits', async () => {
            await reconnectPastClaimWait();
            switchToWalletB();

            mockCdk.answerFirstClaim!();
            await sweeps.mock.results[0].value;
            await sweeps.mock.results[1].value;

            expect(mockCdk.submitted).toEqual(['token-1-for-wallet-A']);
            expect(storedTokens(PENDING)).toEqual(['token-2-for-wallet-A']);
            // wallet B's lists, which its own connect has not loaded yet
            expect(store.offlinePendingTokens).toEqual([]);
            expect((store as any).isSweeping).toBe(false);
        });

        it('claims the rest of the queue after a second reconnect', async () => {
            await reconnectPastClaimWait();
            await reconnectWalletA();
            expect(sweeps).toHaveBeenCalledTimes(3);

            mockCdk.answerFirstClaim!();
            await Promise.all(
                sweeps.mock.results.map((result) => result.value)
            );

            expect(mockCdk.submitted).toEqual([
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);
            expect(storedTokens(PENDING)).toEqual([]);
            expect(store.offlinePendingTokens).toEqual([]);
            expect((store as any).isSweeping).toBe(false);
            expect((store as any).offlineSweeps.size).toBe(0);
        });

        it('does not file the token as spent when the stopped claim ends after the new sweep claimed it', async () => {
            await reconnectPastClaimWait();
            await jest.advanceTimersByTimeAsync(30000);
            await sweeps.mock.results[1].value;
            expect(mockCdk.databases[SEED_A].received).toEqual([
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);

            // The mint answers the stopped claim: the second sweep has
            // redeemed its token, so it fails as already spent
            mockCdk.answerFirstClaim!();
            await sweeps.mock.results[0].value;

            expect(storedTokens(SPENT)).toEqual([]);
            expect(storedTokens(PENDING)).toEqual([]);
            expect(store.offlineSpentTokens).toEqual([]);
            expect(store.showOfflineSpentAlert).toBe(false);
            expect((store as any).takenOverSweeps.size).toBe(0);
        });

        it('files a token the sender spent once, from the new sweep, after the cap', async () => {
            mockCdk.spentTokens = ['token-1-for-wallet-A'];
            await reconnectPastClaimWait();
            await jest.advanceTimersByTimeAsync(30000);
            await sweeps.mock.results[1].value;
            mockCdk.answerFirstClaim!();
            await sweeps.mock.results[0].value;

            expect(encoded(store.offlineSpentTokens)).toEqual([
                'token-1-for-wallet-A'
            ]);
            expect(store.showOfflineSpentAlert).toBe(true);
            expect(storedTokens(SPENT)).toEqual(['token-1-for-wallet-A']);
            expect(storedTokens(PENDING)).toEqual([]);
        });

        it('keeps a spent token queued when another wallet is selected while the new sweep waits', async () => {
            mockCdk.spentTokens = ['token-1-for-wallet-A'];
            await reconnectPastClaimWait();
            switchToWalletB();
            await jest.advanceTimersByTimeAsync(30000);
            await sweeps.mock.results[1].value;
            mockCdk.answerFirstClaim!();
            await sweeps.mock.results[0].value;

            // The new sweep claimed nothing, so the token stays queued
            expect(mockCdk.submitted).toEqual(['token-1-for-wallet-A']);
            expect(storedTokens(PENDING)).toEqual([
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);
            expect(storedTokens(SPENT)).toEqual([]);

            // Wallet A's next sweep files it
            settingsStore.lndDir = 'walletA';
            await reconnectWalletA();
            await sweeps.mock.results[2].value;
            expect(encoded(store.offlineSpentTokens)).toEqual([
                'token-1-for-wallet-A'
            ]);
            expect(store.showOfflineSpentAlert).toBe(true);
            expect(storedTokens(SPENT)).toEqual(['token-1-for-wallet-A']);
            expect(storedTokens(PENDING)).toEqual([]);
        });

        it('files a spent token the stopped claim answers just before the new sweep reads the queue', async () => {
            mockCdk.spentTokens = ['token-1-for-wallet-A'];
            await reconnectPastClaimWait();
            const getItem = Storage.getItem as jest.Mock;
            const read = getItem.getMockImplementation()!;
            getItem.mockImplementation(async (key: string) => {
                if (key === PENDING) {
                    // The new sweep's reload, right after the cap: the
                    // stopped claim ends first
                    getItem.mockImplementation(read);
                    mockCdk.answerFirstClaim!();
                    await sweeps.mock.results[0].value;
                }
                return read(key);
            });
            await jest.advanceTimersByTimeAsync(30000);
            await sweeps.mock.results[1].value;

            expect(encoded(store.offlineSpentTokens)).toEqual([
                'token-1-for-wallet-A'
            ]);
            expect(store.showOfflineSpentAlert).toBe(true);
            expect(storedTokens(SPENT)).toEqual(['token-1-for-wallet-A']);
            expect(storedTokens(PENDING)).toEqual([]);
        });

        it('files a spent token once when the stopped sweep also claimed a token', async () => {
            mockCdk.holdTokens = ['token-2-for-wallet-A'];
            mockCdk.spentTokens = ['token-2-for-wallet-A'];
            mockCdk.answerFirstClaim!();
            await new Promise(setImmediate);
            expect(mockCdk.heldClaims['token-2-for-wallet-A']).toBeDefined();

            await reconnectPastClaimWait();
            await jest.advanceTimersByTimeAsync(30000);
            await sweeps.mock.results[1].value;
            mockCdk.heldClaims['token-2-for-wallet-A']();
            await sweeps.mock.results[0].value;

            // token-1 was claimed by the stopped sweep and is sent again
            // past the cap, as before #5579; token-2 is filed by the new
            // sweep only
            expect(
                storedTokens(SPENT).filter(
                    (token: string) => token === 'token-2-for-wallet-A'
                )
            ).toHaveLength(1);
            expect(storedTokens(PENDING)).toEqual([]);
        });

        it('clears its timer when the claim is answered in time', async () => {
            const setTimer = jest.spyOn(global, 'setTimeout');
            const clearTimer = jest.spyOn(global, 'clearTimeout');
            await reconnectPastClaimWait();
            // The reconnect's wait for the claim, then the sweep's
            const waits = setTimer.mock.calls
                .map((call, i) => ({ call, i }))
                .filter(({ call }) => call[1] === 30000);
            expect(waits).toHaveLength(2);
            const waitTimer = setTimer.mock.results[waits[1].i].value;

            mockCdk.answerFirstClaim!();
            await sweeps.mock.results[0].value;
            await sweeps.mock.results[1].value;

            expect(mockCdk.submitted).toEqual([
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);
            expect(clearTimer).toHaveBeenCalledWith(waitTimer);
        });
    });

    it('clears isSweeping when reading the stored queue fails', async () => {
        const reconnected = reconnectWalletA();
        await new Promise(setImmediate);
        const getItem = Storage.getItem as jest.Mock;
        const read = getItem.getMockImplementation()!;
        let pendingReads = 0;
        getItem.mockImplementation(async (key: string) => {
            // The first read is the stopped sweep recording its claim, the
            // second the new sweep reloading the queue
            if (key === PENDING && ++pendingReads === 2) {
                throw new Error('keychain read failed');
            }
            return read(key);
        });

        mockCdk.answerFirstClaim!();
        await reconnected;
        await sweeps.mock.results[0].value;
        await expect(sweeps.mock.results[1].value).rejects.toThrow(
            'keychain read failed'
        );

        expect(mockCdk.submitted).toEqual(['token-1-for-wallet-A']);
        expect((store as any).isSweeping).toBe(false);
        expect((store as any).offlineSweeps.size).toBe(0);
    });

    describe('restore of a cut-off claim across a wallet switch', () => {
        const PENDING_A = 'walletA-cashu-offline-pending-tokens';
        const SPENT_A = 'walletA-cashu-offline-spent-tokens';

        const flagTokenAAsInterrupted = () => {
            const tokens = JSON.parse(mockKeychain[PENDING_A]);
            tokens[0].claimInterrupted = true;
            mockKeychain[PENDING_A] = JSON.stringify(tokens);
            store.offlinePendingTokens[0].claimInterrupted = true;
        };

        const flush = async () => {
            for (let i = 0; i < 10; i++) await Promise.resolve();
        };

        afterEach(() => jest.useRealTimers());

        it('does not start restore after a switch during the spent claim', async () => {
            mockCdk.spentTokens = ['token-1-for-wallet-A'];
            flagTokenAAsInterrupted();

            switchToWalletB();
            const openB = store.initializeWallets();
            await new Promise(setImmediate);
            expect(mockCdk.openMnemonic).toBe(SEED_A);

            // Receive rejects as spent; switch already happened so restore
            // must not run against wallet B
            mockCdk.answerFirstClaim!();
            await openB;
            await sweeps.mock.results[1].value;
            await sweeps.mock.results[0].value;

            expect(mockCdk.restoreCalls).toEqual([]);
            expect(storedTokens(PENDING_A)).toEqual([
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);
            expect(storedTokens(SPENT_A)).toEqual([]);
        });

        it('waits for an in-flight restore and settles a claimed token in wallet A', async () => {
            mockCdk.spentTokens = ['token-1-for-wallet-A'];
            flagTokenAAsInterrupted();

            // Let receive reject as spent and enter restoreCutOffClaim
            mockCdk.answerFirstClaim!();
            await flush();
            expect(mockCdk.restoreCalls).toEqual(['https://mint-a.example']);
            expect(mockCdk.answerRestore).toBeDefined();

            // Switch to wallet B while restore is running: initializeCDK
            // must keep wallet A open until restore settles
            switchToWalletB();
            const openB = store.initializeWallets();
            await new Promise(setImmediate);
            expect(mockCdk.openMnemonic).toBe(SEED_A);

            // Restore succeeds on wallet A's still-open DB
            mockCdk.answerRestore!(100);
            await openB;
            await sweeps.mock.results[1].value;
            await sweeps.mock.results[0].value;

            expect(mockCdk.openMnemonic).toBe(SEED_B);
            expect(storedTokens(PENDING_A)).toEqual(['token-2-for-wallet-A']);
            expect(storedTokens(SPENT_A)).toEqual([]);
        });

        it('waits for an in-flight restore and files a genuinely spent token in wallet A', async () => {
            mockCdk.spentTokens = ['token-1-for-wallet-A'];
            flagTokenAAsInterrupted();

            mockCdk.answerFirstClaim!();
            await flush();
            expect(mockCdk.answerRestore).toBeDefined();

            switchToWalletB();
            const openB = store.initializeWallets();
            await new Promise(setImmediate);
            expect(mockCdk.openMnemonic).toBe(SEED_A);

            // Restore added nothing on wallet A's untouched DB
            mockCdk.answerRestore!(0);
            await openB;
            await sweeps.mock.results[1].value;
            await sweeps.mock.results[0].value;

            expect(storedTokens(PENDING_A)).toEqual(['token-2-for-wallet-A']);
            expect(storedTokens(SPENT_A)).toEqual(['token-1-for-wallet-A']);
        });

        it('persists claimInterrupted when the wallet switches during a cut-off claim', async () => {
            mockCdk.networkErrorTokens = ['token-1-for-wallet-A'];

            switchToWalletB();
            const openB = store.initializeWallets();
            await new Promise(setImmediate);
            expect(mockCdk.openMnemonic).toBe(SEED_A);

            mockCdk.answerFirstClaim!();
            await openB;
            await sweeps.mock.results[1].value;
            await sweeps.mock.results[0].value;

            const stored = JSON.parse(mockKeychain[PENDING_A]);
            expect(stored.map((t: any) => t.encodedToken)).toEqual([
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);
            expect(stored[0].claimInterrupted).toBe(true);
            expect(stored[1].claimInterrupted).toBeUndefined();
        });

        it('persists claimInterrupted alongside a settled token when the wallet switches mid-sweep', async () => {
            await startOnWalletA(
                ['token-1-for-wallet-A', 'token-2-for-wallet-A'],
                undefined,
                {
                    'token-1-for-wallet-A': 'https://mint-a.example',
                    'token-2-for-wallet-A': 'https://mint-a2.example'
                }
            );
            mockCdk.networkErrorTokens = ['token-1-for-wallet-A'];
            mockCdk.holdTokens = ['token-2-for-wallet-A'];

            // token-1 fails with Network (sets claimInterrupted), then
            // token-2 starts on another mint and hangs while we switch
            mockCdk.answerFirstClaim!();
            await new Promise(setImmediate);
            expect(mockCdk.heldClaims['token-2-for-wallet-A']).toBeDefined();

            switchToWalletB();
            const openB = store.initializeWallets();
            await new Promise(setImmediate);
            expect(mockCdk.openMnemonic).toBe(SEED_A);

            mockCdk.heldClaims['token-2-for-wallet-A']();
            await openB;
            await sweeps.mock.results[1].value;
            await sweeps.mock.results[0].value;

            const stored = JSON.parse(mockKeychain[PENDING_A]);
            expect(stored.map((t: any) => t.encodedToken)).toEqual([
                'token-1-for-wallet-A'
            ]);
            expect(stored[0].claimInterrupted).toBe(true);
        });

        it('persists restorePending when the wallet switches during an unsettled restore', async () => {
            mockCdk.spentTokens = ['token-1-for-wallet-A'];
            flagTokenAAsInterrupted();

            mockCdk.answerFirstClaim!();
            await flush();
            expect(mockCdk.answerRestore).toBeDefined();

            switchToWalletB();
            const openB = store.initializeWallets();
            await new Promise(setImmediate);
            expect(mockCdk.openMnemonic).toBe(SEED_A);

            // Gate busy -> token-1 becomes restorePending while switched away
            mockCdk.answerRestore!(null);
            await openB;
            await sweeps.mock.results[1].value;
            await sweeps.mock.results[0].value;

            const stored = JSON.parse(mockKeychain[PENDING_A]);
            expect(stored.map((t: any) => t.encodedToken)).toEqual([
                'token-1-for-wallet-A',
                'token-2-for-wallet-A'
            ]);
            expect(stored[0].claimInterrupted).toBe(true);
            expect(stored[0].restorePending).toBe(true);
            expect(stored[1].claimInterrupted).toBeUndefined();
            expect(stored[1].restorePending).toBeUndefined();
        });

        it('does not clear an existing restorePending flag when saving a late stopped sweep', async () => {
            mockCdk.networkErrorTokens = ['token-1-for-wallet-A'];

            switchToWalletB();
            const openB = store.initializeWallets();
            await new Promise(setImmediate);

            // Simulate a newer sweep having already marked token-1 restorePending
            const existing = JSON.parse(mockKeychain[PENDING_A]);
            existing[0].claimInterrupted = true;
            existing[0].restorePending = true;
            mockKeychain[PENDING_A] = JSON.stringify(existing);

            mockCdk.answerFirstClaim!();
            await openB;
            await sweeps.mock.results[1].value;
            await sweeps.mock.results[0].value;

            const stored = JSON.parse(mockKeychain[PENDING_A]);
            expect(stored[0].claimInterrupted).toBe(true);
            expect(stored[0].restorePending).toBe(true);
        });

        it.each([
            ['0 or less from the next wallet', 0],
            ['positive from the next wallet', 500]
        ])(
            'keeps the token queued if the drain wait times out and restore returns %s',
            async (_label, lateResult) => {
                jest.useFakeTimers();
                mockCdk.spentTokens = ['token-1-for-wallet-A'];
                flagTokenAAsInterrupted();

                mockCdk.answerFirstClaim!();
                await flush();
                expect(mockCdk.answerRestore).toBeDefined();

                switchToWalletB();
                const openB = store.initializeWallets();
                await flush();
                expect(mockCdk.openMnemonic).toBe(SEED_A);

                // Drain timeout expires; initializeCDK opens wallet B
                await jest.advanceTimersByTimeAsync(30000);
                await openB;
                await sweeps.mock.results[1].value;
                expect(mockCdk.openMnemonic).toBe(SEED_B);

                // Late restore completes after native CDK already switched
                mockCdk.answerRestore!(lateResult);
                await sweeps.mock.results[0].value;

                expect(storedTokens(PENDING_A)).toEqual([
                    'token-1-for-wallet-A',
                    'token-2-for-wallet-A'
                ]);
                expect(storedTokens(SPENT_A)).toEqual([]);
            }
        );
    });
});
