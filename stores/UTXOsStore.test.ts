jest.mock('../stores/Stores');
jest.mock('react-native-blob-util', () => ({}));
jest.mock('../ldknode/LdkNodeInjection', () => ({}));
jest.mock('../storage', () => ({
    __esModule: true,
    default: {
        getItem: jest.fn(() => Promise.resolve(null)),
        setItem: jest.fn(() => Promise.resolve())
    }
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        getUTXOs: jest.fn(),
        getSpendTransactions: jest.fn(),
        importAccount: jest.fn(),
        listAccounts: jest.fn(),
        getBlockchainBalance: jest.fn(),
        getNewAddress: jest.fn(),
        getNewChangeAddress: jest.fn(),
        rescan: jest.fn(),
        getMyNodeInfo: jest.fn(),
        supportsAccountImportRescan: jest.fn(() => false)
    }
}));

import { autorun } from 'mobx';

import UTXOsStore from './UTXOsStore';
import BackendUtils from '../utils/BackendUtils';
import * as QuantumExposureUtils from '../utils/QuantumExposureUtils';

const newStore = () => new UTXOsStore({} as any, {} as any);

const dryRunResponse = {
    account: {
        name: 'SeedSigner',
        address_type: 'TAPROOT_PUBKEY'
    },
    dry_run_external_addrs: ['bcrt1p-ext'],
    dry_run_internal_addrs: ['bcrt1p-int']
};

// birthday_height and the rescan RPC only exist on the Zeus lnd fork
// (embedded); litd's proto JSON unmarshaler rejects requests carrying
// unknown fields and BackendUtils.call returns false for missing RPCs
describe('UTXOsStore.importAccount', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        (BackendUtils.supportsAccountImportRescan as jest.Mock).mockReturnValue(
            false
        );
        (BackendUtils.importAccount as jest.Mock).mockResolvedValue(
            dryRunResponse
        );
        (BackendUtils.listAccounts as jest.Mock).mockResolvedValue({
            accounts: []
        });
        (BackendUtils.getNewAddress as jest.Mock).mockResolvedValue({
            address: 'bcrt1p-recv'
        });
        (BackendUtils.getNewChangeAddress as jest.Mock).mockResolvedValue({
            addr: 'bcrt1p-change'
        });
        (BackendUtils.rescan as jest.Mock).mockResolvedValue({});
        (BackendUtils.getMyNodeInfo as jest.Mock).mockResolvedValue({
            block_height: 870000
        });
    });

    const dryRunData = () => ({
        name: 'SeedSigner',
        extended_public_key: 'tpubDDfvzhdVV4u',
        birthday_height: 800000,
        addresses_to_generate: 2,
        dry_run: true
    });

    it('strips addresses_to_generate from every import request', async () => {
        await newStore().importAccount(dryRunData());

        const request = (BackendUtils.importAccount as jest.Mock).mock
            .calls[0][0];
        expect('addresses_to_generate' in request).toBe(false);
    });

    it('keeps birthday_height when the backend supports the fork import extensions', async () => {
        (BackendUtils.supportsAccountImportRescan as jest.Mock).mockReturnValue(
            true
        );

        await newStore().importAccount(dryRunData());

        const request = (BackendUtils.importAccount as jest.Mock).mock
            .calls[0][0];
        expect(request.birthday_height).toBe(800000);
    });

    it('re-attaches the dry-run birthday to the real import on the fork backend', async () => {
        (BackendUtils.supportsAccountImportRescan as jest.Mock).mockReturnValue(
            true
        );

        const store = newStore();
        await store.importAccount(dryRunData());
        // the real import from ImportingAccount doesn't resend the birthday
        await store.importAccount({
            name: 'SeedSigner',
            extended_public_key: 'tpubDDfvzhdVV4u',
            dry_run: false
        });

        const request = (BackendUtils.importAccount as jest.Mock).mock
            .calls[1][0];
        expect(request.birthday_height).toBe(800000);
        expect(BackendUtils.rescan).toHaveBeenCalledWith({
            start_height: 800000
        });
        expect(store.success).toBe(true);
    });

    it('strips birthday_height and skips the rescan on backends without the fork extensions', async () => {
        const store = newStore();
        await store.importAccount(dryRunData());
        await store.importAccount({
            name: 'SeedSigner',
            extended_public_key: 'tpubDDfvzhdVV4u',
            dry_run: false
        });

        for (const call of (BackendUtils.importAccount as jest.Mock).mock
            .calls) {
            expect('birthday_height' in call[0]).toBe(false);
        }
        // pre-generation still runs off the captured start_height
        expect(BackendUtils.getNewAddress).toHaveBeenCalledTimes(2);
        // rescan is fork-only; calling it would throw false.then into the
        // catch and report the successful import as failed
        expect(BackendUtils.rescan).not.toHaveBeenCalled();
        expect(store.success).toBe(true);
        expect(store.errorMsg).toBe('');
        expect(store.accountToImport).not.toBeNull();
        expect(BackendUtils.listAccounts).toHaveBeenCalled();
    });

    it('does not mutate the caller-supplied data object', async () => {
        const data = dryRunData();
        const snapshot = JSON.parse(JSON.stringify(data));

        const store = newStore();
        await store.importAccount(data);
        // real import re-attaches the birthday internally, not on `data`
        const realData = {
            name: 'SeedSigner',
            extended_public_key: 'tpubDDfvzhdVV4u',
            dry_run: false
        };
        const realSnapshot = JSON.parse(JSON.stringify(realData));
        await store.importAccount(realData);

        expect(data).toEqual(snapshot);
        expect(realData).toEqual(realSnapshot);
    });

    // #4640: the fork resolves birthday_height 0 (proto3 unset) to the
    // genesis block and moves the wallet birthday back to it
    describe('new account (no birthday height)', () => {
        const newAccountDryRun = () => ({
            name: 'SeedSigner',
            extended_public_key: 'tpubDDfvzhdVV4u',
            dry_run: true
        });
        const newAccountImport = () => ({
            name: 'SeedSigner',
            extended_public_key: 'tpubDDfvzhdVV4u',
            dry_run: false
        });

        beforeEach(() => {
            (
                BackendUtils.supportsAccountImportRescan as jest.Mock
            ).mockReturnValue(true);
        });

        it('sends the current tip as birthday_height on the fork backend', async () => {
            const store = newStore();
            await store.importAccount(newAccountDryRun());
            await store.importAccount(newAccountImport());

            const request = (BackendUtils.importAccount as jest.Mock).mock
                .calls[1][0];
            expect(request.birthday_height).toBe(870000);
            // the tip is only the birthday stamp; a new account gets no
            // pre-generation or rescan, same as before
            expect(store.start_height).toBeUndefined();
            expect(BackendUtils.getNewAddress).not.toHaveBeenCalled();
            expect(BackendUtils.rescan).not.toHaveBeenCalled();
            expect(store.success).toBe(true);
        });

        it('reads a string block_height from the node info', async () => {
            (BackendUtils.getMyNodeInfo as jest.Mock).mockResolvedValue({
                block_height: '870001'
            });

            await newStore().importAccount(newAccountImport());

            const request = (BackendUtils.importAccount as jest.Mock).mock
                .calls[0][0];
            expect(request.birthday_height).toBe(870001);
        });

        it('does not fetch the tip for a dry run', async () => {
            await newStore().importAccount(newAccountDryRun());

            const request = (BackendUtils.importAccount as jest.Mock).mock
                .calls[0][0];
            expect('birthday_height' in request).toBe(false);
            expect(BackendUtils.getMyNodeInfo).not.toHaveBeenCalled();
        });

        it('keeps a user-supplied birthday over the tip', async () => {
            const store = newStore();
            await store.importAccount({
                ...newAccountDryRun(),
                birthday_height: 800000
            });
            await store.importAccount(newAccountImport());

            const request = (BackendUtils.importAccount as jest.Mock).mock
                .calls[1][0];
            expect(request.birthday_height).toBe(800000);
            expect(BackendUtils.getMyNodeInfo).not.toHaveBeenCalled();
        });

        it('still imports when the tip lookup fails', async () => {
            (BackendUtils.getMyNodeInfo as jest.Mock).mockRejectedValue(
                new Error('not synced')
            );

            const store = newStore();
            await store.importAccount(newAccountImport());

            const request = (BackendUtils.importAccount as jest.Mock).mock
                .calls[0][0];
            expect('birthday_height' in request).toBe(false);
            expect(store.success).toBe(true);
        });

        it('does not send a zero tip', async () => {
            (BackendUtils.getMyNodeInfo as jest.Mock).mockResolvedValue({
                block_height: 0
            });

            await newStore().importAccount(newAccountImport());

            const request = (BackendUtils.importAccount as jest.Mock).mock
                .calls[0][0];
            expect('birthday_height' in request).toBe(false);
        });

        it('does not fetch the tip on backends without the fork extensions', async () => {
            (
                BackendUtils.supportsAccountImportRescan as jest.Mock
            ).mockReturnValue(false);

            await newStore().importAccount(newAccountImport());

            const request = (BackendUtils.importAccount as jest.Mock).mock
                .calls[0][0];
            expect('birthday_height' in request).toBe(false);
            expect(BackendUtils.getMyNodeInfo).not.toHaveBeenCalled();
        });
    });
});

describe('UTXOsStore key exposure', () => {
    const TAPROOT = {
        txid: 't',
        output: 0,
        pk_script: `5120${'01'.repeat(32)}`
    } as any;
    const SEGWIT = {
        txid: 's',
        output: 0,
        pk_script: `0014${'02'.repeat(20)}`
    } as any;
    const OTHER = {
        txid: 'o',
        output: 0,
        pk_script: `0014${'03'.repeat(20)}`
    } as any;
    // spends SEGWIT, which the first transaction funded
    const SPENT = [
        { tx_hash: 'a', output_details: [{ ...SEGWIT, output_index: 0 }] },
        { tx_hash: 'b', previous_outpoints: [{ outpoint: 'a:0' }] }
    ];
    const getSpendTransactions = BackendUtils.getSpendTransactions as jest.Mock;
    const getUTXOs = BackendUtils.getUTXOs as jest.Mock;

    // the store judges the coins in its list
    const exposureOf = (store: UTXOsStore, { pk_script }: any) =>
        store.getKeyExposure(
            store.utxos.find((utxo) => utxo.pk_script === pk_script)!
        );

    const loaded = async (account?: string, data?: any) => {
        getUTXOs.mockResolvedValue({ utxos: [TAPROOT, SEGWIT, OTHER] });
        getSpendTransactions.mockResolvedValue(
            data ?? { transactions: [], complete: true }
        );
        const store = newStore();
        await store.loadCoins(account!);
        return store;
    };

    it.each([
        ['the default account', 'default', [], 'none'],
        ['all accounts with none imported', '', [], 'none'],
        ['all accounts with one imported', '', [{ name: 'cold' }], 'unknown'],
        ['an imported account', 'cold', [{ name: 'cold' }], 'unknown']
    ])('judges an unspent address in %s', async (_, account, accounts, is) => {
        const store = await loaded(account);
        store.accounts = accounts;
        expect(exposureOf(store, SEGWIT)).toBe(is);
        expect(exposureOf(store, TAPROOT)).toBe('visible');
    });

    it('cannot tell on a backend without a spend history', async () => {
        const store = await loaded('default', false);
        expect(store.loadingSpendHistory).toBe(false);
        expect(exposureOf(store, SEGWIT)).toBe('unknown');
        expect(exposureOf(store, TAPROOT)).toBe('visible');
    });

    it('keeps known spends, but trusts nothing else, after a failed refresh', async () => {
        const store = await loaded('default', {
            transactions: SPENT,
            complete: true
        });
        getSpendTransactions.mockRejectedValue(new Error('offline'));
        await store.loadSpendHistory();
        expect(exposureOf(store, SEGWIT)).toBe('spent');
        expect(exposureOf(store, OTHER)).toBe('unknown');
    });

    it('keeps known spends when a later history no longer lists them', async () => {
        const store = await loaded('default', {
            transactions: SPENT,
            complete: true
        });
        // newer transactions pushed the spend past the cap
        getSpendTransactions.mockResolvedValue({
            transactions: [],
            complete: false
        });
        await store.loadSpendHistory();
        expect(exposureOf(store, SEGWIT)).toBe('spent');
        expect(exposureOf(store, OTHER)).toBe('unknown');
    });

    it('does not call a coin unexposed while a newer history loads', async () => {
        const store = await loaded('default');
        expect(exposureOf(store, SEGWIT)).toBe('none');
        await store.loadCoins('default');
        expect(exposureOf(store, SEGWIT)).toBe('none');
        let answer: any;
        getSpendTransactions.mockReturnValue(
            new Promise((resolve) => (answer = resolve))
        );
        const load = store.loadCoins('default');
        await new Promise((resolve) => setImmediate(resolve));
        expect(exposureOf(store, SEGWIT)).toBe('unknown');
        expect(exposureOf(store, TAPROOT)).toBe('visible');
        answer({ transactions: SPENT, complete: true });
        await load;
        expect(exposureOf(store, SEGWIT)).toBe('spent');
    });

    it('judges the old coins by their own account until the new ones arrive', async () => {
        const store = await loaded('cold');
        getUTXOs.mockReturnValue(new Promise(() => {}));
        await store.loadCoins('default');
        expect(exposureOf(store, SEGWIT)).toBe('unknown');
    });

    it('judges the coins once, not on every render', async () => {
        const store = await loaded('default');
        const judged = jest.spyOn(QuantumExposureUtils, 'getKeyExposure');
        // an observer screen that redraws
        const stop = autorun(() => store.utxos.map(store.getKeyExposure));
        store.utxos.forEach(store.getKeyExposure);
        store.utxos.forEach(store.getKeyExposure);
        expect(judged).toHaveBeenCalledTimes(3);
        stop();
        judged.mockRestore();
    });

    it('still knows a coin after a refresh replaced it', async () => {
        const store = await loaded('default');
        const [held] = store.utxos;
        store.getUTXOs({ account: 'default' });
        await new Promise((resolve) => setImmediate(resolve));
        expect(store.utxos[0]).not.toBe(held);
        expect(store.getKeyExposure(held)).toBe('visible');
    });

    it('drops answers that arrive after a wallet switch', async () => {
        let answerHistory: any;
        let answerUtxos: any;
        getSpendTransactions.mockReturnValue(
            new Promise((resolve) => (answerHistory = resolve))
        );
        getUTXOs.mockReturnValue(
            new Promise((resolve) => (answerUtxos = resolve))
        );
        const store = newStore();
        store.getUTXOs({ account: 'default' });
        const load = store.loadSpendHistory();
        store.reset();
        answerHistory({ transactions: SPENT, complete: true });
        answerUtxos({ utxos: [SEGWIT] });
        await load;
        await Promise.resolve();
        expect(store.spendHistory).toBeUndefined();
        expect(store.utxos).toHaveLength(0);
    });

    it('keeps the coins of the account picked last', async () => {
        const answers: any[] = [];
        getUTXOs.mockImplementation(
            () => new Promise((resolve) => answers.push(resolve))
        );
        const store = newStore();
        store.getUTXOs({ account: 'default' });
        store.getUTXOs({ account: 'cold' });
        answers[1]({ utxos: [TAPROOT] });
        answers[0]({ utxos: [SEGWIT, SEGWIT] });
        await new Promise((resolve) => setImmediate(resolve));
        expect(store.utxos).toHaveLength(1);
        expect(store.utxosAccount).toBe('cold');
    });
});
