jest.mock('react-native', () => {
    const methods = [
        'initializeWallet',
        'recoverIncompleteSagas',
        'getBalances',
        'removeMint',
        'melt',
        'meltPartial',
        'checkMeltQuote',
        'checkMintQuote',
        'mint',
        'mintExternal',
        'prepareSend',
        'confirmSend',
        'receive',
        'decodeToken',
        'restore',
        'restoreFromSeed',
        'deleteWalletDatabase',
        'closeWalletDatabase'
    ];
    return {
        NativeModules: {
            CashuDevKitModule: Object.fromEntries(
                methods.map((method) => [method, jest.fn()])
            )
        }
    };
});

import { NativeModules } from 'react-native';
import { CashuDevKit, mapCDKError } from './CashuDevKit';
import { CDKErrorType } from './types';
import { sha256StringToHex } from '../utils/HashingUtils';

const mockNative = (NativeModules as any).CashuDevKitModule as Record<
    string,
    jest.Mock
>;

const MINT = 'https://mint.example';
const REPORT = { recovered: 2, compensated: 1, skipped: 0, failed: 0 };

const deferred = <T = void>() => {
    let resolve!: (value: T) => void;
    let reject!: (error: unknown) => void;
    const promise = new Promise<T>((res, rej) => {
        resolve = res;
        reject = rej;
    });
    return { promise, resolve, reject };
};

const flush = () => new Promise((resolve) => setImmediate(resolve));

describe('CashuDevKit saga recovery', () => {
    let cdk: CashuDevKit;

    beforeEach(() => {
        Object.values(mockNative).forEach((fn) => fn.mockReset());
        mockNative.recoverIncompleteSagas.mockResolvedValue(
            JSON.stringify(REPORT)
        );
        cdk = new CashuDevKit();
    });

    it('returns the parsed recovery report', async () => {
        await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toEqual(REPORT);
        expect(mockNative.recoverIncompleteSagas).toHaveBeenCalledWith(MINT);
    });

    it('maps a native recovery error', async () => {
        mockNative.recoverIncompleteSagas.mockRejectedValue(
            new Error('database is locked')
        );
        await expect(cdk.recoverIncompleteSagas(MINT)).rejects.toMatchObject({
            type: 'Database',
            message: 'database is locked'
        });
    });

    // Each case leaves one native call pending, then tries recovery on the
    // same mint
    const inFlight: Array<[string, string, () => Promise<unknown>]> = [
        ['melt', 'melt', () => cdk.melt(MINT, 'q1')],
        [
            'meltPartial',
            'meltPartial',
            () => cdk.meltPartial(MINT, 'lnbc1', 1000)
        ],
        [
            'checkMeltQuote',
            'checkMeltQuote',
            () => cdk.checkMeltQuote(MINT, 'q1')
        ],
        [
            'checkMintQuote',
            'checkMintQuote',
            () => cdk.checkMintQuote(MINT, 'q1')
        ],
        ['mint', 'mint', () => cdk.mint(MINT, 'q1')],
        ['mintExternal', 'mintExternal', () => cdk.mintExternal(MINT, 'q1', 5)],
        ['restore', 'restore', () => cdk.restore(MINT)],
        [
            'restoreFromSeed',
            'restoreFromSeed',
            () => cdk.restoreFromSeed(MINT, '00')
        ],
        // The gap between prepare and confirm is the window recovery would
        // compensate
        ['send (prepare)', 'prepareSend', () => cdk.send(MINT, 100)],
        ['send (confirm)', 'confirmSend', () => cdk.send(MINT, 100)]
    ];

    it.each(inFlight)(
        'skips recovery while %s is in flight on the mint',
        async (_name, nativeMethod, start) => {
            mockNative.prepareSend.mockResolvedValue(
                JSON.stringify({ id: 'send-1', amount: 100, fee: 0 })
            );
            mockNative.confirmSend.mockResolvedValue('{}');
            const pending = deferred<any>();
            mockNative[nativeMethod].mockReturnValue(pending.promise);

            const operation = start();
            await flush();
            expect(mockNative[nativeMethod]).toHaveBeenCalled();

            await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toBeNull();
            expect(mockNative.recoverIncompleteSagas).not.toHaveBeenCalled();

            const results: Record<string, unknown> = {
                restore: 0,
                restoreFromSeed: 0,
                prepareSend: JSON.stringify({
                    id: 'send-1',
                    amount: 100,
                    fee: 0
                })
            };
            pending.resolve(results[nativeMethod] ?? '{}');
            await operation;
            await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toEqual(
                REPORT
            );
        }
    );

    it('skips recovery while a receive from that mint is in flight', async () => {
        mockNative.decodeToken.mockResolvedValue(
            JSON.stringify({ mint_url: MINT, value: 10 })
        );
        const pending = deferred<number>();
        mockNative.receive.mockReturnValue(pending.promise);

        const receiving = cdk.receive('cashuBtoken');
        await flush();
        expect(mockNative.receive).toHaveBeenCalledWith(
            'cashuBtoken',
            undefined
        );

        await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toBeNull();
        await expect(
            cdk.recoverIncompleteSagas('https://other.mint')
        ).resolves.toEqual(REPORT);

        pending.resolve(10);
        await expect(receiving).resolves.toBe(10);
    });

    it('still receives a token it cannot decode', async () => {
        mockNative.decodeToken.mockRejectedValue(new Error('Invalid token'));
        mockNative.receive.mockRejectedValue(new Error('Invalid token'));

        await expect(cdk.receive('garbage')).rejects.toMatchObject({
            type: 'InvalidToken'
        });
        expect(mockNative.receive).toHaveBeenCalled();
    });

    it('holds a melt until recovery on its mint finishes', async () => {
        const recovery = deferred<string>();
        mockNative.recoverIncompleteSagas.mockReturnValue(recovery.promise);
        mockNative.melt.mockResolvedValue('{"state":"Paid"}');

        const recovering = cdk.recoverIncompleteSagas(MINT);
        const melting = cdk.melt(MINT, 'q1');
        await flush();
        expect(mockNative.melt).not.toHaveBeenCalled();

        recovery.resolve(JSON.stringify(REPORT));
        await expect(recovering).resolves.toEqual(REPORT);
        await expect(melting).resolves.toEqual({ state: 'Paid' });
    });

    it('does not let another wallet hold up recovery', async () => {
        const pending = deferred<string>();
        mockNative.melt.mockReturnValue(pending.promise);

        await cdk.initializeWallet('wallet one', 'sat');
        const melting = cdk.melt(MINT, 'q1');
        await flush();
        await cdk.initializeWallet('wallet two', 'sat');

        await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toEqual(REPORT);

        pending.resolve('{}');
        await melting;
    });

    it('keeps an operation counted when its wallet is initialized again', async () => {
        const pending = deferred<string>();
        mockNative.melt.mockReturnValue(pending.promise);

        await cdk.initializeWallet('wallet one', 'sat');
        const melting = cdk.melt(MINT, 'q1');
        await flush();
        await cdk.initializeWallet('wallet one', 'sat');

        await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toBeNull();
        expect(mockNative.recoverIncompleteSagas).not.toHaveBeenCalled();

        pending.resolve('{}');
        await melting;
        await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toEqual(REPORT);
    });

    it('keeps an operation counted after switching away and back', async () => {
        const pending = deferred<string>();
        mockNative.melt.mockReturnValue(pending.promise);

        await cdk.initializeWallet('wallet one', 'sat');
        const melting = cdk.melt(MINT, 'q1');
        await flush();
        await cdk.initializeWallet('wallet two', 'sat');
        await cdk.initializeWallet('wallet one', 'sat');

        await expect(cdk.recoverIncompleteSagas(MINT)).resolves.toBeNull();

        pending.resolve('{}');
        await melting;
    });
});

describe('CashuDevKit.recoverOnDemandMint', () => {
    let cdk: CashuDevKit;
    const SETTLED = { recovered: 1, compensated: 0, skipped: 0, failed: 0 };

    beforeEach(() => {
        Object.values(mockNative).forEach((fn) => fn.mockReset());
        mockNative.recoverIncompleteSagas.mockResolvedValue(
            JSON.stringify(SETTLED)
        );
        mockNative.getBalances.mockResolvedValue(JSON.stringify({ [MINT]: 0 }));
        mockNative.removeMint.mockResolvedValue(null);
        cdk = new CashuDevKit();
    });

    it('removes a mint whose sagas are settled and that holds no balance', async () => {
        const order: string[] = [];
        mockNative.recoverIncompleteSagas.mockImplementation(async () => {
            order.push('recover');
            return JSON.stringify(SETTLED);
        });
        mockNative.getBalances.mockImplementation(async () => {
            order.push('balances');
            return JSON.stringify({ [MINT]: 0, 'https://other.mint': 21 });
        });
        mockNative.removeMint.mockImplementation(async () => {
            order.push('remove');
        });

        await expect(cdk.recoverOnDemandMint(MINT)).resolves.toEqual({
            report: SETTLED,
            removed: true,
            balance: 0
        });
        expect(order).toEqual(['recover', 'balances', 'remove']);
        expect(mockNative.recoverIncompleteSagas).toHaveBeenCalledWith(MINT);
        expect(mockNative.removeMint).toHaveBeenCalledWith(MINT);
    });

    it.each([
        ['skipped', { ...SETTLED, skipped: 1 }],
        ['failed', { ...SETTLED, failed: 1 }]
    ])('keeps a mint with a %s saga', async (_name, report) => {
        mockNative.recoverIncompleteSagas.mockResolvedValue(
            JSON.stringify(report)
        );

        await expect(cdk.recoverOnDemandMint(MINT)).resolves.toEqual({
            report,
            removed: false
        });
        expect(mockNative.removeMint).not.toHaveBeenCalled();
    });

    it('keeps a mint that holds a balance', async () => {
        mockNative.getBalances.mockResolvedValue(
            JSON.stringify({ [MINT]: '100' })
        );

        await expect(cdk.recoverOnDemandMint(MINT)).resolves.toEqual({
            report: SETTLED,
            removed: false,
            balance: 100
        });
        expect(mockNative.removeMint).not.toHaveBeenCalled();
    });

    it("finds the balance under CDK's spelling of the mint", async () => {
        mockNative.getBalances.mockResolvedValue(
            JSON.stringify({ 'https://mint.example/': 7 })
        );

        await expect(
            cdk.recoverOnDemandMint('HTTPS://Mint.Example')
        ).resolves.toMatchObject({ removed: false, balance: 7 });
        expect(mockNative.removeMint).not.toHaveBeenCalled();
    });

    it('keeps a mint CDK reports no balance for', async () => {
        mockNative.getBalances.mockResolvedValue(
            JSON.stringify({ 'https://other.mint': 0 })
        );

        await expect(cdk.recoverOnDemandMint(MINT)).resolves.toEqual({
            report: SETTLED,
            removed: false
        });
        expect(mockNative.removeMint).not.toHaveBeenCalled();
    });

    it('keeps a mint whose balance is not a number', async () => {
        mockNative.getBalances.mockResolvedValue(
            JSON.stringify({ [MINT]: 'unknown' })
        );

        await expect(cdk.recoverOnDemandMint(MINT)).resolves.toMatchObject({
            removed: false
        });
        expect(mockNative.removeMint).not.toHaveBeenCalled();
    });

    it('asks the caller right before removing', async () => {
        const order: string[] = [];
        mockNative.getBalances.mockImplementation(async () => {
            order.push('balances');
            return JSON.stringify({ [MINT]: 0 });
        });
        const canRemove = jest.fn(() => {
            order.push('canRemove');
            return false;
        });

        await expect(cdk.recoverOnDemandMint(MINT, canRemove)).resolves.toEqual(
            { report: SETTLED, removed: false, balance: 0 }
        );
        expect(order).toEqual(['balances', 'canRemove']);
        expect(mockNative.removeMint).not.toHaveBeenCalled();
    });

    it('keeps a mint an operation started on while it recovered', async () => {
        const recovery = deferred<string>();
        mockNative.recoverIncompleteSagas.mockReturnValue(recovery.promise);
        mockNative.melt.mockResolvedValue('{"state":"Paid"}');

        const recovering = cdk.recoverOnDemandMint(MINT);
        const melting = cdk.melt(MINT, 'q1');
        await flush();

        recovery.resolve(JSON.stringify(SETTLED));
        await expect(recovering).resolves.toEqual({
            report: SETTLED,
            removed: false,
            balance: 0
        });
        expect(mockNative.removeMint).not.toHaveBeenCalled();
        await melting;
    });

    it('does not run while an operation is in flight on the mint', async () => {
        const pending = deferred<string>();
        mockNative.melt.mockReturnValue(pending.promise);
        const melting = cdk.melt(MINT, 'q1');
        await flush();

        await expect(cdk.recoverOnDemandMint(MINT)).resolves.toBeNull();
        expect(mockNative.recoverIncompleteSagas).not.toHaveBeenCalled();
        expect(mockNative.removeMint).not.toHaveBeenCalled();

        pending.resolve('{}');
        await melting;
    });

    it('holds an operation on the mint until the removal finishes', async () => {
        const removal = deferred<null>();
        mockNative.removeMint.mockReturnValue(removal.promise);
        mockNative.melt.mockResolvedValue('{"state":"Paid"}');

        const recovering = cdk.recoverOnDemandMint(MINT);
        await flush();
        expect(mockNative.removeMint).toHaveBeenCalled();

        const melting = cdk.melt(MINT, 'q1');
        await flush();
        expect(mockNative.melt).not.toHaveBeenCalled();

        removal.resolve(null);
        await expect(recovering).resolves.toMatchObject({ removed: true });
        await melting;
        expect(mockNative.melt).toHaveBeenCalled();
    });

    it.each(['recoverIncompleteSagas', 'getBalances', 'removeMint'])(
        'maps an error from %s and frees the mint',
        async (method) => {
            mockNative[method].mockRejectedValueOnce(
                new Error('database is locked')
            );

            await expect(cdk.recoverOnDemandMint(MINT)).rejects.toMatchObject({
                type: 'Database'
            });
            await expect(cdk.recoverOnDemandMint(MINT)).resolves.toMatchObject({
                removed: true
            });
        }
    );
});

describe('CashuDevKit.restoreLostProofs', () => {
    let cdk: CashuDevKit;

    beforeEach(() => {
        Object.values(mockNative).forEach((fn) => fn.mockReset());
        cdk = new CashuDevKit();
    });

    // The balances CDK reports before and after the restore
    const balancesAround = (before: any, after: any) => {
        const order: string[] = [];
        let restored = false;
        mockNative.getBalances.mockImplementation(async () => {
            order.push('balances');
            return JSON.stringify(restored ? after : before);
        });
        mockNative.restore.mockImplementation(async () => {
            order.push('restore');
            restored = true;
            // a scan total, which counts proofs the wallet already holds
            return 900;
        });
        return order;
    };

    it("returns what the restore added to the mint's balance", async () => {
        const order = balancesAround(
            { [MINT]: 500, 'https://other.mint': 7 },
            { 'https://mint.example/': 600, 'https://other.mint': 7 }
        );

        await expect(cdk.restoreLostProofs(MINT)).resolves.toBe(100);
        expect(order).toEqual(['balances', 'restore', 'balances']);
        expect(mockNative.restore).toHaveBeenCalledWith(MINT);
    });

    it('returns 0 when the restore found nothing new', async () => {
        balancesAround({ [MINT]: 500 }, { [MINT]: 500 });

        await expect(cdk.restoreLostProofs(MINT)).resolves.toBe(0);
    });

    it('does not restore when CDK reports no balance for the mint before', async () => {
        // e.g. the mint was removed meanwhile; the restore would create its
        // wallet, and what it adds would show as the whole balance
        const order = balancesAround({}, { [MINT]: 100 });

        await expect(cdk.restoreLostProofs(MINT)).resolves.toBeUndefined();
        expect(mockNative.restore).not.toHaveBeenCalled();
        expect(order).toEqual(['balances']);
    });

    it('returns undefined when CDK reports no balance for the mint after', async () => {
        balancesAround({ [MINT]: 0 }, {});

        await expect(cdk.restoreLostProofs(MINT)).resolves.toBeUndefined();
        expect(mockNative.restore).toHaveBeenCalledWith(MINT);
    });

    it('does not run while an operation is in flight on the mint', async () => {
        const pending = deferred<string>();
        mockNative.melt.mockReturnValue(pending.promise);
        const melting = cdk.melt(MINT, 'q1');
        await flush();

        await expect(cdk.restoreLostProofs(MINT)).resolves.toBeNull();
        expect(mockNative.restore).not.toHaveBeenCalled();

        pending.resolve('{}');
        await melting;
    });

    it('holds an operation on the mint until it finishes', async () => {
        const restore = deferred<number>();
        mockNative.getBalances.mockResolvedValue(JSON.stringify({ [MINT]: 0 }));
        mockNative.restore.mockReturnValue(restore.promise);
        mockNative.melt.mockResolvedValue('{"state":"Paid"}');

        const restoring = cdk.restoreLostProofs(MINT);
        await flush();
        const melting = cdk.melt(MINT, 'q1');
        await flush();
        expect(mockNative.melt).not.toHaveBeenCalled();

        restore.resolve(0);
        await expect(restoring).resolves.toBe(0);
        await melting;
        expect(mockNative.melt).toHaveBeenCalled();
    });

    it('maps a restore error', async () => {
        mockNative.getBalances.mockResolvedValue(JSON.stringify({ [MINT]: 0 }));
        mockNative.restore.mockRejectedValue(new Error('database is locked'));

        await expect(cdk.restoreLostProofs(MINT)).rejects.toMatchObject({
            type: 'Database'
        });
    });

    it('does not restore when the wallet switches before the initial balance read resolves', async () => {
        await cdk.initializeWallet('wallet one', 'sat');
        const firstBalances = deferred<string>();
        mockNative.getBalances.mockReturnValueOnce(firstBalances.promise);

        const restoring = cdk.restoreLostProofs(MINT);
        await flush();

        await cdk.initializeWallet('wallet two', 'sat');

        firstBalances.resolve(JSON.stringify({ [MINT]: 500 }));
        await expect(restoring).resolves.toBeNull();
        expect(mockNative.restore).not.toHaveBeenCalled();
    });

    it('does not restore when initializeWallet is still in flight during the initial balance read', async () => {
        await cdk.initializeWallet('wallet one', 'sat');
        const firstBalances = deferred<string>();
        const initB = deferred<void>();
        mockNative.getBalances.mockReturnValueOnce(firstBalances.promise);
        mockNative.initializeWallet.mockReturnValueOnce(initB.promise);

        const restoring = cdk.restoreLostProofs(MINT);
        await flush();

        const openingB = cdk.initializeWallet('wallet two', 'sat');
        firstBalances.resolve(JSON.stringify({ [MINT]: 500 }));
        await expect(restoring).resolves.toBeNull();
        expect(mockNative.restore).not.toHaveBeenCalled();

        initB.resolve();
        await openingB;
    });

    it('returns null without re-reading balances when the wallet switches during native restore', async () => {
        await cdk.initializeWallet('wallet one', 'sat');
        const restore = deferred<number>();
        mockNative.getBalances.mockResolvedValue(
            JSON.stringify({ [MINT]: 500 })
        );
        mockNative.restore.mockReturnValueOnce(restore.promise);

        const restoring = cdk.restoreLostProofs(MINT);
        await flush();
        expect(mockNative.restore).toHaveBeenCalledTimes(1);

        await cdk.initializeWallet('wallet two', 'sat');

        restore.resolve(900);
        await expect(restoring).resolves.toBeNull();
        expect(mockNative.getBalances).toHaveBeenCalledTimes(1);
    });

    it('returns null when the wallet switches during the post-restore balance read', async () => {
        await cdk.initializeWallet('wallet one', 'sat');
        const secondBalances = deferred<string>();
        mockNative.getBalances
            .mockResolvedValueOnce(JSON.stringify({ [MINT]: 500 }))
            .mockReturnValueOnce(secondBalances.promise);
        mockNative.restore.mockResolvedValueOnce(900);

        const restoring = cdk.restoreLostProofs(MINT);
        await flush();
        expect(mockNative.getBalances).toHaveBeenCalledTimes(2);

        await cdk.initializeWallet('wallet two', 'sat');

        secondBalances.resolve(JSON.stringify({ [MINT]: 600 }));
        await expect(restoring).resolves.toBeNull();
    });
});

// React Native rejections carry the native error code next to the message
const nativeRejection = (code: string, message: string) =>
    Object.assign(new Error(message), { code });

describe('mapCDKError', () => {
    describe('network classification', () => {
        it('classifies a CDK transport error with no HTTP response as Network', () => {
            // Before: the 'url' in this text classified it as InvalidUrl
            const message =
                'Http transport error None: error sending request for url (https://mint.test/v1/keysets)';
            expect(
                mapCDKError(nativeRejection('NETWORK_ERROR', message))
            ).toEqual({ type: CDKErrorType.Network, message });
        });

        it('classifies the transport text as Network without the native code', () => {
            expect(
                mapCDKError(
                    new Error(
                        'Http transport error None: error sending request for url (https://mint.test/v1/info)'
                    )
                ).type
            ).toBe(CDKErrorType.Network);
        });

        it('trusts the native NETWORK_ERROR code for an HTTP error without a Cashu body', () => {
            expect(
                mapCDKError(
                    nativeRejection(
                        'NETWORK_ERROR',
                        'Http transport error Some(502): Bad Gateway'
                    )
                ).type
            ).toBe(CDKErrorType.Network);
        });

        it('matches network and connection case-insensitively', () => {
            expect(mapCDKError(new Error('Connection refused')).type).toBe(
                CDKErrorType.Network
            );
            expect(mapCDKError(new Error('Network unreachable')).type).toBe(
                CDKErrorType.Network
            );
        });

        it('keeps earlier, more specific classifications ahead of the native code', () => {
            expect(
                mapCDKError(
                    nativeRejection('NETWORK_ERROR', 'Insufficient funds')
                ).type
            ).toBe(CDKErrorType.InsufficientFunds);
        });
    });

    it('still classifies a real invalid URL as InvalidUrl', () => {
        expect(
            mapCDKError(nativeRejection('INVALID_URL', 'Invalid URL: ftp:/x'))
                .type
        ).toBe(CDKErrorType.InvalidUrl);
    });

    it('leaves the mint "Unknown quote" error Generic so the external-quote fallback can match it', () => {
        const mapped = mapCDKError(
            nativeRejection('GENERIC_ERROR', 'Unknown quote')
        );
        expect(mapped).toEqual({
            type: CDKErrorType.Generic,
            message: 'Unknown quote'
        });
    });

    it('unwraps a raw iOS FFI error before classifying', () => {
        expect(
            mapCDKError(
                new Error(
                    'CashuDevKit.FfiError.Cdk(code: 999, errorMessage: "Http transport error None: error sending request for url (https://mint.test/v1/keys)")'
                )
            )
        ).toEqual({
            type: CDKErrorType.Network,
            message:
                'Http transport error None: error sending request for url (https://mint.test/v1/keys)'
        });
    });
});

describe('CashuDevKit.deleteWalletDatabase', () => {
    let cdk: CashuDevKit;

    beforeEach(() => {
        Object.values(mockNative).forEach((fn) => fn.mockReset());
        cdk = new CashuDevKit();
    });

    it('passes null for full-wipe deletion and resets initialized when native deletes', async () => {
        await cdk.initializeWallet('wallet one', 'sat');
        mockNative.deleteWalletDatabase.mockResolvedValue(true);

        await expect(cdk.deleteWalletDatabase()).resolves.toBe(true);
        expect(mockNative.deleteWalletDatabase).toHaveBeenCalledWith(null);
        expect(cdk.isInitialized()).toBe(false);
    });

    it('forwards dbFileName and leaves initialized intact when native refuses a mismatched wallet', async () => {
        await cdk.initializeWallet('wallet two', 'sat');
        mockNative.deleteWalletDatabase.mockResolvedValue(false);

        await expect(
            cdk.deleteWalletDatabase('cashu_wallet_aaaaaaaaaaaaaaaa.db')
        ).resolves.toBe(false);
        expect(mockNative.deleteWalletDatabase).toHaveBeenCalledWith(
            'cashu_wallet_aaaaaaaaaaaaaaaa.db'
        );
        expect(cdk.isInitialized()).toBe(true);
    });

    it('maps native DATABASE_MISMATCH rejection and leaves active wallet initialized', async () => {
        await cdk.initializeWallet('wallet two', 'sat');
        mockNative.deleteWalletDatabase.mockRejectedValue(
            Object.assign(
                new Error('Open Cashu database does not match target wallet'),
                { code: 'DATABASE_MISMATCH' }
            )
        );

        await expect(
            cdk.deleteWalletDatabase('cashu_wallet_aaaaaaaaaaaaaaaa.db')
        ).rejects.toEqual({
            type: CDKErrorType.Database,
            message: 'Open Cashu database does not match target wallet'
        });
        expect(cdk.isInitialized()).toBe(true);
    });

    it('prevents an in-flight initializeWallet from marking initialized when full-wipe deletion starts', async () => {
        let releaseInit = () => {};
        mockNative.initializeWallet.mockImplementation(
            () =>
                new Promise<void>((resolve) => {
                    releaseInit = resolve;
                })
        );
        mockNative.deleteWalletDatabase.mockResolvedValue(true);

        const initPromise = cdk.initializeWallet('wallet one', 'sat');
        const deletePromise = cdk.deleteWalletDatabase();

        releaseInit();
        await initPromise;
        await expect(deletePromise).resolves.toBe(true);
        expect(cdk.isInitialized()).toBe(false);
    });

    it('does not clobber a newer initializeWallet that completes while deleteWalletDatabase is in flight', async () => {
        await cdk.initializeWallet('wallet one', 'sat');
        let releaseDelete = (_v: boolean) => {};
        mockNative.deleteWalletDatabase.mockImplementation(
            () =>
                new Promise<boolean>((resolve) => {
                    releaseDelete = resolve;
                })
        );
        mockNative.initializeWallet.mockResolvedValue(undefined);

        const deletePromise = cdk.deleteWalletDatabase();
        await cdk.initializeWallet('wallet two', 'sat');
        expect(cdk.isInitialized()).toBe(true);

        releaseDelete(true);
        await expect(deletePromise).resolves.toBe(true);
        expect(cdk.isInitialized()).toBe(true);
    });

    it('keeps a pending initializeWallet for wallet B valid when scoped delete targets wallet A', async () => {
        const dbA = `cashu_wallet_${sha256StringToHex('wallet one').slice(
            0,
            16
        )}.db`;
        mockNative.initializeWallet.mockResolvedValueOnce(undefined);
        await cdk.initializeWallet('wallet one', 'sat');

        const initB = deferred<void>();
        mockNative.initializeWallet.mockImplementationOnce(() => initB.promise);
        mockNative.deleteWalletDatabase.mockResolvedValueOnce(true);

        const initBPromise = cdk.initializeWallet('wallet two', 'sat');
        await expect(cdk.deleteWalletDatabase(dbA)).resolves.toBe(true);
        expect(cdk.isInitialized()).toBe(false);

        initB.resolve();
        await initBPromise;
        expect(cdk.isInitialized()).toBe(true);
    });

    it('keeps a pending initializeWallet for wallet B valid when scoped close targets wallet A', async () => {
        const dbA = `cashu_wallet_${sha256StringToHex('wallet one').slice(
            0,
            16
        )}.db`;
        mockNative.initializeWallet.mockResolvedValueOnce(undefined);
        await cdk.initializeWallet('wallet one', 'sat');

        const initB = deferred<void>();
        mockNative.initializeWallet.mockImplementationOnce(() => initB.promise);
        mockNative.closeWalletDatabase.mockResolvedValueOnce(true);

        const initBPromise = cdk.initializeWallet('wallet two', 'sat');
        await expect(cdk.closeWalletDatabase(dbA)).resolves.toBe(true);
        expect(cdk.isInitialized()).toBe(false);

        initB.resolve();
        await initBPromise;
        expect(cdk.isInitialized()).toBe(true);
    });

    it('invalidates a pending initializeWallet for wallet A when scoped delete targets wallet A before init completes', async () => {
        const dbA = `cashu_wallet_${sha256StringToHex('wallet one').slice(
            0,
            16
        )}.db`;
        const initA = deferred<void>();
        mockNative.initializeWallet.mockImplementationOnce(() => initA.promise);
        mockNative.deleteWalletDatabase.mockResolvedValueOnce(true);

        const initAPromise = cdk.initializeWallet('wallet one', 'sat');
        const deletePromise = cdk.deleteWalletDatabase(dbA);

        initA.resolve();
        await initAPromise;
        await expect(deletePromise).resolves.toBe(true);
        expect(cdk.isInitialized()).toBe(false);
    });
});
