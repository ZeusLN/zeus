jest.mock('./Stores', () => ({
    activityStore: { getSortedActivity: jest.fn() }
}));
jest.mock('./SettingsStore', () => ({
    DEFAULT_NOSTR_RELAYS: ['wss://relay.one']
}));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('@nostr-dev-kit/ndk', () => ({
    __esModule: true,
    default: jest.fn()
}));
jest.mock('../utils/NostrUtils', () => ({}));
jest.mock('../utils/NostrMintBackup', () => ({}));
jest.mock('../utils/MigrationUtils', () => ({}));
jest.mock('../utils/ThemeUtils', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {}
}));
jest.mock('../utils/LocaleUtils');
jest.mock('../NavigationService', () => ({}));
jest.mock('../utils/Bolt11Utils', () => ({
    __esModule: true,
    default: { decode: jest.fn() }
}));
jest.mock('../cashu-cdk', () => ({
    __esModule: true,
    default: {
        isAvailable: jest.fn(() => true),
        addMint: jest.fn(),
        removeMint: jest.fn(),
        getMintUrls: jest.fn(),
        getBalances: jest.fn(),
        getTotalBalance: jest.fn(),
        createMeltQuote: jest.fn(),
        checkMeltQuote: jest.fn(),
        melt: jest.fn(),
        meltPartial: jest.fn(),
        getMintBalance: jest.fn(),
        restore: jest.fn(),
        listTransactions: jest.fn()
    }
}));
jest.mock('../storage', () => ({
    __esModule: true,
    default: { setItem: jest.fn(), getItem: jest.fn(), removeItem: jest.fn() },
    getRawItem: jest.fn(),
    removeRawItem: jest.fn(),
    KEY_PREFIX: 'zeus:'
}));

import CashuStore, { CashuPaymentPlan } from './CashuStore';
import CashuDevKit from '../cashu-cdk';
import Storage from '../storage';
import Bolt11Utils from '../utils/Bolt11Utils';
import { MintPaymentStatus, MultinutPaymentStep } from '../utils/CashuUtils';
import * as LocaleUtils from '../utils/LocaleUtils';

const cdk = CashuDevKit as unknown as Record<string, jest.Mock>;
const storage = Storage as unknown as Record<string, jest.Mock>;
const decode = Bolt11Utils.decode as jest.Mock;

const A = 'https://a.mint';
const B = 'https://b.mint';
const C = 'https://c.mint';
const INVOICE = 'lnbc10u1multimint';
const PAYMENT_HASH = 'ab'.repeat(32);
const PREIMAGE = 'cd'.repeat(32);
const NUT15 = { nuts: { 15: [{ method: 'bolt11', unit: 'sat' }] } };

type MintReply =
    | { fee: number }
    | { status: number; body: string }
    | { networkError: true };

// Stands in for each mint's POST /v1/melt/quote/bolt11 (NUT-05 with the
// NUT-15 mpp option). `replies` maps a mint to a function of the requested
// sat amount, so a test can return different fees for the probe and a
// re-quote.
const mintApi = (
    replies: Record<string, (amountSats: number, call: number) => MintReply>
) => {
    const calls: { mintUrl: string; amountSats: number }[] = [];
    const fetchMock = jest.fn(async (url: string, init: any) => {
        const mintUrl = url.replace('/v1/melt/quote/bolt11', '');
        const body = JSON.parse(init.body);
        const amountSats = body.options.mpp.amount / 1000;
        const call = calls.filter((c) => c.mintUrl === mintUrl).length;
        calls.push({ mintUrl, amountSats });
        const reply = replies[mintUrl](amountSats, call);
        if ('networkError' in reply) throw new Error('network down');
        if ('status' in reply) {
            return {
                ok: false,
                status: reply.status,
                text: async () => reply.body
            };
        }
        return {
            ok: true,
            status: 200,
            json: async () => ({
                quote: `mpp-${mintUrl}-${amountSats}`,
                amount: amountSats,
                fee_reserve: reply.fee,
                state: 'UNPAID',
                expiry: 9999999999
            })
        };
    });
    (global as any).fetch = fetchMock;
    return { calls, fetchMock };
};

const newStore = ({
    balances,
    selected,
    mpp = [A, B, C],
    enableMultiMint = true
}: {
    balances: Record<string, number>;
    selected: string[];
    mpp?: string[];
    enableMultiMint?: boolean;
}) => {
    const modalStore = { checkAndTriggerRatingModal: jest.fn() };
    const store = new CashuStore(
        {
            implementation: 'lnd',
            lndDir: 'node1',
            settings: { ecash: { enableMultiMint } }
        } as any,
        {} as any,
        {} as any,
        modalStore as any
    );
    const mints = Object.keys(balances);
    store.cdkInitialized = true;
    store.mintUrls = mints;
    store.selectedMintUrl = mints[0];
    store.cashuWallets = Object.fromEntries(
        mints.map((m) => [
            m,
            { walletId: m, pubkey: '', errorConnecting: false }
        ])
    );
    store.mintInfos = Object.fromEntries(
        mints.map((m) => [
            m,
            {
                name: `Mint ${m.slice(8, 9).toUpperCase()}`,
                ...(mpp.includes(m) ? NUT15 : {})
            }
        ])
    ) as any;
    store.mintBalances = { ...balances };
    store.multiMintSelectedUrls = selected;
    store.payments = [];
    cdk.getBalances.mockResolvedValue({ ...balances });
    cdk.getTotalBalance.mockResolvedValue(
        Object.values(balances).reduce((s, b) => s + b, 0)
    );
    return store;
};

const invoiceFor = (fields: Record<string, any>) =>
    decode.mockReturnValue({
        payment_hash: PAYMENT_HASH,
        timestamp: Math.floor(Date.now() / 1000) - 10,
        expiry: 3600,
        ...fields
    });

const planOf = (plan: CashuPaymentPlan) =>
    plan.meltQuotes.map(({ mintUrl, meltQuote, useRegularMelt }) => ({
        mintUrl,
        amount: meltQuote.amount,
        fee: meltQuote.fee_reserve,
        ...(useRegularMelt ? { regular: true } : {})
    }));

const flush = () => new Promise((resolve) => setImmediate(resolve));

// The shared LocaleUtils mock drops interpolation arguments, so spy on it
// to check the mint names and amounts passed to the error messages
let localeString: jest.SpyInstance;

beforeEach(() => {
    jest.clearAllMocks();
    localeString = jest.spyOn(LocaleUtils, 'localeString');
    jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
    cdk.addMint.mockResolvedValue(undefined);
    cdk.restore.mockResolvedValue(0);
    cdk.listTransactions.mockResolvedValue([]);
    // An MPP part is quoted with CDK for its share before it is melted
    cdk.createMeltQuote.mockImplementation(
        async (mintUrl: string, _request: string, options?: any) =>
            options?.mpp
                ? {
                      id: `cdk-mpp-${mintUrl}`,
                      amount: options.mpp.amount / 1000,
                      fee_reserve: 1,
                      state: 'UNPAID',
                      expiry: 9999999999,
                      unit: 'sat',
                      request: INVOICE
                  }
                : {
                      id: `regular-${mintUrl}`,
                      amount: 1000,
                      fee_reserve: 3,
                      state: 'UNPAID',
                      expiry: 9999999999,
                      unit: 'sat',
                      request: INVOICE
                  }
    );
    storage.setItem.mockResolvedValue(true);
    storage.removeItem.mockResolvedValue(true);
    invoiceFor({ num_satoshis: '1000' });
});

afterEach(() => {
    jest.restoreAllMocks();
    delete (global as any).fetch;
});

describe('CashuStore multi-mint planning (getPayReq)', () => {
    it('splits an invoice no single mint can cover in proportion to usable balance', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        const { calls } = mintApi({
            [A]: () => ({ fee: 1 }),
            [B]: () => ({ fee: 1 })
        });

        const plan = await store.getPayReq(INVOICE);

        // usable A 599, B 499 (balance minus probe fee), total 1098.
        // A's share is ceil(1000 * 599 / 1098) = 546; B covers the other 454.
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 546, fee: 1 },
            { mintUrl: B, amount: 454, fee: 1 }
        ]);
        expect(plan.error).toBeUndefined();
        expect(plan.feeEstimate).toBe(2);
        // Each mint is probed at min(balance, amount), then re-quoted for
        // its share. The mpp amount goes over the wire in msat.
        expect(calls).toEqual([
            { mintUrl: A, amountSats: 600 },
            { mintUrl: B, amountSats: 500 },
            { mintUrl: A, amountSats: 546 },
            { mintUrl: B, amountSats: 454 }
        ]);
        expect(
            JSON.parse((global as any).fetch.mock.calls[0][1].body).options
        ).toEqual({ mpp: { amount: 600000 } });
    });

    it('splits across three mints with rounding that still sums to the invoice', async () => {
        const store = newStore({
            balances: { [A]: 400, [B]: 400, [C]: 400 },
            selected: [A, B, C]
        });
        mintApi({
            [A]: () => ({ fee: 0 }),
            [B]: () => ({ fee: 0 }),
            [C]: () => ({ fee: 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        // ceil(1000 / 3) = 334 for the first two, the last takes the rest
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 334, fee: 0 },
            { mintUrl: B, amount: 334, fee: 0 },
            { mintUrl: C, amount: 332, fee: 0 }
        ]);
        expect(plan.error).toBeUndefined();
    });

    it('stops probing once one mint covers the invoice, so the others never see it', async () => {
        const store = newStore({
            balances: { [A]: 500, [B]: 5000 },
            selected: [A, B]
        });
        const { calls } = mintApi({
            [A]: () => ({ fee: 2 }),
            [B]: () => ({ fee: 2 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(calls).toEqual([{ mintUrl: B, amountSats: 1000 }]);
        expect(planOf(plan)).toEqual([{ mintUrl: B, amount: 1000, fee: 2 }]);
        expect(plan.feeEstimate).toBe(2);
    });

    it('uses a regular melt quote when only one selected mint has funds', async () => {
        const store = newStore({
            balances: { [A]: 2000, [B]: 0 },
            selected: [A, B]
        });
        const { fetchMock } = mintApi({});

        const plan = await store.getPayReq(INVOICE);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(cdk.createMeltQuote).toHaveBeenCalledWith(A, INVOICE, undefined);
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 1000, fee: 3, regular: true }
        ]);
        expect(plan.meltQuotes[0].meltQuote.id).toBe(`regular-${A}`);
        expect(plan.error).toBeUndefined();
    });

    it('reports not enough funds when the only funded mint cannot cover amount plus fee', async () => {
        const store = newStore({
            balances: { [A]: 1002, [B]: 0 },
            selected: [A, B]
        });
        mintApi({});

        const plan = await store.getPayReq(INVOICE);

        // 1000 + 3 fee reserve > 1002
        expect(plan.meltQuotes).toEqual([]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('reports not enough funds and keeps the partial plan when the mints fall short', async () => {
        const store = newStore({
            balances: { [A]: 300, [B]: 0, [C]: 200 },
            selected: [A, B, C]
        });
        mintApi({
            [A]: () => ({ fee: 0 }),
            [C]: () => ({ fee: 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 300, fee: 0 },
            { mintUrl: C, amount: 200, fee: 0 }
        ]);
        expect(plan.plannerSkips).toEqual([
            { mintUrl: B, reason: 'noBalance' }
        ]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('skips mints that are unreachable, reject MPP, or whose fee eats the balance', async () => {
        const store = newStore({
            balances: { [A]: 900, [B]: 800, [C]: 5, 'https://d.mint': 700 },
            selected: [A, B, C, 'https://d.mint'],
            mpp: [A, B, C, 'https://d.mint']
        });
        mintApi({
            [A]: () => ({ networkError: true }),
            [B]: () => ({ status: 400, body: 'mpp not supported' }),
            [C]: () => ({ fee: 5 }),
            'https://d.mint': () => ({ fee: 1 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(plan.plannerSkips).toEqual([
            { mintUrl: A, reason: 'networkError' },
            { mintUrl: B, reason: 'mppRejected' },
            { mintUrl: C, reason: 'feeOverBalance' }
        ]);
        // D can spend its balance less the fee: 699 of 700
        expect(planOf(plan)).toEqual([
            { mintUrl: 'https://d.mint', amount: 699, fee: 1 }
        ]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('falls back to a regular melt on the invoice mint when it refuses MPP for its own invoice', async () => {
        const store = newStore({
            balances: { [A]: 5000, [B]: 300 },
            selected: [A, B]
        });
        mintApi({
            [A]: () => ({ status: 400, body: 'internal mpp not allowed' }),
            [B]: () => ({ fee: 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(plan.plannerSkips).toEqual([{ mintUrl: A, reason: 'selfSend' }]);
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 1000, fee: 3, regular: true }
        ]);
        expect(plan.error).toBeUndefined();
    });

    it('keeps the skips of each plan to that plan when another invoice is quoted after it', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 300 },
            selected: [A, B]
        });
        mintApi({
            [A]: () => ({
                status: 400,
                body: 'Multi-Part Internal Melt Quotes are not supported'
            }),
            [B]: () => ({ fee: 0 })
        });
        const first = await store.getPayReq(INVOICE);

        // A quotes this time, so the second plan skips no mint
        mintApi({
            [A]: () => ({ fee: 0 }),
            [B]: () => ({ fee: 0 })
        });
        const second = await store.getPayReq(INVOICE);
        expect(second.plannerSkips).toEqual([]);

        await store.payLnInvoiceFromEcash({
            plan: { ...first, meltQuotes: [] },
            amount: '1000'
        });

        expect(first.plannerSkips).toEqual([
            { mintUrl: A, reason: 'selfSend' }
        ]);
        expect(store.paymentErrorMsg).toBe(
            'stores.CashuStore.notEnoughFundsSelfSend'
        );
    });

    it('names the invoice mint when it refuses MPP and the others fall short', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 300 },
            selected: [A, B]
        });
        mintApi({
            [A]: () => ({
                status: 400,
                body: 'Multi-Part Internal Melt Quotes are not supported'
            }),
            [B]: () => ({ fee: 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(plan.plannerSkips).toEqual([{ mintUrl: A, reason: 'selfSend' }]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFundsSelfSend');
        expect(localeString).toHaveBeenCalledWith(
            'stores.CashuStore.notEnoughFundsSelfSend',
            { mintName: 'Mint A' }
        );
        expect(cdk.createMeltQuote).not.toHaveBeenCalled();
    });

    it('shrinks a share when the re-quoted fee would overdraw the mint', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        const { calls } = mintApi({
            // probe fee 1, but the re-quote for A's share comes back at 60
            [A]: (_amt, call) => ({ fee: call === 0 ? 1 : 60 }),
            [B]: () => ({ fee: 1 })
        });

        const plan = await store.getPayReq(INVOICE);

        // A's share 546 + 60 > 600, so it is re-quoted at 600 - 60 = 540
        // and B takes the remaining 460.
        expect(calls.filter((c) => c.mintUrl === A)).toEqual([
            { mintUrl: A, amountSats: 600 },
            { mintUrl: A, amountSats: 546 },
            { mintUrl: A, amountSats: 540 }
        ]);
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 540, fee: 60 },
            { mintUrl: B, amount: 460, fee: 1 }
        ]);
        expect(plan.feeEstimate).toBe(61);
        expect(plan.error).toBeUndefined();
    });

    it('rejects an invoice amount that is not a whole number of sats', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        const { fetchMock } = mintApi({});
        invoiceFor({ millisatoshis: '1000500' });

        const plan = await store.getPayReq(INVOICE);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(plan.meltQuotes).toEqual([]);
        expect(plan.error).toBe(
            'stores.CashuStore.invalidMultimintPaymentAmount'
        );
    });

    it('does not send an expired invoice to any mint', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        const { fetchMock } = mintApi({});
        invoiceFor({
            num_satoshis: '1000',
            timestamp: Math.floor(Date.now() / 1000) - 7200
        });

        const plan = await store.getPayReq(INVOICE);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(cdk.createMeltQuote).not.toHaveBeenCalled();
        expect(plan.meltQuotes).toEqual([]);
    });

    it('quotes the single selected mint, not the receive mint, when one mint is selected', async () => {
        const store = newStore({
            balances: { [A]: 100, [B]: 5000 },
            selected: [B]
        });
        const { fetchMock } = mintApi({});

        const plan = await store.getPayReq(INVOICE);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(cdk.createMeltQuote).toHaveBeenCalledWith(B, INVOICE, undefined);
        expect(plan.meltQuote?.quote).toBe(`regular-${B}`);
        expect(plan.meltQuotes).toEqual([]);
        expect(plan.error).toBeUndefined();
    });

    it('ignores the multi-mint selection when multi-mint is turned off', async () => {
        const store = newStore({
            balances: { [A]: 100, [B]: 5000 },
            selected: [A, B],
            enableMultiMint: false
        });
        const { fetchMock } = mintApi({});

        const plan = await store.getPayReq(INVOICE);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(cdk.createMeltQuote).toHaveBeenCalledWith(A, INVOICE, undefined);
        // the receive mint holds 100 sats, so the payment cannot go ahead
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('falls back to a regular melt when no selected mint advertises MPP', async () => {
        const store = newStore({
            balances: { [A]: 5000, [B]: 300 },
            selected: [A, B],
            mpp: []
        });
        const { fetchMock } = mintApi({});

        const plan = await store.getPayReq(INVOICE);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(cdk.createMeltQuote).toHaveBeenCalledTimes(1);
        expect(cdk.createMeltQuote).toHaveBeenCalledWith(A, INVOICE, undefined);
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 1000, fee: 3, regular: true }
        ]);
        expect(plan.plannerSkips).toEqual([]);
        expect(plan.error).toBeUndefined();
    });

    it('falls back to a regular melt when the invoice mint refuses MPP and no other mint can probe', async () => {
        const store = newStore({
            balances: { [A]: 5000, [B]: 300 },
            selected: [A, B],
            mpp: [A]
        });
        mintApi({
            [A]: () => ({ status: 400, body: 'internal mpp not allowed' })
        });

        const plan = await store.getPayReq(INVOICE);

        // Same invoice and balances as the fallback test above, except B
        // does not advertise NUT-15
        expect(plan.plannerSkips).toEqual([{ mintUrl: A, reason: 'selfSend' }]);
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 1000, fee: 3, regular: true }
        ]);
        expect(plan.error).toBeUndefined();
    });

    it('reports not enough funds when no mint can probe and none can pay alone', async () => {
        const store = newStore({
            balances: { [A]: 800, [B]: 300 },
            selected: [A, B],
            mpp: []
        });
        const { fetchMock } = mintApi({});

        const plan = await store.getPayReq(INVOICE);

        expect(fetchMock).not.toHaveBeenCalled();
        expect(cdk.createMeltQuote).not.toHaveBeenCalled();
        expect(plan.meltQuotes).toEqual([]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('falls back to the next mint that can pay alone when a regular quote fails', async () => {
        const store = newStore({
            balances: { [A]: 5000, [B]: 4000, [C]: 3000 },
            selected: [A, B, C],
            mpp: []
        });
        const { fetchMock } = mintApi({});
        const quoteMelt = cdk.createMeltQuote.getMockImplementation()!;
        cdk.createMeltQuote.mockImplementation(
            async (mintUrl: string, request: string, options?: any) => {
                if (mintUrl === A) throw new Error('mint offline');
                return quoteMelt(mintUrl, request, options);
            }
        );

        const plan = await store.getPayReq(INVOICE);

        // A has the most sats but cannot quote. B pays alone, so C, which
        // could also pay alone, is never sent the invoice.
        expect(fetchMock).not.toHaveBeenCalled();
        expect(cdk.createMeltQuote.mock.calls.map(([mint]) => mint)).toEqual([
            A,
            B
        ]);
        expect(planOf(plan)).toEqual([
            { mintUrl: B, amount: 1000, fee: 3, regular: true }
        ]);
        expect(plan.error).toBeUndefined();
    });

    it('falls back to a mint holding exactly the invoice amount when its quote has no fee', async () => {
        const store = newStore({
            balances: { [A]: 1000, [B]: 300 },
            selected: [A, B],
            mpp: []
        });
        mintApi({});
        cdk.createMeltQuote.mockResolvedValue({
            id: `regular-${A}`,
            amount: 1000,
            fee_reserve: 0,
            state: 'UNPAID',
            expiry: 9999999999,
            unit: 'sat',
            request: INVOICE
        });

        const plan = await store.getPayReq(INVOICE);

        expect(cdk.createMeltQuote).toHaveBeenCalledWith(A, INVOICE, undefined);
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 1000, fee: 0, regular: true }
        ]);
        expect(plan.error).toBeUndefined();
    });

    it('probes the remaining mints when a probed mint fails its re-quote', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 550, [C]: 550 },
            selected: [A, B, C]
        });
        const { calls } = mintApi({
            [A]: (_amt, call) =>
                call === 0 ? { fee: 0 } : { status: 500, body: 'busy' },
            [B]: () => ({ fee: 0 }),
            [C]: () => ({ fee: 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        // A and B covered the invoice at probe time. A's re-quote for 522
        // fails, B's share of 479 is raised to its full 550 (the probe
        // quote), and C is probed for the remaining 450 only, not its
        // balance or the whole invoice, and is given that probe quote.
        expect(calls).toEqual([
            { mintUrl: A, amountSats: 600 },
            { mintUrl: B, amountSats: 550 },
            { mintUrl: A, amountSats: 522 },
            { mintUrl: B, amountSats: 479 },
            { mintUrl: C, amountSats: 450 }
        ]);
        expect(planOf(plan)).toEqual([
            { mintUrl: B, amount: 550, fee: 0 },
            { mintUrl: C, amount: 450, fee: 0 }
        ]);
        expect(plan.plannerSkips).toEqual([
            { mintUrl: A, reason: 'requoteFailed' }
        ]);
        expect(plan.error).toBeUndefined();
    });

    it('gives a newly probed mint its whole balance when it cannot cover the rest', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 550, [C]: 300 },
            selected: [A, B, C]
        });
        const { calls } = mintApi({
            [A]: (_amt, call) =>
                call === 0 ? { fee: 0 } : { status: 500, body: 'busy' },
            [B]: () => ({ fee: 0 }),
            [C]: () => ({ fee: 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        // 450 is left after A fails and B is raised to 550. C can hold
        // only 300, so its probe quote for 300 is used without asking C
        // for the full 450 first.
        expect(calls.filter((c) => c.mintUrl === C)).toEqual([
            { mintUrl: C, amountSats: 300 }
        ]);
        expect(planOf(plan)).toEqual([
            { mintUrl: B, amount: 550, fee: 0 },
            { mintUrl: C, amount: 300, fee: 0 }
        ]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('raises the other shares before probing new mints when a re-quote fails', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 550, [C]: 500 },
            selected: [A, B, C]
        });
        const { calls } = mintApi({
            [A]: () => ({ fee: 0 }),
            // B's probe fee leaves it 350 usable; its re-quote fails
            [B]: (_amt, call) =>
                call === 0 ? { fee: 200 } : { status: 500, body: 'busy' },
            [C]: () => ({ fee: 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        // usable A 600, C 500, B 350 (1450). Shares A 414, C 345, B 241.
        // B fails, so A goes to its full 600 (probe quote reused) and C
        // takes the last 55 (re-quoted at 400).
        expect(calls.filter((c) => c.mintUrl === C)).toEqual([
            { mintUrl: C, amountSats: 500 },
            { mintUrl: C, amountSats: 345 },
            { mintUrl: C, amountSats: 400 }
        ]);
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 600, fee: 0 },
            { mintUrl: C, amount: 400, fee: 0 }
        ]);
        expect(plan.plannerSkips).toEqual([
            { mintUrl: B, reason: 'requoteFailed' }
        ]);
        expect(plan.error).toBeUndefined();
    });

    it('keeps a share when raising it fails, without recording a skip', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 550, [C]: 500 },
            selected: [A, B, C]
        });
        mintApi({
            [A]: () => ({ fee: 0 }),
            [B]: (_amt, call) =>
                call === 0 ? { fee: 200 } : { status: 500, body: 'busy' },
            // C's re-quote for its raised share (400) fails
            [C]: (_amt, call) =>
                call === 2 ? { networkError: true } : { fee: 0 }
        });

        const plan = await store.getPayReq(INVOICE);

        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 600, fee: 0 },
            { mintUrl: C, amount: 345, fee: 0 }
        ]);
        expect(plan.plannerSkips).toEqual([
            { mintUrl: B, reason: 'requoteFailed' }
        ]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('keeps a share when the fee for a raised share would shrink it', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 550, [C]: 500 },
            selected: [A, B, C]
        });
        mintApi({
            [A]: () => ({ fee: 0 }),
            [B]: (_amt, call) =>
                call === 0 ? { fee: 200 } : { status: 500, body: 'busy' },
            // raising C to 400 costs a 300 fee, which would shrink it to 200
            [C]: (_amt, call) => ({ fee: call >= 2 ? 300 : 0 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 600, fee: 0 },
            { mintUrl: C, amount: 345, fee: 0 }
        ]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });

    it('publishes fee skips found while allocating', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        mintApi({
            // A's re-quoted fee eats its whole balance
            [A]: (_amt, call) => ({ fee: call === 0 ? 1 : 600 }),
            [B]: () => ({ fee: 1 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(plan.plannerSkips).toEqual([
            { mintUrl: A, reason: 'feeOverBalance' }
        ]);
        expect(planOf(plan)).toEqual([{ mintUrl: B, amount: 499, fee: 1 }]);
        expect(plan.error).toBe('stores.CashuStore.notEnoughFunds');
    });
});

describe('CashuStore multi-mint payment (payLnInvoiceFromEcash)', () => {
    const plannedStore = async (
        balances: Record<string, number> = { [A]: 600, [B]: 500 }
    ) => {
        const store = newStore({ balances, selected: Object.keys(balances) });
        mintApi(
            Object.fromEntries(
                Object.keys(balances).map((m) => [m, () => ({ fee: 1 })])
            )
        );
        const plan = await store.getPayReq(INVOICE);
        expect(plan.error).toBeUndefined();
        return { store, plan };
    };

    // Only A has funds, so the planner prepares one regular quote on it
    const regularPlannedStore = async () => {
        const store = newStore({
            balances: { [A]: 2000, [B]: 0 },
            selected: [A, B]
        });
        mintApi({});
        const plan = await store.getPayReq(INVOICE);
        expect(plan.meltQuotes).toEqual([
            expect.objectContaining({ mintUrl: A, useRegularMelt: true })
        ]);
        return { store, plan };
    };

    const paid = (amount: number, fee: number, preimage = PREIMAGE) => ({
        state: 'PAID',
        preimage,
        amount,
        fee_paid: fee,
        change: []
    });

    // A quote a CDK melt saga still holds: CDK keeps it Unpaid until the
    // saga finishes, so it is still in flight
    const heldQuote = (id: string) => ({
        id,
        amount: 0,
        fee_reserve: 0,
        state: 'UNPAID',
        expiry: 9999999999,
        used_by_operation: 'saga-1'
    });

    // A multi-mint plan for the invoice with no quotes in it
    const emptyPlan: CashuPaymentPlan = {
        paymentRequest: INVOICE,
        meltQuotes: [],
        multiMint: true,
        plannerSkips: [],
        mintBalance: 0,
        amount: 0
    };

    const pendingQuotes = (store: CashuStore) =>
        store.pendingMelts.map((melt) => melt.quote);

    beforeEach(() => {
        // By default a melt that throws left its quote settled unpaid
        cdk.checkMeltQuote.mockImplementation(
            async (_mintUrl: string, id: string) => ({
                id,
                amount: 0,
                fee_reserve: 0,
                state: 'UNPAID',
                expiry: 1
            })
        );
    });

    it('quotes and melts each part, records it, and reports the combined fee', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) =>
            mintUrl === A ? paid(546, 1) : paid(454, 2, '')
        );
        const onProgress = jest.fn();
        // set by a mint or token operation, which the payment leaves alone
        store.loading = true;

        const result = await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(store.loading).toBe(true);
        expect(cdk.createMeltQuote).toHaveBeenCalledWith(A, INVOICE, {
            mpp: { amount: 546000 }
        });
        expect(cdk.createMeltQuote).toHaveBeenCalledWith(B, INVOICE, {
            mpp: { amount: 454000 }
        });
        expect(cdk.melt).toHaveBeenCalledWith(A, `cdk-mpp-${A}`);
        expect(cdk.melt).toHaveBeenCalledWith(B, `cdk-mpp-${B}`);
        expect(cdk.meltPartial).not.toHaveBeenCalled();
        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentError).toBe(false);
        expect(store.paymentPreimage).toBe(PREIMAGE);
        expect(store.paymentFee).toBe(3);
        expect(store.noteKey).toBe(`note-${PAYMENT_HASH}`);
        // one payment entry per mint, each with its own share
        expect(
            store.payments!.map((p) => [p.mintUrl, p.amount, p.fee])
        ).toEqual([
            [A, 546, 1],
            [B, 454, 2]
        ]);
        expect(result).toBe(store.payments![0]);
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-payments',
            store.payments
        );
        // each part was tracked while it melted, and untracked once stored
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-pending-melts',
            expect.anything()
        );
        expect(store.pendingMelts).toEqual([]);

        const steps = onProgress.mock.calls.map(([p]) => p.step);
        expect(steps[0]).toBe(MultinutPaymentStep.PROCESSING);
        expect(steps[steps.length - 1]).toBe(MultinutPaymentStep.COMPLETE);
        const final = onProgress.mock.calls[steps.length - 1][0];
        expect(final.mints.map((m: any) => [m.mintUrl, m.status])).toEqual([
            [A, MintPaymentStatus.SUCCESS],
            [B, MintPaymentStatus.SUCCESS]
        ]);
        expect(final.totalSelectedBalance).toBe(1100);

        // after reporting success, each mint is restored and balances synced
        await flush();
        expect(cdk.restore).toHaveBeenCalledWith(A);
        expect(cdk.restore).toHaveBeenCalledWith(B);
        expect(cdk.getBalances).toHaveBeenCalled();
        expect(cdk.listTransactions).toHaveBeenCalled();
    });

    it('records a paid part once when reconcile settles it while another part is still melting', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            if (mintUrl === A) return paid(546, 1);
            // A has been paid and is still tracked while B melts. A reconcile
            // pass in that window finds A paid and records it.
            await flush();
            await store.reconcilePendingMelts();
            return paid(454, 2, '');
        });
        cdk.checkMeltQuote.mockImplementation(async (_m: string, id: string) =>
            id === `cdk-mpp-${A}`
                ? {
                      id,
                      amount: 546,
                      fee_reserve: 1,
                      state: 'PAID',
                      expiry: 9999999999,
                      payment_preimage: PREIMAGE
                  }
                : heldQuote(id)
        );

        await store.payLnInvoiceFromEcash({ plan });

        expect(cdk.checkMeltQuote).toHaveBeenCalledWith(A, `cdk-mpp-${A}`);
        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentFee).toBe(3);
        // one entry per quote, with the fee the melt reported
        expect(
            store.payments!.map((p) => [
                p.meltResponse.quote!.quote,
                p.isInTransit,
                p.fee,
                !!p.fee_unknown
            ])
        ).toEqual([
            [`cdk-mpp-${A}`, false, 1, false],
            [`cdk-mpp-${B}`, false, 2, false]
        ]);
        expect(store.pendingMelts).toEqual([]);
    });

    it('counts a part that paid no fee', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) =>
            mintUrl === A ? paid(546, 0) : paid(454, 2)
        );

        await store.payLnInvoiceFromEcash({ plan });

        expect(store.paymentFee).toBe(2);
        expect(store.payments!.map((p) => p.fee)).toEqual([0, 2]);
    });

    it('leaves the fee out when the fee of a paid part is not known', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            if (mintUrl === A) return paid(546, 1);
            throw new Error('connection lost');
        });
        cdk.checkMeltQuote.mockImplementation(
            async (_m: string, id: string) => ({
                id,
                amount: 454,
                fee_reserve: 2,
                state: 'PAID',
                expiry: 9999999999,
                payment_preimage: PREIMAGE
            })
        );

        await store.payLnInvoiceFromEcash({ plan });

        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentFee).toBeUndefined();
        expect(
            store.payments!.map((p) => [p.mintUrl, p.fee, !!p.fee_unknown])
        ).toEqual([
            [A, 1, false],
            [B, 0, true]
        ]);
    });

    it.each([
        ['the payments', 'node1-cashu-payments', 0],
        // the first two writes track the parts before they melt
        ['the untracked melts', 'node1-cashu-pending-melts', 2]
    ])(
        'reports a paid invoice as paid when writing %s after the parts fails',
        async (_label, failingKey, callsBeforeFailing) => {
            const { store, plan } = await plannedStore();
            cdk.melt.mockImplementation(async (mintUrl: string) =>
                mintUrl === A ? paid(546, 1) : paid(454, 2, '')
            );
            let calls = 0;
            storage.setItem.mockImplementation(async (key: string) => {
                if (key === failingKey && calls++ === callsBeforeFailing) {
                    throw new Error('keychain write failed');
                }
                return true;
            });
            const onProgress = jest.fn();

            await store.payLnInvoiceFromEcash({
                plan,
                onProgress
            });

            expect(store.paymentSuccess).toBe(true);
            expect(store.paymentError).toBe(false);
            expect(store.paymentFee).toBe(3);
            expect(onProgress.mock.calls.at(-1)[0].step).toBe(
                MultinutPaymentStep.COMPLETE
            );
            // A part left tracked is settled in place, with the fee its melt
            // reported
            expect(store.pendingMelts.length).toBeGreaterThan(0);
            cdk.checkMeltQuote.mockImplementation(
                async (_m: string, id: string) => ({
                    id,
                    amount: 0,
                    fee_reserve: 0,
                    state: 'PAID',
                    expiry: 9999999999,
                    payment_preimage: PREIMAGE
                })
            );
            await store.reconcilePendingMelts();
            expect(
                store.payments!.map((p) => [
                    p.mintUrl,
                    p.fee,
                    !!p.fee_unknown,
                    p.isInTransit
                ])
            ).toEqual([
                [A, 1, false, false],
                [B, 2, false, false]
            ]);
            expect(store.pendingMelts).toEqual([]);
        }
    );

    it('melts a regular-quote plan with its quote id without quoting it again', async () => {
        const { store, plan } = await regularPlannedStore();
        cdk.createMeltQuote.mockClear();
        cdk.melt.mockResolvedValue(paid(1000, 2));

        await store.payLnInvoiceFromEcash({ plan });

        expect(cdk.melt).toHaveBeenCalledWith(A, `regular-${A}`);
        expect(cdk.createMeltQuote).not.toHaveBeenCalled();
        expect(cdk.meltPartial).not.toHaveBeenCalled();
        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentFee).toBe(2);
        expect(store.payments!.map((p) => p.meltResponse.quote!.quote)).toEqual(
            [`regular-${A}`]
        );
        expect(store.pendingMelts).toEqual([]);
    });

    it('reports success when one part is paid and another fails unpaid, recording only the paid part', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            if (mintUrl === B) throw new Error('mint B timed out');
            return paid(546, 1);
        });
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        // A Paid part means the payee released the preimage, so the invoice
        // is paid. B's quote is settled unpaid, so nothing of it is in
        // flight and the history entry only carries A's 546 sats.
        expect(cdk.checkMeltQuote).toHaveBeenCalledWith(B, `cdk-mpp-${B}`);
        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentPreimage).toBe(PREIMAGE);
        expect(store.payments!.map((p) => [p.mintUrl, p.amount])).toEqual([
            [A, 546]
        ]);
        // B paid no fee, so A's fee is the whole fee
        expect(store.paymentFee).toBe(1);
        expect(store.pendingMelts).toEqual([]);
        const final = onProgress.mock.calls.at(-1)[0];
        expect(final.step).toBe(MultinutPaymentStep.COMPLETE);
        expect(
            final.mints.map((m: any) => [m.mintUrl, m.status, m.error])
        ).toEqual([
            [A, MintPaymentStatus.SUCCESS, undefined],
            [B, MintPaymentStatus.FAILED, 'mint B timed out']
        ]);
    });

    it('reports success when one part is paid and another may still settle, recording both', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            if (mintUrl === B) throw new Error('connection lost');
            return paid(546, 1);
        });
        cdk.checkMeltQuote.mockImplementation(async (_m: string, id: string) =>
            heldQuote(id)
        );
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentError).toBe(false);
        expect(store.paymentPreimage).toBe(PREIMAGE);
        // B's fee is not known until it settles, so A's fee alone would
        // be too low
        expect(store.paymentFee).toBeUndefined();
        // B's share is in the history as in flight, not dropped
        expect(
            store.payments!.map((p) => [
                p.mintUrl,
                p.amount,
                p.isInTransit,
                p.meltResponse.quote!.quote
            ])
        ).toEqual([
            [B, 454, true, `cdk-mpp-${B}`],
            [A, 546, false, `cdk-mpp-${A}`]
        ]);
        // and stays tracked for reconcilePendingMelts
        expect(store.pendingMelts).toEqual([
            expect.objectContaining({
                quote: `cdk-mpp-${B}`,
                mintUrl: B,
                source: 'payment',
                amount: 454,
                request: INVOICE
            })
        ]);
        const final = onProgress.mock.calls.at(-1)[0];
        expect(final.step).toBe(MultinutPaymentStep.COMPLETE);
        expect(final.mints.map((m: any) => [m.mintUrl, m.status])).toEqual([
            [A, MintPaymentStatus.SUCCESS],
            [B, MintPaymentStatus.IN_FLIGHT]
        ]);
    });

    it('reports the first failure and records nothing when every part fails', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            throw new Error(`${mintUrl} refused`);
        });
        const onProgress = jest.fn();

        const result = await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(result).toBeUndefined();
        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe(`${A} refused`);
        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toEqual([]);
        expect(storage.setItem).not.toHaveBeenCalledWith(
            'node1-cashu-payments',
            expect.anything()
        );
        expect(onProgress.mock.calls.at(-1)[0].step).toBe(
            MultinutPaymentStep.FAILED
        );
        await flush();
        expect(cdk.restore).not.toHaveBeenCalled();
    });

    // This pinned the opposite before: a part the mint had not settled was
    // reported as failed and recorded nowhere, while the mint kept the
    // ecash and could still pay the invoice
    it('treats a part the mint has not settled as in flight', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockResolvedValue({
            state: 'PENDING',
            amount: 0,
            fee_paid: 0
        });
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe('stores.CashuStore.paymentInFlight');
        expect(store.payments!.map((p) => [p.mintUrl, p.isInTransit])).toEqual([
            [A, true],
            [B, true]
        ]);
        expect(pendingQuotes(store)).toEqual([`cdk-mpp-${A}`, `cdk-mpp-${B}`]);
        const final = onProgress.mock.calls.at(-1)[0];
        expect(final.step).toBe(MultinutPaymentStep.FAILED);
        expect(final.mints.map((m: any) => m.status)).toEqual([
            MintPaymentStatus.IN_FLIGHT,
            MintPaymentStatus.IN_FLIGHT
        ]);
    });

    it('refuses the invoice while one part is still in flight', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            if (mintUrl === B) throw new Error('connection lost');
            return paid(546, 1);
        });
        cdk.checkMeltQuote.mockImplementation(async (_m: string, id: string) =>
            heldQuote(id)
        );
        await store.payLnInvoiceFromEcash({ plan });
        expect(pendingQuotes(store)).toEqual([`cdk-mpp-${B}`]);
        cdk.createMeltQuote.mockClear();
        cdk.melt.mockClear();

        const requoted = await store.getPayReq(INVOICE);
        await store.payLnInvoiceFromEcash({ plan });

        expect(requoted.error).toBe('stores.CashuStore.paymentInFlight');
        expect(requoted.meltQuotes).toEqual([]);
        expect(cdk.createMeltQuote).not.toHaveBeenCalled();
        expect(cdk.melt).not.toHaveBeenCalled();
    });

    it('records a regular-melt part whose melt throws while the mint holds the quote as in flight, and settles it on reconcile', async () => {
        const { store, plan } = await regularPlannedStore();
        cdk.melt.mockRejectedValue(new Error('connection lost'));
        cdk.checkMeltQuote.mockResolvedValue(heldQuote(`regular-${A}`));
        const onProgress = jest.fn();

        const result = await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(result).toBeUndefined();
        expect(cdk.checkMeltQuote).toHaveBeenCalledWith(A, `regular-${A}`);
        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe('stores.CashuStore.paymentInFlight');
        expect(store.pendingMelts).toEqual([
            expect.objectContaining({
                quote: `regular-${A}`,
                mintUrl: A,
                source: 'payment',
                amount: 1000,
                feeReserve: 3,
                request: INVOICE,
                expiry: 9999999999
            })
        ]);
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-pending-melts',
            store.pendingMelts
        );
        expect(store.payments).toHaveLength(1);
        expect(store.payments![0]).toMatchObject({
            status: 'IN_FLIGHT',
            mintUrl: A,
            amount: 1000
        });
        const final = onProgress.mock.calls.at(-1)[0];
        expect(final.step).toBe(MultinutPaymentStep.FAILED);
        expect(final.mints[0]).toMatchObject({
            status: MintPaymentStatus.IN_FLIGHT,
            error: 'stores.CashuStore.paymentInFlight'
        });

        // The mint pays the invoice later
        cdk.checkMeltQuote.mockResolvedValue({
            id: `regular-${A}`,
            amount: 1000,
            fee_reserve: 3,
            state: 'PAID',
            expiry: 9999999999,
            payment_preimage: PREIMAGE
        });
        await store.reconcilePendingMelts();

        expect(store.pendingMelts).toEqual([]);
        expect(store.payments).toHaveLength(1);
        expect(store.payments![0]).toMatchObject({
            status: 'SUCCEEDED',
            payment_preimage: PREIMAGE,
            mintUrl: A
        });
    });

    it('reports a part as paid when its melt throws but the mint has paid the quote', async () => {
        const { store, plan } = await regularPlannedStore();
        cdk.melt.mockRejectedValue(new Error('connection lost'));
        cdk.checkMeltQuote.mockResolvedValue({
            id: `regular-${A}`,
            amount: 1000,
            fee_reserve: 3,
            state: 'PAID',
            expiry: 9999999999,
            payment_preimage: PREIMAGE
        });

        await store.payLnInvoiceFromEcash({ plan });

        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentError).toBe(false);
        expect(store.paymentPreimage).toBe(PREIMAGE);
        expect(store.pendingMelts).toEqual([]);
        // the quote does not carry the fee the mint spent
        expect(store.payments!.map((p) => [p.amount, p.fee_unknown])).toEqual([
            [1000, true]
        ]);
    });

    it('still fails a part whose melt throws with the quote unpaid and expired', async () => {
        const { store, plan } = await regularPlannedStore();
        cdk.melt.mockRejectedValue(new Error('mint unreachable'));
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(cdk.checkMeltQuote).toHaveBeenCalledWith(A, `regular-${A}`);
        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe('mint unreachable');
        expect(store.payments).toEqual([]);
        expect(store.pendingMelts).toEqual([]);
        const final = onProgress.mock.calls.at(-1)[0];
        expect(final.step).toBe(MultinutPaymentStep.FAILED);
        expect(final.mints[0].status).toBe(MintPaymentStatus.FAILED);
    });

    it('keeps a part in flight when its melt throws and its quote cannot be checked', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            if (mintUrl === B) throw new Error('connection lost');
            return paid(546, 1);
        });
        cdk.checkMeltQuote.mockRejectedValue(new Error('mint unreachable'));
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(cdk.checkMeltQuote).toHaveBeenCalledWith(B, `cdk-mpp-${B}`);
        expect(store.paymentSuccess).toBe(true);
        expect(
            store.payments!.map((p) => [
                p.mintUrl,
                p.isInTransit,
                p.meltResponse.quote!.quote
            ])
        ).toEqual([
            [B, true, `cdk-mpp-${B}`],
            [A, false, `cdk-mpp-${A}`]
        ]);
        expect(pendingQuotes(store)).toEqual([`cdk-mpp-${B}`]);
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-pending-melts',
            [expect.objectContaining({ quote: `cdk-mpp-${B}` })]
        );
        const final = onProgress.mock.calls.at(-1)[0];
        expect(final.mints.map((m: any) => [m.mintUrl, m.status])).toEqual([
            [A, MintPaymentStatus.SUCCESS],
            [B, MintPaymentStatus.IN_FLIGHT]
        ]);
    });

    // CDK has no timeout on the melt call. A part whose mint stopped
    // answering kept the payment, and MultimintPayment, on Sending.
    describe('a part whose melt call does not return in time', () => {
        // Resolves the melt call of a mint that has not returned yet
        let finishMelt: Record<string, (result: any) => void> = {};

        // Melts the mints in `stalled` until finishMelt, the others pay
        const stallMelts = (stalled: string[]) =>
            cdk.melt.mockImplementation((mintUrl: string) =>
                stalled.includes(mintUrl)
                    ? new Promise((resolve) => (finishMelt[mintUrl] = resolve))
                    : Promise.resolve(paid(546, 1))
            );

        const settle = async () => {
            for (let i = 0; i < 100; i++) await Promise.resolve();
        };

        const held = (store: CashuStore) => ({
            quotes: [...(store as any).meltsInProgress],
            hashes: [...(store as any).paymentHashesInFlight]
        });

        beforeEach(() => {
            finishMelt = {};
        });

        afterEach(() => {
            jest.clearAllTimers();
            jest.useRealTimers();
        });

        it('waits 60 s for the part', async () => {
            const { store, plan } = await regularPlannedStore();
            stallMelts([A]);
            jest.useFakeTimers();
            let done = false;
            const paying = store
                .payLnInvoiceFromEcash({ plan })
                .then(() => (done = true));

            await jest.advanceTimersByTimeAsync(59_999);
            expect(done).toBe(false);
            expect(store.paymentError).toBe(false);

            await jest.advanceTimersByTimeAsync(1);
            await paying;
            expect(done).toBe(true);
        });

        // The issue's case: multi-mint on, two mints selected, one funded
        it('ends a regular-melt payment in flight at 60 s, with the quote and the payment hash held', async () => {
            const { store, plan } = await regularPlannedStore();
            stallMelts([A]);
            jest.useFakeTimers();
            const onProgress = jest.fn();

            const paying = store.payLnInvoiceFromEcash({ plan, onProgress });
            await jest.advanceTimersByTimeAsync(60_000);
            const result = await paying;

            expect(result).toBeUndefined();
            expect(store.paymentSuccess).toBe(false);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.payments!.map((p) => [p.status, p.mintUrl])).toEqual([
                ['IN_FLIGHT', A]
            ]);
            expect(pendingQuotes(store)).toEqual([`regular-${A}`]);
            expect(held(store)).toEqual({
                quotes: [`regular-${A}`],
                hashes: [PAYMENT_HASH]
            });
            const final = onProgress.mock.calls.at(-1)[0];
            expect(final.step).toBe(MultinutPaymentStep.FAILED);
            expect(final.mints[0]).toMatchObject({
                status: MintPaymentStatus.IN_FLIGHT,
                error: 'stores.CashuStore.paymentInFlight'
            });
        });

        it('reports the paid part and the stalled MPP part in flight at 60 s', async () => {
            const { store, plan } = await plannedStore();
            stallMelts([B]);
            jest.useFakeTimers();
            const onProgress = jest.fn();

            const paying = store.payLnInvoiceFromEcash({ plan, onProgress });
            await jest.advanceTimersByTimeAsync(60_000);
            await paying;

            expect(store.paymentSuccess).toBe(true);
            // B's fee is not known until its melt call returns
            expect(store.paymentFee).toBeUndefined();
            expect(
                store.payments!.map((p) => [p.mintUrl, p.isInTransit])
            ).toEqual([
                [B, true],
                [A, false]
            ]);
            expect(pendingQuotes(store)).toEqual([`cdk-mpp-${B}`]);
            const final = onProgress.mock.calls.at(-1)[0];
            expect(final.step).toBe(MultinutPaymentStep.COMPLETE);
            expect(final.mints.map((m: any) => [m.mintUrl, m.status])).toEqual([
                [A, MintPaymentStatus.SUCCESS],
                [B, MintPaymentStatus.IN_FLIGHT]
            ]);
        });

        it('records the part with its fee when its melt call returns paid, then releases the quote and the payment hash', async () => {
            const { store, plan } = await plannedStore();
            stallMelts([B]);
            jest.useFakeTimers();

            const paying = store.payLnInvoiceFromEcash({ plan });
            await jest.advanceTimersByTimeAsync(60_000);
            await paying;

            finishMelt[B](paid(454, 2));
            await settle();

            expect(
                store.payments!.map((p) => [
                    p.mintUrl,
                    p.isInTransit,
                    p.fee,
                    !!p.fee_unknown,
                    p.payment_preimage
                ])
            ).toEqual([
                [B, false, 2, false, PREIMAGE],
                [A, false, 1, false, PREIMAGE]
            ]);
            expect(store.pendingMelts).toEqual([]);
            expect(held(store)).toEqual({ quotes: [], hashes: [] });
        });

        it('does not melt the invoice again while the melt call is out', async () => {
            const { store, plan } = await regularPlannedStore();
            stallMelts([A]);
            jest.useFakeTimers();

            const paying = store.payLnInvoiceFromEcash({ plan });
            await jest.advanceTimersByTimeAsync(60_000);
            await paying;

            await store.payLnInvoiceFromEcash({ plan });

            expect(cdk.melt).toHaveBeenCalledTimes(1);
            expect(store.payments).toHaveLength(1);
        });

        it('keeps the payment hash until the melt call of every stalled part has returned', async () => {
            const { store, plan } = await plannedStore();
            stallMelts([A, B]);
            jest.useFakeTimers();

            const paying = store.payLnInvoiceFromEcash({ plan });
            await jest.advanceTimersByTimeAsync(60_000);
            await paying;

            finishMelt[A](paid(546, 1));
            await settle();
            expect(held(store)).toEqual({
                quotes: [`cdk-mpp-${B}`],
                hashes: [PAYMENT_HASH]
            });

            finishMelt[B](paid(454, 2));
            await settle();
            expect(held(store)).toEqual({ quotes: [], hashes: [] });
        });

        it('reports the part in flight when the mint does not answer the check after its melt throws', async () => {
            const { store, plan } = await regularPlannedStore();
            cdk.melt.mockRejectedValue(new Error('connection lost'));
            cdk.checkMeltQuote.mockReturnValue(new Promise(() => {}));
            jest.useFakeTimers();
            const onProgress = jest.fn();
            let done = false;
            const paying = store
                .payLnInvoiceFromEcash({ plan, onProgress })
                .then(() => (done = true));

            await jest.advanceTimersByTimeAsync(9_999);
            expect(done).toBe(false);

            await jest.advanceTimersByTimeAsync(1);
            await paying;

            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(store.payments!.map((p) => [p.status, p.mintUrl])).toEqual([
                ['IN_FLIGHT', A]
            ]);
            expect(pendingQuotes(store)).toEqual([`regular-${A}`]);
            const final = onProgress.mock.calls.at(-1)[0];
            expect(final.step).toBe(MultinutPaymentStep.FAILED);
            expect(final.mints[0].status).toBe(MintPaymentStatus.IN_FLIGHT);
        });
    });

    it.each([
        [
            'settled paid',
            'PAID',
            undefined,
            [['SUCCEEDED', A]],
            [],
            MintPaymentStatus.SUCCESS,
            MultinutPaymentStep.COMPLETE,
            undefined
        ],
        [
            'settled unpaid',
            'UNPAID',
            undefined,
            [],
            [],
            MintPaymentStatus.FAILED,
            MultinutPaymentStep.FAILED,
            'stores.CashuStore.errorPayingInvoice'
        ],
        [
            'found still in flight',
            'UNPAID',
            'saga-1',
            [['IN_FLIGHT', A]],
            [`regular-${A}`],
            MintPaymentStatus.IN_FLIGHT,
            MultinutPaymentStep.FAILED,
            'stores.CashuStore.paymentInFlight'
        ]
    ])(
        'reports a part reconcile %s while it was being checked as reconcile found it, with one entry',
        async (
            _label,
            state,
            usedBy,
            recorded,
            tracked,
            status,
            step,
            errorMsg
        ) => {
            const { store, plan } = await regularPlannedStore();
            cdk.melt.mockRejectedValue(new Error('connection lost'));
            // A reconcile pass resumes the melt saga at the same moment, so
            // CDK refuses the pay path's check
            cdk.checkMeltQuote
                .mockImplementationOnce(async () => {
                    await store.reconcilePendingMelts();
                    throw new Error('Concurrent update detected');
                })
                .mockResolvedValueOnce({
                    id: `regular-${A}`,
                    amount: 1000,
                    fee_reserve: 3,
                    state,
                    expiry: 9999999999,
                    payment_preimage: state === 'PAID' ? PREIMAGE : null,
                    used_by_operation: usedBy
                });
            const onProgress = jest.fn();

            await store.payLnInvoiceFromEcash({
                plan,
                onProgress
            });

            expect(cdk.checkMeltQuote).toHaveBeenCalledTimes(2);
            expect(pendingQuotes(store)).toEqual(tracked);
            expect(store.payments!.map((p) => [p.status, p.mintUrl])).toEqual(
                recorded
            );
            expect(store.paymentSuccess).toBe(state === 'PAID');
            if (errorMsg) {
                expect(store.paymentErrorMsg).toBe(errorMsg);
            } else {
                expect(store.paymentError).toBe(false);
                expect(store.paymentPreimage).toBe(PREIMAGE);
            }
            const final = onProgress.mock.calls.at(-1)[0];
            expect(final.step).toBe(step);
            expect(final.mints[0].status).toBe(status);
        }
    );

    it.each([
        ['paid', 'SUCCEEDED'],
        ['failed', 'FAILED']
    ])(
        'reports a part %s when its quote has a settled entry the melt is still tracked for',
        async (label, status) => {
            const { store, plan } = await regularPlannedStore();
            cdk.melt.mockRejectedValue(new Error('connection lost'));
            // A reconcile pass has stored the settled entry and is about to
            // untrack the melt when the pay path's check fails
            cdk.checkMeltQuote.mockImplementationOnce(async () => {
                await (store as any).recordSettledMelt(
                    store.pendingMelts[0],
                    PREIMAGE
                );
                store.payments![0].status = status;
                throw new Error('Concurrent update detected');
            });
            const onProgress = jest.fn();

            await store.payLnInvoiceFromEcash({
                plan,
                onProgress
            });

            const paid = label === 'paid';
            expect(store.paymentSuccess).toBe(paid);
            expect(store.payments!.map((p) => [p.status, p.mintUrl])).toEqual([
                [status, A]
            ]);
            const final = onProgress.mock.calls.at(-1)[0];
            if (paid) {
                expect(store.paymentError).toBe(false);
                expect(store.paymentPreimage).toBe(PREIMAGE);
                expect(store.pendingMelts).toEqual([]);
                expect(final.step).toBe(MultinutPaymentStep.COMPLETE);
                expect(final.mints[0].status).toBe(MintPaymentStatus.SUCCESS);
            } else {
                expect(store.paymentErrorMsg).toBe(
                    'stores.CashuStore.errorPayingInvoice'
                );
                expect(final.step).toBe(MultinutPaymentStep.FAILED);
                expect(final.mints[0].status).toBe(MintPaymentStatus.FAILED);
            }
        }
    );

    it.each([
        ['the in-flight entry', 'node1-cashu-payments', 0],
        ['the tracked melts after the melt', 'node1-cashu-pending-melts', 1]
    ])(
        'still reports a part in flight when writing %s fails',
        async (_label, failingKey, callsBeforeFailing) => {
            const { store, plan } = await regularPlannedStore();
            cdk.melt.mockRejectedValue(new Error('connection lost'));
            cdk.checkMeltQuote.mockResolvedValue(heldQuote(`regular-${A}`));
            let calls = 0;
            storage.setItem.mockImplementation(async (key: string) => {
                if (key === failingKey && calls++ >= callsBeforeFailing) {
                    throw new Error('keychain write failed');
                }
                return true;
            });
            const onProgress = jest.fn();

            await store.payLnInvoiceFromEcash({
                plan,
                onProgress
            });

            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.paymentInFlight'
            );
            expect(pendingQuotes(store)).toEqual([`regular-${A}`]);
            const final = onProgress.mock.calls.at(-1)[0];
            expect(final.step).toBe(MultinutPaymentStep.FAILED);
            expect(final.mints[0]).toMatchObject({
                status: MintPaymentStatus.IN_FLIGHT,
                error: 'stores.CashuStore.paymentInFlight'
            });
        }
    );

    it('turns a melt fee mismatch into a message naming the mint', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockImplementation(async (mintUrl: string) => {
            throw new Error(
                mintUrl === A
                    ? 'Not enough inputs provided for melt. Provided: 546, needed: 550'
                    : 'mint B refused'
            );
        });
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(store.paymentErrorMsg).toBe('stores.CashuStore.meltFeeMismatch');
        expect(localeString).toHaveBeenCalledWith(
            'stores.CashuStore.meltFeeMismatch',
            { mintName: 'Mint A', provided: '546', needed: '550' }
        );
        expect(
            onProgress.mock.calls.at(-1)[0].mints.map((m: any) => m.error)
        ).toEqual(['stores.CashuStore.meltFeeMismatch', 'mint B refused']);
    });

    it('refuses to melt when the plan does not cover the invoice', async () => {
        const store = newStore({
            balances: { [A]: 300, [C]: 200 },
            selected: [A, C]
        });
        mintApi({ [A]: () => ({ fee: 0 }), [C]: () => ({ fee: 0 }) });
        const plan = await store.getPayReq(INVOICE);
        expect(plan.meltQuotes).toHaveLength(2);
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(cdk.melt).not.toHaveBeenCalled();
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe('stores.CashuStore.notEnoughFunds');
        expect(onProgress).toHaveBeenCalledWith(
            expect.objectContaining({ step: MultinutPaymentStep.FAILED })
        );
    });

    it('refuses to melt a plan with no quotes and names the invoice mint if it was skipped', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 300 },
            selected: [A, B]
        });
        await store.payLnInvoiceFromEcash({
            plan: {
                ...emptyPlan,
                plannerSkips: [{ mintUrl: A, reason: 'selfSend' }]
            },
            amount: '1000'
        });

        expect(cdk.melt).not.toHaveBeenCalled();
        expect(store.paymentErrorMsg).toBe(
            'stores.CashuStore.notEnoughFundsSelfSend'
        );
        expect(localeString).toHaveBeenCalledWith(
            'stores.CashuStore.notEnoughFundsSelfSend',
            { mintName: 'Mint A' }
        );
    });

    it('does not set an error when a donation plan has no quotes', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 300 },
            selected: [A, B]
        });

        await store.payLnInvoiceFromEcash({
            plan: emptyPlan,
            amount: '1000',
            isDonationPayment: true
        });

        expect(cdk.melt).not.toHaveBeenCalled();
        expect(store.paymentError).toBeUndefined();
        expect(store.paymentErrorMsg).toBeUndefined();
    });

    it('leaves the payment result and loading alone when every part of a donation fails', async () => {
        const { store, plan } = await plannedStore();
        // the main payment already succeeded on this screen
        store.paymentSuccess = true;
        store.paymentError = false;
        store.paymentErrorMsg = '';
        store.loading = true;
        cdk.melt.mockRejectedValue(new Error('refused'));
        const onProgress = jest.fn();

        const result = await store.payLnInvoiceFromEcash({
            plan,
            isDonationPayment: true,
            onProgress
        });

        // MultimintPayment reads only the result: no payment means the
        // donation was not made
        expect(result).toBeUndefined();
        expect(store.paymentSuccess).toBe(true);
        expect(store.paymentError).toBe(false);
        expect(store.paymentErrorMsg).toBe('');
        expect(store.loading).toBe(true);
        expect(onProgress).toHaveBeenLastCalledWith(
            expect.objectContaining({ step: MultinutPaymentStep.FAILED })
        );
    });

    describe('a stale regular quote in a multi-mint plan', () => {
        const freshQuote = (overrides: Record<string, any> = {}) => ({
            id: 'fresh-regular-quote',
            amount: 1000,
            fee_reserve: 3,
            state: 'UNPAID',
            expiry: 9999999999,
            unit: 'sat',
            request: INVOICE,
            ...overrides
        });

        it('re-quotes an expired regular quote and melts the new one', async () => {
            const { store, plan } = await regularPlannedStore();
            const staleId = plan.meltQuotes[0].meltQuote.id;
            plan.meltQuotes[0].meltQuote.expiry = 1;

            cdk.createMeltQuote.mockImplementation(async () => freshQuote());
            cdk.melt.mockResolvedValue(paid(1000, 2));
            (cdk.getMintBalance as jest.Mock).mockResolvedValue(10000);

            await store.payLnInvoiceFromEcash({ amount: '1000', plan });

            // Re-quote requested with the plan's mint and invoice, no MPP options
            const createCalls = cdk.createMeltQuote.mock.calls;
            const lastCreateCall = createCalls[createCalls.length - 1];
            expect(lastCreateCall[0]).toBe(plan.meltQuotes[0].mintUrl);
            expect(lastCreateCall[1]).toBe(INVOICE);
            expect(lastCreateCall[2]).toBeUndefined();

            // The fresh quote id is what melted, not the stale one
            expect(cdk.melt).toHaveBeenCalledWith(
                plan.meltQuotes[0].mintUrl,
                'fresh-regular-quote'
            );
            expect(
                cdk.melt.mock.calls.some((call) => call[1] === staleId)
            ).toBe(false);
            expect(store.payments?.[0]?.meltResponse?.quote?.quote).toBe(
                'fresh-regular-quote'
            );
        });

        it('refuses when the fresh fee reserve no longer fits the balance', async () => {
            const { store, plan } = await regularPlannedStore();
            const reviewedFee = Number(
                plan.meltQuotes[0].meltQuote.fee_reserve
            );
            plan.meltQuotes[0].meltQuote.expiry = 1;

            // Same fee as reviewed, so the fee-increase refusal does not apply
            cdk.createMeltQuote.mockImplementation(async () =>
                freshQuote({ fee_reserve: reviewedFee })
            );
            // Balance dropped below amount + fee while the review was open
            (cdk.getMintBalance as jest.Mock).mockResolvedValue(500);

            await store.payLnInvoiceFromEcash({ amount: '1000', plan });

            expect(cdk.melt).not.toHaveBeenCalled();
            expect(store.payments ?? []).toHaveLength(0);
            expect(store.paymentError).toBe(true);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.notEnoughFunds'
            );
        });

        it('refuses when the re-quoted fee reserve is higher than the reviewed fee', async () => {
            const { store, plan } = await regularPlannedStore();
            plan.meltQuotes[0].meltQuote.expiry = 1;

            cdk.createMeltQuote.mockImplementation(async () =>
                freshQuote({ fee_reserve: 100 })
            );
            (cdk.getMintBalance as jest.Mock).mockResolvedValue(10000);

            await store.payLnInvoiceFromEcash({ amount: '1000', plan });

            expect(cdk.melt).not.toHaveBeenCalled();
            expect(store.payments ?? []).toHaveLength(0);
            expect(store.paymentError).toBe(true);
            expect(store.paymentErrorMsg).toBe(
                'stores.CashuStore.feeIncreased'
            );
        });
    });

    // Exits of payLnInvoiceFromEcash that a donation reaches when its
    // getPayReq failed: the plan holds the donation invoice, but no usable
    // amount or quote for it
    const failedQuotePlans = {
        // the donation invoice is not for a whole number of sats
        'stores.CashuStore.invalidMultimintPaymentAmount': async () => {
            const store = newStore({
                balances: { [A]: 600, [B]: 500 },
                selected: [A, B]
            });
            mintApi({});
            invoiceFor({ millisatoshis: '21500' });
            const plan = await store.getPayReq(INVOICE);
            expect(plan.error).toBe(
                'stores.CashuStore.invalidMultimintPaymentAmount'
            );
            return { store, plan };
        },
        // the only selected mint refused to quote the donation invoice
        'stores.CashuStore.noMeltQuoteAvailable': async () => {
            const store = newStore({
                balances: { [A]: 600, [B]: 500 },
                selected: [A]
            });
            cdk.createMeltQuote.mockRejectedValueOnce(new Error('mint down'));
            const plan = await store.getPayReq(INVOICE);
            expect(plan.error).toBe('mint down');
            expect(plan.meltQuote).toBeUndefined();
            return { store, plan };
        }
    };
    const failedQuoteExits = Object.keys(
        failedQuotePlans
    ) as (keyof typeof failedQuotePlans)[];

    it.each(failedQuoteExits)(
        'leaves the payment result and loading alone when a donation fails with %s',
        async (exit) => {
            const { store, plan } = await failedQuotePlans[exit]();
            // the main payment already succeeded on this screen
            store.paymentSuccess = true;
            store.paymentError = false;
            store.paymentErrorMsg = '';
            store.loading = true;

            const result = await store.payLnInvoiceFromEcash({
                plan,
                amount: '21',
                isDonationPayment: true
            });

            expect(result).toBeUndefined();
            expect(cdk.melt).not.toHaveBeenCalled();
            expect(store.paymentSuccess).toBe(true);
            expect(store.paymentError).toBe(false);
            expect(store.paymentErrorMsg).toBe('');
            expect(store.loading).toBe(true);
        }
    );

    it.each(failedQuoteExits)(
        'sets the payment error and leaves loading alone when a payment fails with %s',
        async (exit) => {
            const { store, plan } = await failedQuotePlans[exit]();
            // set by a mint or token operation, not by the payment
            store.loading = true;

            const result = await store.payLnInvoiceFromEcash({
                plan,
                amount: '21'
            });

            expect(result).toBeUndefined();
            expect(cdk.melt).not.toHaveBeenCalled();
            expect(store.paymentError).toBe(true);
            expect(store.paymentErrorMsg).toBe(exit);
            expect(store.loading).toBe(true);
        }
    );

    // An absent state is ambiguous, so it must not be reported as paid
    it('does not treat a part with no melt state as paid', async () => {
        const { store, plan } = await plannedStore();
        cdk.melt.mockResolvedValue({ amount: 0, fee_paid: 0 });

        await store.payLnInvoiceFromEcash({ plan });

        expect(store.paymentSuccess).toBe(false);
        expect(store.paymentError).toBe(true);
        // nor as failed: the mint may still pay it
        expect(store.payments!.every((p) => p.isInTransit)).toBe(true);
        expect(pendingQuotes(store)).toEqual([`cdk-mpp-${A}`, `cdk-mpp-${B}`]);
    });

    it('records each MPP part with the quote CDK created for it', async () => {
        const { store, plan } = await plannedStore();
        cdk.createMeltQuote.mockImplementation(
            async (mintUrl: string, _r: string, options: any) => ({
                id: `paid-${mintUrl}`,
                amount: options.mpp.amount / 1000,
                fee_reserve: mintUrl === A ? 3 : 0,
                state: 'UNPAID',
                expiry: 1234567890,
                unit: 'sat',
                request: INVOICE
            })
        );
        cdk.melt.mockImplementation(async (mintUrl: string) =>
            paid(mintUrl === A ? 546 : 454, 0)
        );

        await store.payLnInvoiceFromEcash({ plan });

        // The planner's probe quote was never paid, so it is not recorded.
        // The planner quoted fee 1 and expiry 9999999999 for both parts, so
        // a falsy fallback would record B's fee reserve as 1.
        expect(plan.meltQuotes[0].meltQuote).toMatchObject({
            quote: `mpp-${A}-546`
        });
        expect(
            store.payments!.map((p) => ({
                quote: p.meltResponse.quote!.quote,
                fee_reserve: p.meltResponse.quote!.fee_reserve,
                expiry: p.meltResponse.quote!.expiry
            }))
        ).toEqual([
            { quote: `paid-${A}`, fee_reserve: 3, expiry: 1234567890 },
            { quote: `paid-${B}`, fee_reserve: 0, expiry: 1234567890 }
        ]);
    });

    it('refuses to melt an MPP part whose CDK quote is not for its share', async () => {
        const { store, plan } = await plannedStore();
        const mppQuote = cdk.createMeltQuote.getMockImplementation()!;
        // A quote for the whole invoice would pay all of it from mint A
        cdk.createMeltQuote.mockImplementation(
            async (mintUrl: string, request: string, options: any) =>
                mintUrl === A
                    ? {
                          ...(await mppQuote(mintUrl, request, options)),
                          amount: 1000
                      }
                    : mppQuote(mintUrl, request, options)
        );
        cdk.melt.mockResolvedValue(paid(454, 0));
        const onProgress = jest.fn();

        await store.payLnInvoiceFromEcash({
            plan,
            onProgress
        });

        expect(cdk.melt).not.toHaveBeenCalledWith(A, expect.anything());
        expect(cdk.melt).toHaveBeenCalledWith(B, `cdk-mpp-${B}`);
        expect(
            onProgress.mock.calls.at(-1)[0].mints.map((m: any) => m.status)
        ).toEqual([MintPaymentStatus.FAILED, MintPaymentStatus.SUCCESS]);
    });
});

describe('CashuStore multi-mint selection', () => {
    it('dedupes and persists the selection, promoting a lone mint to the receive mint', async () => {
        const store = newStore({
            balances: { [A]: 1, [B]: 1 },
            selected: []
        });

        await store.setMultiMintSelectedUrls([B, B]);

        expect(store.multiMintSelectedUrls).toEqual([B]);
        expect(store.selectedMintUrl).toBe(B);
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-multiMintSelectedUrls',
            JSON.stringify([B])
        );
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-selectedMintUrl',
            B
        );

        storage.setItem.mockClear();
        await store.setMultiMintSelectedUrls([A, B]);
        expect(store.multiMintSelectedUrls).toEqual([A, B]);
        // two mints selected: the receive mint is left alone
        expect(store.selectedMintUrl).toBe(B);
        expect(storage.setItem).toHaveBeenCalledTimes(1);
    });

    it('toggles mints in and out but never deselects the last one', async () => {
        const store = newStore({
            balances: { [A]: 1, [B]: 1 },
            selected: [A]
        });

        await store.toggleMultiMintSelection(B);
        expect(store.multiMintSelectedUrls).toEqual([A, B]);

        await store.toggleMultiMintSelection(A);
        expect(store.multiMintSelectedUrls).toEqual([B]);

        storage.setItem.mockClear();
        await store.toggleMultiMintSelection(B);
        expect(store.multiMintSelectedUrls).toEqual([B]);
        expect(storage.setItem).not.toHaveBeenCalled();
    });

    it('describes the mints of the quotes it is given, or the selection when there are none', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500, [C]: 50 },
            selected: [`${A}/`, B]
        });

        expect(
            store
                .getMultimintInfo()
                .map((m) => [m.mintUrl, m.balance, m.selected])
        ).toEqual([
            [A, 600, true],
            [B, 500, true]
        ]);
        expect(store.getMultimintInfo([])).toEqual(store.getMultimintInfo());

        expect(store.getMultimintInfo([{ mintUrl: C }])).toEqual([
            {
                mintUrl: C,
                mintName: 'Mint C',
                balance: 50,
                selected: false,
                status: MintPaymentStatus.IDLE,
                allocatedAmount: 0
            }
        ]);
    });

    it('lists the mints of the plan it is given, not those of a plan quoted since', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        mintApi({
            [A]: () => ({ fee: 1 }),
            [B]: () => ({ fee: 1 })
        });
        const split = await store.getPayReq(INVOICE);
        // B now covers the invoice alone
        store.mintBalances = { [A]: 500, [B]: 5000 };
        cdk.getBalances.mockResolvedValue({ [A]: 500, [B]: 5000 });
        const single = await store.getPayReq(INVOICE);

        expect(
            store.getMultimintInfo(split.meltQuotes).map((m) => m.mintUrl)
        ).toEqual([A, B]);
        expect(
            store.getMultimintInfo(single.meltQuotes).map((m) => m.mintUrl)
        ).toEqual([B]);
    });

    it('replaces per-mint balances on sync, dropping mints CDK no longer reports', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        cdk.getBalances.mockResolvedValue({ [A]: 650 });
        cdk.getTotalBalance.mockResolvedValue(650);

        await store.syncCDKBalances();

        expect(store.mintBalances).toEqual({ [A]: 650 });
        expect(store.totalBalanceSats).toBe(650);
    });

    it('keeps the old balances when the sync fails', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        cdk.getBalances.mockRejectedValue(new Error('db locked'));

        await store.syncCDKBalances();

        expect(store.mintBalances).toEqual({ [A]: 600, [B]: 500 });
    });
});

describe('CashuStore removeMint with several mints', () => {
    it('drops the mint from every selection and moves the receive mint', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500, [C]: 50 },
            selected: [`${A}/`, B, C]
        });
        store.selectedMintUrls = [A, C];
        cdk.removeMint.mockResolvedValue(undefined);
        cdk.getMintUrls.mockResolvedValue([B, C]);

        await store.removeMint(A);

        expect(cdk.removeMint).toHaveBeenCalledWith(A);
        expect(store.mintUrls).toEqual([B, C]);
        expect(store.cashuWallets[A]).toBeUndefined();
        expect(store.selectedMintUrl).toBe(B);
        expect(store.selectedMintUrls).toEqual([C]);
        // the selection held A with a trailing slash; it is still removed
        expect(store.multiMintSelectedUrls).toEqual([B, C]);
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-multiMintSelectedUrls',
            JSON.stringify([B, C])
        );
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-selectedMintUrls',
            JSON.stringify([C])
        );
        expect(storage.setItem).toHaveBeenCalledWith(
            'node1-cashu-selectedMintUrl',
            B
        );
        expect(storage.removeItem).toHaveBeenCalledWith(`node1==${A}-proofs`);
        expect(store.loading).toBe(false);
    });

    it('re-adds a removed mint to CDK before using it again', async () => {
        const store = newStore({
            balances: { [A]: 2000, [B]: 0 },
            selected: [A, B]
        });
        mintApi({});
        await store.getPayReq(INVOICE);
        expect(cdk.addMint).toHaveBeenCalledTimes(1);

        cdk.removeMint.mockResolvedValue(undefined);
        cdk.getMintUrls.mockResolvedValue([B]);
        await store.removeMint(A);

        cdk.addMint.mockClear();
        store.multiMintSelectedUrls = [A, B];
        store.mintUrls = [A, B];
        store.selectedMintUrl = B;
        await store.getPayReq(INVOICE);

        expect(cdk.addMint).toHaveBeenCalledWith(A);
    });

    it('leaves every selection alone when CDK refuses the removal', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        cdk.removeMint.mockRejectedValue(new Error('mint has pending proofs'));

        await expect(store.removeMint(A)).rejects.toThrow(
            'mint has pending proofs'
        );

        expect(store.mintUrls).toEqual([A, B]);
        expect(store.multiMintSelectedUrls).toEqual([A, B]);
        expect(store.selectedMintUrl).toBe(A);
        expect(store.loading).toBe(false);
        expect(storage.setItem).not.toHaveBeenCalled();
    });
});

describe('CashuStore plan mintBalance and amount', () => {
    const singleMintStore = () =>
        newStore({
            balances: { [A]: 1200 },
            selected: [A],
            enableMultiMint: false
        });

    it('sets the mint balance and the quote amount for a single mint', async () => {
        const store = singleMintStore();

        const plan = await store.getPayReq(INVOICE);

        // the quote is 1000 + 3 fee reserve
        expect(cdk.createMeltQuote).toHaveBeenCalledWith(A, INVOICE, undefined);
        expect(plan.error).toBeUndefined();
        expect(plan.mintBalance).toBe(1200);
        expect(plan.amount).toBe(1000);
    });

    it('sets the balance of both mints and the invoice amount when the invoice is split across two mints', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        mintApi({
            [A]: () => ({ fee: 1 }),
            [B]: () => ({ fee: 1 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(planOf(plan).map(({ mintUrl }) => mintUrl)).toEqual([A, B]);
        expect(plan.error).toBeUndefined();
        expect(plan.mintBalance).toBe(1100);
        expect(plan.amount).toBe(1000);
    });

    it('counts the funded mints the planner stopped before', async () => {
        invoiceFor({ num_satoshis: '75' });
        const store = newStore({
            balances: { [A]: 89, [B]: 50 },
            selected: [A, B]
        });
        mintApi({
            [A]: () => ({ fee: 2 }),
            [B]: () => ({ fee: 2 })
        });

        const plan = await store.getPayReq(INVOICE);

        // A alone covers the invoice, so B is never probed
        expect(planOf(plan).map(({ mintUrl }) => mintUrl)).toEqual([A]);
        expect(plan.mintBalance).toBe(139);
        expect(plan.amount).toBe(75);
    });

    it('leaves out a funded mint without MPP that is not in the plan', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500, [C]: 300 },
            selected: [A, B, C],
            mpp: [A, B]
        });
        mintApi({
            [A]: () => ({ fee: 1 }),
            [B]: () => ({ fee: 1 })
        });

        const plan = await store.getPayReq(INVOICE);

        expect(planOf(plan).map(({ mintUrl }) => mintUrl)).toEqual([A, B]);
        expect(plan.mintBalance).toBe(1100);
    });

    it('counts a mint without MPP when the planner falls back to a regular melt on it', async () => {
        const store = newStore({
            balances: { [A]: 2000, [B]: 50 },
            selected: [A, B],
            mpp: [B]
        });
        mintApi({
            [B]: () => ({ fee: 1 })
        });

        const plan = await store.getPayReq(INVOICE);

        // B can't cover 1000 over MPP, so A pays the invoice alone
        expect(planOf(plan)).toEqual([
            { mintUrl: A, amount: 1000, fee: 3, regular: true }
        ]);
        expect(plan.error).toBeUndefined();
        expect(plan.mintBalance).toBe(2050);
        expect(plan.amount).toBe(1000);
    });

    it('leaves both at 0 for an expired invoice, and the earlier plan keeps its own', async () => {
        const store = singleMintStore();
        const good = await store.getPayReq(INVOICE);

        invoiceFor({
            num_satoshis: '1000',
            timestamp: Math.floor(Date.now() / 1000) - 7200
        });
        cdk.createMeltQuote.mockClear();
        const expired = await store.getPayReq(INVOICE);

        // an expired invoice returns before any melt quote is requested
        expect(cdk.createMeltQuote).not.toHaveBeenCalled();
        expect(expired.mintBalance).toBe(0);
        expect(expired.amount).toBe(0);
        expect(expired.meltQuote).toBeUndefined();
        expect(good.mintBalance).toBe(1200);
        expect(good.amount).toBe(1000);
        expect(good.meltQuote?.quote).toBe(`regular-${A}`);
    });

    it('leaves both at 0 and sets the error when the melt quote request fails, and the earlier plan keeps its own', async () => {
        const store = singleMintStore();
        const good = await store.getPayReq(INVOICE);

        cdk.createMeltQuote.mockRejectedValueOnce(new Error('mint offline'));
        const failed = await store.getPayReq(INVOICE);

        expect(failed.error).toBe('mint offline');
        expect(failed.mintBalance).toBe(0);
        expect(failed.amount).toBe(0);
        expect(failed.meltQuote).toBeUndefined();
        expect(failed.meltQuotes).toEqual([]);
        expect(good.error).toBeUndefined();
        expect(good.mintBalance).toBe(1200);
        expect(good.amount).toBe(1000);
    });
});

// A plan is paid with the mint and the mode it was quoted with: the quote
// ids only exist at the mints that issued them, and the mint selection can
// change between the quote and the payment (an NWC request, a review left
// open)
describe('CashuStore plan mint and mode', () => {
    const paidMelt = () => ({
        state: 'PAID',
        preimage: PREIMAGE,
        amount: 1000,
        fee_paid: 1,
        change: []
    });

    const singleMintPlan = async () => {
        const store = newStore({
            balances: { [A]: 1200, [B]: 1200 },
            selected: [A],
            enableMultiMint: false
        });
        const plan = await store.getPayReq(INVOICE);
        expect(plan.error).toBeUndefined();
        cdk.getMintBalance.mockResolvedValue(1200);
        cdk.melt.mockResolvedValue(paidMelt());
        return { store, plan };
    };

    it('records the quoting mint of a single-mint plan', async () => {
        const { plan } = await singleMintPlan();

        expect(plan.multiMint).toBe(false);
        expect(plan.mintUrl).toBe(A);
        expect(plan.meltQuote?.quote).toBe(`regular-${A}`);
    });

    it('records the one mint selected for multi-mint as the quoting mint', async () => {
        const store = newStore({
            balances: { [A]: 1200, [B]: 1200 },
            selected: [B]
        });

        const plan = await store.getPayReq(INVOICE);

        expect(cdk.createMeltQuote).toHaveBeenCalledWith(B, INVOICE, undefined);
        expect(plan.multiMint).toBe(false);
        expect(plan.mintUrl).toBe(B);
    });

    it('records a multi-mint plan as one, with no single quoting mint', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        mintApi({ [A]: () => ({ fee: 1 }), [B]: () => ({ fee: 1 }) });

        const plan = await store.getPayReq(INVOICE);

        expect(plan.multiMint).toBe(true);
        expect(plan.mintUrl).toBeUndefined();
    });

    it('records no quoting mint when the mint refused to quote', async () => {
        const store = newStore({
            balances: { [A]: 1200 },
            selected: [A],
            enableMultiMint: false
        });
        cdk.createMeltQuote.mockRejectedValueOnce(new Error('mint down'));

        const plan = await store.getPayReq(INVOICE);

        expect(plan.meltQuote).toBeUndefined();
        expect(plan.mintUrl).toBeUndefined();
    });

    it('melts at the quoting mint after another mint is selected', async () => {
        const { store, plan } = await singleMintPlan();
        store.selectedMintUrl = B;

        await store.payLnInvoiceFromEcash({ plan });

        expect(cdk.getMintBalance).toHaveBeenCalledWith(A);
        expect(cdk.getMintBalance).not.toHaveBeenCalledWith(B);
        expect(cdk.melt).toHaveBeenCalledTimes(1);
        expect(cdk.melt).toHaveBeenCalledWith(A, `regular-${A}`);
        expect(store.paymentSuccess).toBe(true);
    });

    it('pays a single-mint plan with its quote after multi-mint is turned on', async () => {
        const { store, plan } = await singleMintPlan();
        (store as any).settingsStore.settings.ecash.enableMultiMint = true;
        store.multiMintSelectedUrls = [A, B];

        await store.payLnInvoiceFromEcash({ plan });

        expect(cdk.melt).toHaveBeenCalledTimes(1);
        expect(cdk.melt).toHaveBeenCalledWith(A, `regular-${A}`);
        expect(cdk.meltPartial).not.toHaveBeenCalled();
        expect(store.paymentError).toBe(false);
        expect(store.paymentSuccess).toBe(true);
    });

    it('pays a multi-mint plan with its quotes after multi-mint is turned off', async () => {
        const store = newStore({
            balances: { [A]: 600, [B]: 500 },
            selected: [A, B]
        });
        mintApi({ [A]: () => ({ fee: 1 }), [B]: () => ({ fee: 1 }) });
        const plan = await store.getPayReq(INVOICE);
        expect(plan.error).toBeUndefined();
        cdk.melt.mockImplementation(async (mintUrl: string) => ({
            state: 'PAID',
            preimage: mintUrl === A ? PREIMAGE : '',
            amount: mintUrl === A ? 546 : 454,
            fee_paid: 1,
            change: []
        }));
        (store as any).settingsStore.settings.ecash.enableMultiMint = false;

        await store.payLnInvoiceFromEcash({ plan });

        expect(cdk.melt).toHaveBeenCalledWith(A, `cdk-mpp-${A}`);
        expect(cdk.melt).toHaveBeenCalledWith(B, `cdk-mpp-${B}`);
        expect(cdk.getMintBalance).not.toHaveBeenCalled();
        expect(store.paymentError).toBe(false);
        expect(store.paymentSuccess).toBe(true);
    });

    it('refuses a single-mint quote without its quoting mint', async () => {
        const { store, plan } = await singleMintPlan();

        const result = await store.payLnInvoiceFromEcash({
            plan: { ...plan, mintUrl: undefined }
        });

        expect(result).toBeUndefined();
        expect(cdk.getMintBalance).not.toHaveBeenCalled();
        expect(cdk.melt).not.toHaveBeenCalled();
        expect(store.paymentError).toBe(true);
        expect(store.paymentErrorMsg).toBe(
            'stores.CashuStore.noMeltQuoteAvailable'
        );
    });
});
