// In-memory backing for the Storage mock plus a shared call-order log so
// tests can assert persist-before-destroy ordering between Storage writes
// and CashuDevKit.removeProofs.
const mockCallLog: string[] = [];
const mockBacking: Record<string, string> = {};
// mockProofPool is the database native currently has open. Other wallets'
// databases sit in mockWalletPools keyed by node dir, and
// initializeWallet('mnemonic-<nodeDir>') swaps them like the native module.
const mockProofPool: { current: any[] } = { current: [] };
const mockOpenWallet: { current: string } = { current: '' };
const mockWalletPools: Record<string, any[]> = {};

jest.mock('./Stores', () => ({
    activityStore: { getSortedActivity: jest.fn() },
    connectivityStore: {
        isOffline: true,
        onReconnect: jest.fn(),
        start: jest.fn(),
        stop: jest.fn()
    },
    contactStore: {}
}));

jest.mock('./SettingsStore', () => ({
    __esModule: true,
    default: class SettingsStore {},
    DEFAULT_NOSTR_RELAYS: []
}));

jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(async (key: string) =>
            key in mockBacking ? mockBacking[key] : false
        ),
        setItem: jest.fn(async (key: string, value: any) => {
            mockBacking[key] =
                typeof value === 'string' ? value : JSON.stringify(value);
            mockCallLog.push(`setItem:${key}`);
            return true;
        }),
        removeItem: jest.fn(async (key: string) => {
            delete mockBacking[key];
        })
    }
}));

jest.mock('../cashu-cdk', () => ({
    __esModule: true,
    default: {
        isAvailable: jest.fn(() => true),
        initializeWallet: jest.fn(async (mnemonic: string) => {
            mockCallLog.push(`initializeWallet:${mnemonic}`);
            mockWalletPools[mockOpenWallet.current] = mockProofPool.current;
            mockOpenWallet.current = mnemonic.replace('mnemonic-', '');
            mockProofPool.current =
                mockWalletPools[mockOpenWallet.current] || [];
        }),
        deleteWalletDatabase: jest.fn(async () => true),
        getUnspentProofs: jest.fn(async () => [...mockProofPool.current]),
        removeProofs: jest.fn(async (ys: string[]) => {
            mockCallLog.push(`removeProofs:${ys.join(',')}`);
            mockProofPool.current = mockProofPool.current.filter(
                (p) => !ys.includes(p.y)
            );
        }),
        getMintBalance: jest.fn(async () =>
            mockProofPool.current.reduce((sum, p) => sum + p.amount, 0)
        ),
        getBalances: jest.fn(async () => ({})),
        getTotalBalance: jest.fn(async () =>
            mockProofPool.current.reduce((sum, p) => sum + p.amount, 0)
        ),
        send: jest.fn()
    }
}));

jest.mock('@nostr-dev-kit/ndk', () => ({
    __esModule: true,
    default: class NDK {},
    NDKEvent: class NDKEvent {},
    NDKKind: {}
}));

jest.mock('react-native-blob-util', () => ({
    __esModule: true,
    default: { fs: { dirs: {} } }
}));

jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));

jest.mock('../utils/MigrationUtils', () => ({
    __esModule: true,
    default: {}
}));

jest.mock('../utils/NostrMintBackup', () => ({
    deriveMintBackupKeypair: jest.fn(),
    backupMintsToNostr: jest.fn(),
    restoreMintsFromNostr: jest.fn()
}));

jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000',
    getUpgradeBackgroundColor: () => '#000'
}));

jest.mock('../NavigationService', () => ({}));

import CashuDevKit from '../cashu-cdk';
import Storage from '../storage';
import CashuStore from './CashuStore';

const mockGetUnspentProofs = CashuDevKit.getUnspentProofs as jest.Mock;
const mockRemoveProofs = CashuDevKit.removeProofs as jest.Mock;
const mockGetMintBalance = CashuDevKit.getMintBalance as jest.Mock;
const mockInitializeWallet = CashuDevKit.initializeWallet as jest.Mock;
const mockGetItem = Storage.getItem as jest.Mock;
const mockSetItem = Storage.setItem as jest.Mock;
const defaultGetItem = mockGetItem.getMockImplementation()!;
const defaultSetItem = mockSetItem.getMockImplementation()!;
const defaultGetUnspentProofs = mockGetUnspentProofs.getMockImplementation()!;
const defaultRemoveProofs = mockRemoveProofs.getMockImplementation()!;

// Keychain reads of `key` reject, as on a transient keychain error.
const failReadsOf = (key: string) =>
    mockGetItem.mockImplementation(async (k: string) => {
        if (k === key) throw new Error('keychain unavailable');
        return defaultGetItem(k);
    });

const NODE_DIR = 'testnode';
const OTHER_DIR = 'othernode';
const MINT_URL = 'https://mint.example.com';
const PENDING_KEY = `${NODE_DIR}-cashu-pending-offline-sends`;
const SENT_KEY = `${NODE_DIR}-cashu-sent-tokens`;

const proof = (amount: number, tag: string) => ({
    amount,
    secret: `secret-${tag}`,
    c: `c-${tag}`,
    keyset_id: 'keyset-1',
    y: `y-${tag}`
});

function buildStore() {
    const settingsStore: any = {
        lndDir: NODE_DIR,
        implementation: 'embedded-lnd'
    };
    const store = new CashuStore(
        settingsStore,
        {} as any,
        {} as any,
        {} as any
    );
    store.cdkInitialized = true;
    (store as any).cdkNodeDir = NODE_DIR;
    // Mnemonics name their wallet so the CDK mock can swap databases.
    (store as any).getCDKMnemonic = () => `mnemonic-${store.getNodeDir()}`;
    store.selectedMintUrl = MINT_URL;
    store.sentTokens = [];
    return store;
}

const flushMicrotasks = async () => {
    for (let i = 0; i < 20; i++) await Promise.resolve();
};

const getPendingRecords = () =>
    PENDING_KEY in mockBacking ? JSON.parse(mockBacking[PENDING_KEY]) : [];
const getSentTokens = () =>
    SENT_KEY in mockBacking ? JSON.parse(mockBacking[SENT_KEY]) : [];

describe('CashuStore offline send safety', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        // mockReset also drops queued *Once implementations a test left
        // unconsumed, so they can't leak into the next test.
        mockGetItem.mockReset().mockImplementation(defaultGetItem);
        mockSetItem.mockReset().mockImplementation(defaultSetItem);
        mockGetUnspentProofs
            .mockReset()
            .mockImplementation(defaultGetUnspentProofs);
        mockRemoveProofs.mockReset().mockImplementation(defaultRemoveProofs);
        mockCallLog.length = 0;
        for (const key of Object.keys(mockBacking)) delete mockBacking[key];
        mockProofPool.current = [];
        mockOpenWallet.current = NODE_DIR;
        for (const key of Object.keys(mockWalletPools)) {
            delete mockWalletPools[key];
        }
        jest.spyOn(console, 'log').mockImplementation(() => undefined);
        jest.spyOn(console, 'warn').mockImplementation(() => undefined);
        jest.spyOn(console, 'error').mockImplementation(() => undefined);
    });

    describe('sendTokenCDK offline path', () => {
        it('persists the pending record before deleting proofs', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();

            const token = await store.sendTokenCDK(MINT_URL, 16);

            const pendingWrite = mockCallLog.indexOf(`setItem:${PENDING_KEY}`);
            const proofRemoval = mockCallLog.findIndex((entry) =>
                entry.startsWith('removeProofs:')
            );
            expect(pendingWrite).toBeGreaterThanOrEqual(0);
            expect(proofRemoval).toBeGreaterThanOrEqual(0);
            expect(pendingWrite).toBeLessThan(proofRemoval);

            // The record written before removal carries everything needed
            // for recovery: the encoded token and the proofs with y values.
            expect(token.encoded.startsWith('cashuA')).toBe(true);
            const [record] = getPendingRecords();
            expect(record.encodedToken).toBe(token.encoded);
            expect(record.mintUrl).toBe(MINT_URL);
            expect(record.value).toBe(16);
            expect(record.proofs.map((p: any) => p.y)).toEqual(['y-a']);
        });

        it('greedily selects largest proofs first and reports overpay total', async () => {
            mockProofPool.current = [proof(4, 'a'), proof(16, 'b')];
            const store = buildStore();

            const token = await store.sendTokenCDK(MINT_URL, 8);

            expect(token.value).toBe(16);
            expect(mockRemoveProofs).toHaveBeenCalledWith(['y-b']);
        });

        it('throws on insufficient proofs without touching storage or proofs', async () => {
            mockProofPool.current = [proof(4, 'a')];
            const store = buildStore();

            await expect(store.sendTokenCDK(MINT_URL, 8)).rejects.toThrow(
                'Insufficient proofs'
            );
            expect(getPendingRecords()).toEqual([]);
            expect(mockRemoveProofs).not.toHaveBeenCalled();
        });

        it('serializes concurrent offline sends so proofs are never double-selected', async () => {
            mockProofPool.current = [proof(16, 'a'), proof(16, 'b')];
            const store = buildStore();

            const [tokenA, tokenB] = await Promise.all([
                store.sendTokenCDK(MINT_URL, 16),
                store.sendTokenCDK(MINT_URL, 16)
            ]);

            const removals = mockRemoveProofs.mock.calls.map(
                (call) => call[0] as string[]
            );
            expect(removals).toHaveLength(2);
            expect(new Set(removals.flat()).size).toBe(2);
            expect(tokenA.encoded).not.toBe(tokenB.encoded);
        });

        it('aborts a queued send when the active wallet changed before proof selection', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            // Simulate a wallet switch between the pin (mintToken entry)
            // and the queued critical section running.
            (store as any).settingsStore.lndDir = OTHER_DIR;

            await expect(
                store.sendTokenCDK(
                    MINT_URL,
                    16,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    undefined,
                    NODE_DIR
                )
            ).rejects.toThrow('Active wallet changed');

            expect(mockRemoveProofs).not.toHaveBeenCalled();
            expect(getPendingRecords()).toEqual([]);
            expect(
                mockBacking['othernode-cashu-pending-offline-sends']
            ).toBeUndefined();
        });

        it('holds a wallet switch until the in-flight offline send finishes', async () => {
            mockProofPool.current = [proof(16, 'a')];
            mockWalletPools[OTHER_DIR] = [proof(16, 'b')];
            const store = buildStore();
            // The lookup reads the database when it resolves, like the
            // native coroutine, so a swap landing first would hand back
            // the other wallet's proofs.
            let releaseLookup = () => undefined as void;
            mockGetUnspentProofs.mockImplementationOnce(async () => {
                await new Promise<void>((resolve) => {
                    releaseLookup = resolve;
                });
                return [...mockProofPool.current];
            });

            const send = store.sendTokenCDK(MINT_URL, 16);
            await flushMicrotasks();
            expect(mockGetUnspentProofs).toHaveBeenCalledTimes(1);

            (store as any).settingsStore.lndDir = OTHER_DIR;
            const init = store.initializeCDK();
            await flushMicrotasks();
            expect(mockInitializeWallet).not.toHaveBeenCalled();

            releaseLookup();
            const token = await send;
            await expect(init).resolves.toBe(true);

            expect(token.proofs.map((p) => p.secret)).toEqual(['secret-a']);
            expect(mockRemoveProofs).toHaveBeenCalledWith(['y-a']);
            expect(mockCallLog.indexOf('removeProofs:y-a')).toBeLessThan(
                mockCallLog.indexOf(`initializeWallet:mnemonic-${OTHER_DIR}`)
            );
            expect(mockWalletPools[NODE_DIR]).toEqual([]);
            expect(mockProofPool.current.map((p) => p.y)).toEqual(['y-b']);
            expect(getPendingRecords()[0].proofs[0].y).toBe('y-a');
            expect((store as any).cdkNodeDir).toBe(OTHER_DIR);
        });

        it('does not open a wallet the user switched away from while an offline send held the queue', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            let releaseLookup = () => undefined as void;
            mockGetUnspentProofs.mockImplementationOnce(async () => {
                await new Promise<void>((resolve) => {
                    releaseLookup = resolve;
                });
                return [...mockProofPool.current];
            });

            const send = store.sendTokenCDK(MINT_URL, 16);
            await flushMicrotasks();

            (store as any).settingsStore.lndDir = OTHER_DIR;
            const init = store.initializeCDK();
            await flushMicrotasks();
            // The user picks a third wallet while the init waits on the send
            (store as any).settingsStore.lndDir = 'thirdnode';

            releaseLookup();
            await send;
            await expect(init).resolves.toBe(false);

            expect(mockInitializeWallet).not.toHaveBeenCalled();
            expect((store as any).cdkNodeDir).toBe(NODE_DIR);
        });

        it("aborts when native still has another wallet's database open", async () => {
            // Settings already point at this wallet, but its CDK init has
            // not run yet, so native still holds the previous wallet's
            // database.
            mockOpenWallet.current = OTHER_DIR;
            mockProofPool.current = [proof(16, 'b')];
            const store = buildStore();
            (store as any).cdkNodeDir = OTHER_DIR;

            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow(
                'Active wallet changed'
            );

            expect(mockGetUnspentProofs).not.toHaveBeenCalled();
            expect(mockRemoveProofs).not.toHaveBeenCalled();
            expect(mockProofPool.current).toHaveLength(1);
            expect(getPendingRecords()).toEqual([]);
        });

        it('refuses offline sends after the CDK database is deleted', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            store.mintUrls = [];

            await store.deleteCashuData();

            expect((store as any).cdkNodeDir).toBeUndefined();
            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow(
                'Active wallet changed'
            );
            expect(mockRemoveProofs).not.toHaveBeenCalled();
        });

        it('clears the pending record when proof deletion rejects', async () => {
            mockProofPool.current = [proof(16, 'a'), proof(8, 'b')];
            const store = buildStore();
            mockRemoveProofs.mockRejectedValueOnce(new Error('db locked'));

            await expect(store.sendTokenCDK(MINT_URL, 24)).rejects.toThrow(
                'db locked'
            );

            // The delete is transactional, so the rejection left the
            // proofs untouched; the record must not survive either.
            expect(mockProofPool.current).toHaveLength(2);
            expect(getPendingRecords()).toEqual([]);

            // A retry consuming an overlapping proof succeeds...
            const result = await store.mintToken({ memo: '', value: '16' });
            expect(result).toBeDefined();

            // ...and reconciliation finds nothing to promote. Without
            // the cleanup, the stale 24-sat record would see partial
            // presence, burn y-b, and surface a token that was never
            // handed out.
            await store.reconcilePendingOfflineSends();
            expect(store.sentTokens).toHaveLength(1);
            expect(getSentTokens()).toHaveLength(1);
            expect(mockProofPool.current.map((p) => p.y)).toEqual(['y-b']);
        });

        it('keeps the pending record when proof deletion rejects after the delete committed', async () => {
            mockProofPool.current = [proof(16, 'a'), proof(8, 'b')];
            const store = buildStore();
            // A bridge error or timeout after native committed the delete.
            mockRemoveProofs.mockImplementationOnce(async (ys: string[]) => {
                mockProofPool.current = mockProofPool.current.filter(
                    (p) => !ys.includes(p.y)
                );
                throw new Error('bridge timeout');
            });

            await expect(store.sendTokenCDK(MINT_URL, 24)).rejects.toThrow(
                'bridge timeout'
            );

            expect(mockProofPool.current).toEqual([]);
            const records = getPendingRecords();
            expect(records).toHaveLength(1);
            expect(records[0].value).toBe(24);

            // Startup reconciliation then promotes the token, the only
            // handle left on the deleted proofs.
            await store.reconcilePendingOfflineSends();
            expect(getPendingRecords()).toEqual([]);
            expect(getSentTokens().map((t: any) => t.encodedToken)).toEqual([
                records[0].encodedToken
            ]);
        });

        it('keeps the pending record when only some selected proofs are still present', async () => {
            mockProofPool.current = [proof(16, 'a'), proof(8, 'b')];
            const store = buildStore();
            mockRemoveProofs.mockImplementationOnce(async () => {
                mockProofPool.current = mockProofPool.current.filter(
                    (p) => p.y !== 'y-a'
                );
                throw new Error('bridge timeout');
            });

            await expect(store.sendTokenCDK(MINT_URL, 24)).rejects.toThrow(
                'bridge timeout'
            );

            expect(getPendingRecords()).toHaveLength(1);
            expect(mockProofPool.current.map((p) => p.y)).toEqual(['y-b']);
        });

        it('keeps the pending record when the proofs cannot be re-read after deletion rejects', async () => {
            mockProofPool.current = [proof(16, 'a'), proof(8, 'b')];
            const store = buildStore();
            mockRemoveProofs.mockRejectedValueOnce(new Error('db locked'));
            // The selection read succeeds, the re-read in the catch fails.
            mockGetUnspentProofs
                .mockImplementationOnce(async () => [...mockProofPool.current])
                .mockRejectedValueOnce(new Error('db unavailable'));

            await expect(store.sendTokenCDK(MINT_URL, 24)).rejects.toThrow(
                'db locked'
            );

            expect(mockProofPool.current).toHaveLength(2);
            expect(getPendingRecords()).toHaveLength(1);

            // The kept record holds its proofs out of offline selection
            // until startup reconciliation resolves it.
            await expect(store.sendTokenCDK(MINT_URL, 8)).rejects.toThrow(
                'Insufficient proofs'
            );
            await store.reconcilePendingOfflineSends();
            expect(getPendingRecords()).toEqual([]);
            expect(getSentTokens()).toEqual([]);
            expect(mockProofPool.current).toHaveLength(2);
        });

        it('rethrows the deletion error when dropping the record fails', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            mockRemoveProofs.mockRejectedValueOnce(new Error('db locked'));
            mockSetItem
                .mockImplementationOnce(defaultSetItem)
                .mockImplementationOnce(async () => {
                    throw new Error('keychain unavailable');
                });

            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow(
                'db locked'
            );
            expect(getPendingRecords()).toHaveLength(1);
        });

        it('refuses the send when the pending records cannot be read', async () => {
            // An earlier send deleted its proofs; its record holds the
            // only copy of that token.
            const earlier = JSON.stringify([
                {
                    id: 'r0',
                    mintUrl: MINT_URL,
                    encodedToken: 'cashuAearlier',
                    value: 8,
                    createdAt: 1754900000000,
                    proofs: [proof(8, 'gone')]
                }
            ]);
            mockBacking[PENDING_KEY] = earlier;
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            failReadsOf(PENDING_KEY);

            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow(
                'keychain unavailable'
            );

            expect(mockBacking[PENDING_KEY]).toBe(earlier);
            expect(mockRemoveProofs).not.toHaveBeenCalled();
            expect(mockProofPool.current).toHaveLength(1);
        });

        it('refuses the send when the stored pending records are not a list', async () => {
            mockBacking[PENDING_KEY] = JSON.stringify({ id: 'r0' });
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();

            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow(
                'not a list'
            );

            expect(mockBacking[PENDING_KEY]).toBe(JSON.stringify({ id: 'r0' }));
            expect(mockRemoveProofs).not.toHaveBeenCalled();
        });

        it('does not select proofs covered by an unresolved pending record', async () => {
            mockProofPool.current = [proof(16, 'a'), proof(16, 'b')];
            const store = buildStore();
            // removeProofs rejects (nothing deleted) and the cleanup write
            // fails too, so the record for y-a outlives the failed send.
            mockRemoveProofs.mockRejectedValueOnce(new Error('db locked'));
            mockSetItem
                .mockImplementationOnce(defaultSetItem)
                .mockImplementationOnce(async () => {
                    throw new Error('keychain unavailable');
                });

            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow();
            expect(getPendingRecords()).toHaveLength(1);
            const staleYs = getPendingRecords()[0].proofs.map((p: any) => p.y);

            const token = await store.sendTokenCDK(MINT_URL, 16);

            const sentYs = mockRemoveProofs.mock.calls[1][0] as string[];
            expect(sentYs).toHaveLength(1);
            expect(staleYs).not.toContain(sentYs[0]);
            expect(token.value).toBe(16);

            // A send needing the locked proof is refused, not filled
            // from it.
            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow(
                'Insufficient proofs'
            );
            expect(mockProofPool.current.map((p) => p.y)).toEqual(staleYs);

            // Startup then drops the stale record and keeps its proof;
            // only the real send is surfaced.
            await store.reconcilePendingOfflineSends();
            expect(mockProofPool.current.map((p) => p.y)).toEqual(staleYs);
            expect(getSentTokens().map((t: any) => t.encodedToken)).toEqual([
                token.encoded
            ]);
            expect(getPendingRecords()).toEqual([]);
        });

        it('refuses the send when persisting the pending record returns false', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            mockSetItem.mockResolvedValueOnce(false);

            await expect(store.sendTokenCDK(MINT_URL, 16)).rejects.toThrow(
                'Failed to persist pending offline sends'
            );

            expect(mockRemoveProofs).not.toHaveBeenCalled();
            expect(mockProofPool.current.map((p) => p.y)).toEqual(['y-a']);
            expect(getPendingRecords()).toEqual([]);
        });

        it('fails the second concurrent send when the pool is exhausted', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();

            const results = await Promise.allSettled([
                store.sendTokenCDK(MINT_URL, 16),
                store.sendTokenCDK(MINT_URL, 16)
            ]);

            expect(results[0].status).toBe('fulfilled');
            expect(results[1].status).toBe('rejected');
            expect(mockRemoveProofs).toHaveBeenCalledTimes(1);
        });
    });

    describe('mintToken', () => {
        it('clears the pending record only after the sent token is persisted', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();

            const result = await store.mintToken({ memo: '', value: '16' });

            expect(result).toBeDefined();
            expect(getSentTokens()).toHaveLength(1);
            expect(getSentTokens()[0].encodedToken).toBe(result!.token);
            expect(getPendingRecords()).toEqual([]);

            const sentWrite = mockCallLog.indexOf(`setItem:${SENT_KEY}`);
            const finalizeWrite = mockCallLog.lastIndexOf(
                `setItem:${PENDING_KEY}`
            );
            expect(sentWrite).toBeGreaterThanOrEqual(0);
            expect(finalizeWrite).toBeGreaterThan(sentWrite);
        });

        it('keeps all writes in the initiating wallet namespace when the wallet switches mid-send', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            // Switch wallets inside the critical section, after the guard
            // and the pending-record write but while the send is still in
            // flight: the sent token and the finalize must both target the
            // initiating node, and the new wallet's in-memory list must
            // stay untouched.
            mockRemoveProofs.mockImplementationOnce(async (ys: string[]) => {
                mockCallLog.push(`removeProofs:${ys.join(',')}`);
                mockProofPool.current = mockProofPool.current.filter(
                    (p) => !ys.includes(p.y)
                );
                (store as any).settingsStore.lndDir = OTHER_DIR;
            });

            const result = await store.mintToken({ memo: '', value: '16' });

            expect(result).toBeDefined();
            expect(getSentTokens()).toHaveLength(1);
            expect(getSentTokens()[0].encodedToken).toBe(result!.token);
            expect(mockBacking['othernode-cashu-sent-tokens']).toBeUndefined();
            expect(getPendingRecords()).toEqual([]);
            expect(store.sentTokens).toHaveLength(0);
        });

        it('refuses re-entry while a send is already in flight', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            store.mintingToken = true;

            const result = await store.mintToken({ memo: '', value: '16' });

            expect(result).toBeUndefined();
            expect(mockGetMintBalance).not.toHaveBeenCalled();
            expect(mockRemoveProofs).not.toHaveBeenCalled();
        });

        // Wallet switches inside removeProofs, after the pending record is
        // written, so the sent-token write goes through the stored list.
        const switchDuringRemoval = (store: CashuStore) =>
            mockRemoveProofs.mockImplementationOnce(async (ys: string[]) => {
                mockProofPool.current = mockProofPool.current.filter(
                    (p) => !ys.includes(p.y)
                );
                (store as any).settingsStore.lndDir = OTHER_DIR;
            });

        it('keeps the switched-away history when it cannot be read', async () => {
            const history = JSON.stringify([{ encodedToken: 'cashuAold' }]);
            mockBacking[SENT_KEY] = history;
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            switchDuringRemoval(store);
            failReadsOf(SENT_KEY);

            const result = await store.mintToken({ memo: '', value: '16' });

            expect(result).toBeUndefined();
            expect(store.mintingTokenError).toBe(true);
            expect(mockBacking[SENT_KEY]).toBe(history);
            // The pending record stays so startup can surface the token.
            expect(getPendingRecords()).toHaveLength(1);
        });

        it('keeps the switched-away history when it is not a list', async () => {
            const history = JSON.stringify({ encodedToken: 'cashuAold' });
            mockBacking[SENT_KEY] = history;
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            switchDuringRemoval(store);

            const result = await store.mintToken({ memo: '', value: '16' });

            expect(result).toBeUndefined();
            expect(console.error).toHaveBeenCalledWith(
                'CDK mintToken error:',
                new Error('Stored sent tokens are not a list')
            );
            expect(mockBacking[SENT_KEY]).toBe(history);
            expect(getPendingRecords()).toHaveLength(1);
        });

        it('keeps the switched-away history when it is corrupt', async () => {
            mockBacking[SENT_KEY] = '[{"encodedToken":';
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            switchDuringRemoval(store);

            const result = await store.mintToken({ memo: '', value: '16' });

            expect(result).toBeUndefined();
            expect(mockBacking[SENT_KEY]).toBe('[{"encodedToken":');
            expect(getPendingRecords()).toHaveLength(1);
        });

        it('appends to the stored history when this wallet is active but not loaded yet', async () => {
            // Switched away (reset cleared sentTokens) and back before
            // initializeWallets reloaded the history.
            mockBacking[SENT_KEY] = JSON.stringify([
                { encodedToken: 'cashuAold' }
            ]);
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            store.sentTokens = undefined;

            const result = await store.mintToken({ memo: '', value: '16' });

            expect(result).toBeDefined();
            expect(getSentTokens().map((t: any) => t.encodedToken)).toEqual([
                'cashuAold',
                result!.token
            ]);
            expect(getPendingRecords()).toEqual([]);
        });
    });

    describe('sendTokenForRequest', () => {
        it('clears the pending record only after the sent token is persisted', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();

            const result = await store.sendTokenForRequest(
                MINT_URL,
                16,
                'nfc tap'
            );

            expect(result.token).toMatch(/^cashuA/);
            expect(getSentTokens()).toHaveLength(1);
            expect(getSentTokens()[0].encodedToken).toBe(result.token);
            expect(getPendingRecords()).toEqual([]);

            const sentWrite = mockCallLog.indexOf(`setItem:${SENT_KEY}`);
            const finalizeWrite = mockCallLog.lastIndexOf(
                `setItem:${PENDING_KEY}`
            );
            expect(sentWrite).toBeGreaterThanOrEqual(0);
            expect(finalizeWrite).toBeGreaterThan(sentWrite);
        });

        it('keeps all writes in the initiating wallet namespace when the wallet switches mid-send', async () => {
            mockProofPool.current = [proof(16, 'a')];
            const store = buildStore();
            mockRemoveProofs.mockImplementationOnce(async (ys: string[]) => {
                mockCallLog.push(`removeProofs:${ys.join(',')}`);
                mockProofPool.current = mockProofPool.current.filter(
                    (p) => !ys.includes(p.y)
                );
                (store as any).settingsStore.lndDir = OTHER_DIR;
            });

            const result = await store.sendTokenForRequest(
                MINT_URL,
                16,
                'nfc tap'
            );

            expect(getSentTokens()).toHaveLength(1);
            expect(getSentTokens()[0].encodedToken).toBe(result.token);
            expect(
                mockBacking[`${OTHER_DIR}-cashu-sent-tokens`]
            ).toBeUndefined();
            expect(getPendingRecords()).toEqual([]);
            expect(store.sentTokens).toHaveLength(0);
        });
    });

    describe('reconcilePendingOfflineSends', () => {
        const seedPendingRecord = (
            proofs: any[],
            encodedToken = 'cashuAtest'
        ) => {
            mockBacking[PENDING_KEY] = JSON.stringify([
                {
                    id: 'r1',
                    mintUrl: MINT_URL,
                    encodedToken,
                    value: proofs.reduce((sum, p) => sum + p.amount, 0),
                    memo: '',
                    createdAt: 1754900000000,
                    proofs
                }
            ]);
        };

        it('drops the record when all proofs survived (crash before removal)', async () => {
            const proofs = [proof(16, 'a'), proof(8, 'b')];
            mockProofPool.current = [...proofs];
            seedPendingRecord(proofs);
            const store = buildStore();

            await store.reconcilePendingOfflineSends();

            expect(getPendingRecords()).toEqual([]);
            expect(store.sentTokens).toHaveLength(0);
            expect(mockRemoveProofs).not.toHaveBeenCalled();
        });

        it('promotes the token when all proofs are gone (crash before persist)', async () => {
            const proofs = [proof(16, 'a')];
            mockProofPool.current = [];
            seedPendingRecord(proofs);
            const store = buildStore();

            await store.reconcilePendingOfflineSends();

            expect(getPendingRecords()).toEqual([]);
            expect(store.sentTokens).toHaveLength(1);
            const promoted = store.sentTokens![0];
            expect(promoted.encodedToken).toBe('cashuAtest');
            expect(promoted.sent).toBe(true);
            expect(promoted.spent).toBe(false);
            expect(getSentTokens()).toHaveLength(1);
            expect(mockRemoveProofs).not.toHaveBeenCalled();
        });

        it('keeps the remaining proofs and promotes nothing when only some are present', async () => {
            // removeProofs is one transaction, so partial presence means
            // the send never deleted anything and another spend (an online
            // send or melt) used y-a while the record waited.
            const proofs = [proof(16, 'a'), proof(8, 'b')];
            mockProofPool.current = [proof(8, 'b')];
            seedPendingRecord(proofs);
            const store = buildStore();

            await store.reconcilePendingOfflineSends();

            expect(mockRemoveProofs).not.toHaveBeenCalled();
            expect(mockProofPool.current.map((p) => p.y)).toEqual(['y-b']);
            expect(store.sentTokens).toHaveLength(0);
            expect(getSentTokens()).toEqual([]);
            expect(getPendingRecords()).toEqual([]);
        });

        it('leaves the records for the next startup when they cannot be read', async () => {
            seedPendingRecord([proof(16, 'a')]);
            const seeded = mockBacking[PENDING_KEY];
            const store = buildStore();
            failReadsOf(PENDING_KEY);

            await expect(
                store.reconcilePendingOfflineSends()
            ).resolves.toBeUndefined();

            expect(mockGetUnspentProofs).not.toHaveBeenCalled();
            expect(mockBacking[PENDING_KEY]).toBe(seeded);
            expect(store.sentTokens).toHaveLength(0);
        });

        it('does not duplicate a token already recorded in sentTokens', async () => {
            const proofs = [proof(16, 'a')];
            mockProofPool.current = [];
            seedPendingRecord(proofs, 'cashuAdup');
            const store = buildStore();
            store.sentTokens = [{ encodedToken: 'cashuAdup' } as any];

            await store.reconcilePendingOfflineSends();

            expect(store.sentTokens).toHaveLength(1);
            expect(getPendingRecords()).toEqual([]);
        });

        it('keeps the record for retry when the proof lookup fails', async () => {
            const proofs = [proof(16, 'a')];
            seedPendingRecord(proofs);
            mockGetUnspentProofs.mockRejectedValueOnce(new Error('db error'));
            const store = buildStore();

            await store.reconcilePendingOfflineSends();

            const records = getPendingRecords();
            expect(records).toHaveLength(1);
            expect(records[0].attempts).toBe(1);
            expect(store.sentTokens).toHaveLength(0);
        });

        it("leaves records alone while another wallet's database is open", async () => {
            seedPendingRecord([proof(16, 'a')]);
            const store = buildStore();
            (store as any).cdkNodeDir = OTHER_DIR;

            await store.reconcilePendingOfflineSends();

            expect(mockGetUnspentProofs).not.toHaveBeenCalled();
            expect(getPendingRecords()).toHaveLength(1);
            expect(store.sentTokens).toHaveLength(0);
        });

        it('promotes into the reconciled wallet when the wallet switches mid-pass', async () => {
            seedPendingRecord([proof(16, 'a')]);
            const store = buildStore();
            mockGetUnspentProofs.mockImplementationOnce(async () => {
                (store as any).settingsStore.lndDir = OTHER_DIR;
                return [];
            });

            await store.reconcilePendingOfflineSends();

            expect(getSentTokens()).toHaveLength(1);
            expect(getSentTokens()[0].encodedToken).toBe('cashuAtest');
            expect(store.sentTokens).toHaveLength(0);
            expect(
                mockBacking[`${OTHER_DIR}-cashu-sent-tokens`]
            ).toBeUndefined();
            expect(getPendingRecords()).toEqual([]);
        });

        it('does not duplicate a token already in a switched-away wallet history', async () => {
            seedPendingRecord([proof(16, 'a')], 'cashuAdup');
            mockBacking[SENT_KEY] = JSON.stringify([
                { encodedToken: 'cashuAdup' }
            ]);
            const store = buildStore();
            mockGetUnspentProofs.mockImplementationOnce(async () => {
                (store as any).settingsStore.lndDir = OTHER_DIR;
                return [];
            });

            await store.reconcilePendingOfflineSends();

            expect(getSentTokens()).toHaveLength(1);
            expect(getPendingRecords()).toEqual([]);
        });

        it('keeps the record and persists on retry when the sent-tokens write returns false', async () => {
            seedPendingRecord([proof(16, 'a')]);
            const store = buildStore();
            mockSetItem.mockImplementationOnce(async (key: string) => {
                if (key === SENT_KEY) return false;
                return true;
            });

            await store.reconcilePendingOfflineSends();

            expect(getSentTokens()).toEqual([]);
            expect(store.sentTokens).toHaveLength(0);
            expect(getPendingRecords()).toHaveLength(1);
            expect(getPendingRecords()[0].attempts).toBe(1);

            await store.reconcilePendingOfflineSends();

            expect(getSentTokens().map((t: any) => t.encodedToken)).toEqual([
                'cashuAtest'
            ]);
            expect(store.sentTokens!.map((t) => t.encodedToken)).toEqual([
                'cashuAtest'
            ]);
            expect(getPendingRecords()).toEqual([]);
        });

        it('keeps the record and persists on retry when the sent-tokens write rejects', async () => {
            seedPendingRecord([proof(16, 'a')]);
            const store = buildStore();
            mockSetItem.mockRejectedValueOnce(new Error('keychain full'));

            await store.reconcilePendingOfflineSends();

            expect(getSentTokens()).toEqual([]);
            expect(store.sentTokens).toHaveLength(0);
            expect(getPendingRecords()).toHaveLength(1);
            expect(getPendingRecords()[0].attempts).toBe(1);

            await store.reconcilePendingOfflineSends();

            expect(getSentTokens().map((t: any) => t.encodedToken)).toEqual([
                'cashuAtest'
            ]);
            expect(store.sentTokens!.map((t) => t.encodedToken)).toEqual([
                'cashuAtest'
            ]);
            expect(getPendingRecords()).toEqual([]);
        });

        it('keeps the record and persists on retry when the switched-wallet sent-tokens write returns false', async () => {
            seedPendingRecord([proof(16, 'a')]);
            const store = buildStore();
            mockGetUnspentProofs.mockImplementationOnce(async () => {
                (store as any).settingsStore.lndDir = OTHER_DIR;
                return [];
            });
            mockSetItem.mockImplementationOnce(async (key: string) => {
                if (key === SENT_KEY) return false;
                return true;
            });

            await store.reconcilePendingOfflineSends();

            expect(getSentTokens()).toEqual([]);
            expect(store.sentTokens).toHaveLength(0);
            expect(getPendingRecords()).toHaveLength(1);
            expect(getPendingRecords()[0].attempts).toBe(1);

            // Switch back to the reconciled wallet and retry.
            (store as any).settingsStore.lndDir = NODE_DIR;
            await store.reconcilePendingOfflineSends();

            expect(getSentTokens().map((t: any) => t.encodedToken)).toEqual([
                'cashuAtest'
            ]);
            expect(store.sentTokens!.map((t) => t.encodedToken)).toEqual([
                'cashuAtest'
            ]);
            expect(getPendingRecords()).toEqual([]);
        });

        it('is a no-op when CDK is not initialized', async () => {
            seedPendingRecord([proof(16, 'a')]);
            const store = buildStore();
            store.cdkInitialized = false;

            await store.reconcilePendingOfflineSends();

            expect(getPendingRecords()).toHaveLength(1);
            expect(Storage.getItem).not.toHaveBeenCalled();
        });
    });
});
