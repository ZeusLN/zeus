// Import-time scaffolding for the native modules LND.ts pulls in, copied
// from LND.test.ts. settingsStore is mutable so the URL-dependent flags can
// be exercised.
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

import LndHub from './LndHub';
import { LNURLAUTH_CANONICAL_PHRASE } from '../utils/LnurlAuthUtils';
import Payment from '../models/Payment';
import { settingsStore } from '../stores/Stores';
import { isInvoiceNotFoundError } from '../utils/PaymentLookupUtils';

describe('LndHub requests', () => {
    let lndHub: LndHub;
    let restReq: jest.SpyInstance;

    // REST fields left on an lndhub config, e.g. by switching the
    // implementation dropdown from LND (REST) to LndHub
    const staleRestFields = {
        host: 'https://node.example.com',
        port: '8080',
        macaroonHex: 'deadbeef'
    };

    const setStore = (fields: any) => {
        Object.keys(settingsStore).forEach(
            (key) => delete (settingsStore as any)[key]
        );
        Object.assign(settingsStore, {
            lndhubUrl: 'https://lndhub.example.com/lndhub/ext/',
            certVerification: true,
            enableTor: false,
            ...fields
        });
    };

    beforeEach(() => {
        lndHub = new LndHub();
        restReq = jest
            .spyOn(lndHub, 'restReq')
            .mockResolvedValue({ BTC: { AvailableBalance: 0 } });
    });

    it('sends requests to lndhubUrl with the session token', async () => {
        setStore({ ...staleRestFields, accessToken: 'token' });

        await lndHub.getLightningBalance();

        const [headers, url, method, data, certVerification, useTor] =
            restReq.mock.calls[0];
        expect(url).toBe('https://lndhub.example.com/lndhub/ext/balance');
        expect(headers.Authorization).toBe('Bearer token');
        expect(method).toBe('get');
        expect(data).toBeNull();
        expect(certVerification).toBe(true);
        expect(useTor).toBe(false);
    });

    it('does not send the LND macaroon on login', async () => {
        // The dropdown cleared host but kept port and macaroonHex, which
        // sent the macaroon as Bearer to <lndhubUrl>:8080/auth
        setStore({ port: '8080', macaroonHex: 'deadbeef', accessToken: '' });
        restReq.mockResolvedValue({ access_token: 'at', refresh_token: 'rt' });

        await lndHub.login({ login: 'alice', password: 'secret' });

        const [headers, url, method, data] = restReq.mock.calls[0];
        expect(url).toBe(
            'https://lndhub.example.com/lndhub/ext/auth?type=auth'
        );
        expect(headers.Authorization).toBeUndefined();
        expect(method).toBe('post');
        expect(data).toEqual({ login: 'alice', password: 'secret' });
    });

    it('appends query params', async () => {
        setStore({ accessToken: 'token' });

        await lndHub.getRequest('/route', { a: 1, b: 'two' });

        expect(restReq.mock.calls[0][1]).toBe(
            'https://lndhub.example.com/lndhub/ext/route?a=1&b=two'
        );
    });
});

describe('LndHub.getPayments', () => {
    // /gettxs rows as BlueWallet's LndHub lists them: a settled payment,
    // and a payment whose HTLC is still outstanding (no preimage, memo
    // 'Payment in transition', value and fee including the fee reserve)
    const settled = {
        type: 'paid_invoice',
        payment_preimage: '11'.repeat(32),
        fee: 0,
        value: 10000,
        timestamp: 1790000000,
        memo: 'order 1'
    };
    const held = {
        type: 'paid_invoice',
        fee: 250,
        value: 25250,
        timestamp: 1790000060,
        memo: 'Payment in transition'
    };

    let hub: LndHub;

    beforeEach(() => {
        hub = new LndHub();
    });

    const listPayments = async (rows: any) => {
        jest.spyOn(hub, 'getRequest').mockResolvedValue(rows);
        const { payments } = await hub.getPayments();
        return payments;
    };

    it('marks a payment the hub lists as in transition as in flight', async () => {
        const payments = await listPayments([settled, held]);

        expect(payments).toEqual([settled, { ...held, status: 'IN_FLIGHT' }]);

        const [settledPayment, heldPayment] = payments.map(
            (p: any) => new Payment(p)
        );
        expect(heldPayment.isInTransit).toBe(true);
        expect(heldPayment.isFailed).toBe(false);
        expect(settledPayment.isInTransit).toBe(false);
        expect(settledPayment.isFailed).toBe(false);
    });

    it('leaves a settled payment with the same memo as sent', async () => {
        const sameMemo = { ...settled, memo: 'Payment in transition' };

        const payments = await listPayments([sameMemo]);

        expect(payments).toEqual([sameMemo]);
        const payment = new Payment(payments[0]);
        expect(payment.isInTransit).toBe(false);
        expect(payment.isFailed).toBe(false);
    });

    it('leaves rows without a preimage and without the in-transition memo unchanged', async () => {
        const otherMemo = { ...held, memo: 'order 2' };
        const onchain = {
            type: 'bitcoind_tx',
            category: 'receive',
            amount: 0.001,
            confirmations: 3,
            address: 'bc1qexample',
            time: 1790000120
        };

        const payments = await listPayments([otherMemo, onchain]);

        expect(payments).toEqual([otherMemo, onchain]);
        for (const row of payments) {
            expect(new Payment(row).isInTransit).toBe(false);
        }
    });

    it('passes a non-array response through', async () => {
        const payments = await listPayments(undefined);

        expect(payments).toBeUndefined();
    });
});

describe('LndHub.watchInvoicePaid', () => {
    const invoice = (r_hash: string, ispaid: boolean, amt: number) => ({
        r_hash,
        ispaid,
        amt,
        payment_request: `lnbc1${r_hash}`,
        r_preimage: `preimage-${r_hash}`
    });

    let hub: LndHub;
    let getInvoices: jest.SpyInstance;

    beforeEach(() => {
        jest.useFakeTimers();
        hub = new LndHub();
        getInvoices = jest.spyOn(hub, 'getInvoices');
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    const tick = async () => {
        jest.advanceTimersByTime(5000);
        await Promise.resolve();
        await Promise.resolve();
    };

    it('fires once the watched invoice is paid', async () => {
        getInvoices.mockResolvedValue({
            invoices: [
                invoice('other', true, 100),
                invoice('watched', true, 900)
            ]
        });
        const onPaid = jest.fn();
        hub.watchInvoicePaid({ rHash: 'watched' }, onPaid);

        await tick();

        expect(onPaid).toHaveBeenCalledTimes(1);
        expect(onPaid).toHaveBeenCalledWith({
            amountSat: 900,
            tx: 'lnbc1watched',
            preimage: 'preimage-watched'
        });
    });

    it('does not fire while the watched invoice is unpaid', async () => {
        getInvoices.mockResolvedValue({
            invoices: [
                invoice('other', true, 100),
                invoice('watched', false, 900)
            ]
        });
        const onPaid = jest.fn();
        hub.watchInvoicePaid({ rHash: 'watched' }, onPaid);

        await tick();

        expect(onPaid).not.toHaveBeenCalled();
    });

    it('keeps polling after a failed request', async () => {
        getInvoices
            .mockRejectedValueOnce(new Error('unreachable'))
            .mockResolvedValueOnce({
                invoices: [invoice('watched', true, 900)]
            });
        const onPaid = jest.fn();
        hub.watchInvoicePaid({ rHash: 'watched' }, onPaid);

        await tick();
        await tick();

        expect(onPaid).toHaveBeenCalledTimes(1);
    });

    it('stops polling once unsubscribed', async () => {
        getInvoices.mockResolvedValue({ invoices: [] });
        const unsubscribe = hub.watchInvoicePaid(
            { rHash: 'watched' },
            jest.fn()
        );

        await tick();
        unsubscribe();
        await tick();

        expect(getInvoices).toHaveBeenCalledTimes(1);
    });
});

const store = settingsStore as any;

// Golden values for every supports* flag LndHub exposes, whether it
// overrides the flag or inherits it from LND. Values are for a generic
// LndHub URL; the URL-dependent flags are covered separately below.
const EXPECTED_FLAGS: { [flag: string]: boolean } = {
    supportsPeers: false,
    supportsMessageSigning: false,
    supportsMessageVerification: false,
    supportsLnurlAuth: true,
    supportsOnchainBalance: false,
    supportsUnconfirmedTransactionOrigin: false,
    supportsOnchainSends: false,
    supportsOnchainReceiving: true,
    supportsLightningSends: true,
    supportsWatchtowerClient: false,
    supportsKeysend: false,
    supportsPaymentLookup: false,
    supportsChannelManagement: false,
    supportsCircularRebalancing: false,
    supportsForceClose: false,
    supportsPendingChannels: false,
    supportsClosedChannels: false,
    supportsMPP: false,
    supportsAMP: false,
    supportsCoinControl: false,
    supportsChannelCoinControl: false,
    supportsHopPicking: false,
    supportsAccounts: false,
    supportsAccountImportRescan: false,
    supportsRouting: false,
    supportsNodeInfo: false,
    supportsWithdrawalRequests: false,
    supportsAddressTypeSelection: false,
    supportsNestedSegWit: false,
    supportsTaproot: false,
    supportsBumpFee: false,
    supportsOnchainSendFeeRate: false,
    supportsChannelOpenFeeRate: false,
    supportsChannelOpenMinConfs: false,
    supportsFlowLSP: false,
    supportsNetworkInfo: false,
    supportsSimpleTaprootChannels: false,
    supportsCustomPreimages: false,
    supportsDescriptionHashInvoices: false,
    supportsDescriptionHashOnlyInvoices: false,
    supportsSweep: false,
    supportsOnchainSendMax: false,
    supportsChannelMemo: false,
    supportsOnchainBatching: false,
    supportsChannelBatching: false,
    supportsChannelFundMax: false,
    supportsLSPScustomMessage: false,
    supportsLSPS1rest: false,
    supportsOffers: false,
    supportsListingOffers: false,
    supportsBolt12Address: false,
    supportsBolt11BlindedRoutes: false,
    supportsAddressesWithDerivationPaths: false,
    supportsCustomFeeLimit: false,
    supportsForwardingHistory: false,
    supportInboundFees: false,
    supportsDevTools: true,
    supportsCashuWallet: false,
    supportsAddressMessageSigning: false,
    supportsSettingInvoiceExpiration: false,
    supportsNostrWalletConnectService: true,
    supportsActivityPaging: false,
    supportsActivityDateFilter: false
};

// `supports` itself is LND's version-gate helper, not a flag
const flagNames = (backend: any) =>
    Object.keys(backend)
        .filter((key) => /^supports?[A-Z]/.test(key))
        .sort();

describe('LndHub capability flags', () => {
    let lndHub: any;

    beforeEach(() => {
        store.lndhubUrl = 'https://lndhub.example.com';
        store.username = 'user';
        lndHub = new LndHub();
    });

    it('lists every flag it exposes in the golden table', () => {
        // A flag added to LND is inherited silently; this fails until the
        // new flag is given an explicit LndHub value here
        expect(flagNames(lndHub)).toEqual(Object.keys(EXPECTED_FLAGS).sort());
    });

    it.each(Object.entries(EXPECTED_FLAGS))('%s() is %s', (flag, expected) => {
        expect(lndHub[flag]()).toBe(expected);
    });

    describe('invariants', () => {
        it('disables channel-open options when channel management is off', () => {
            expect(lndHub.supportsChannelManagement()).toBe(false);
            expect(lndHub.supportsChannelFundMax()).toBe(false);
            expect(lndHub.supportsChannelBatching()).toBe(false);
        });

        it('disables address signing when message signing is off', () => {
            expect(lndHub.supportsMessageSigning()).toBe(false);
            expect(lndHub.supportsAddressMessageSigning()).toBe(false);
        });
    });

    describe('URL-dependent flags', () => {
        it.each([
            'https://ln.getalby.com',
            'https://getalby.com/lndhub',
            'https://lntxbot.com',
            'https://btcpay.example.com/plugins/lnbank/api/lndhub',
            'https://lnbits.example.com/lndhub/ext/'
        ])('disables onchain receiving for %s', (url) => {
            store.lndhubUrl = url;
            expect(lndHub.supportsOnchainReceiving()).toBe(false);
        });

        it('disables lightning sends for LNbits invoice-only credentials', () => {
            store.lndhubUrl = 'https://lnbits.example.com/lndhub/ext/';
            store.username = 'invoice';
            expect(lndHub.supportsLightningSends()).toBe(false);
        });

        it('allows lightning sends for LNbits admin credentials', () => {
            store.lndhubUrl = 'https://lnbits.example.com/lndhub/ext/';
            store.username = 'admin';
            expect(lndHub.supportsLightningSends()).toBe(true);
        });
    });
});

// LndHub has no node key, so lnurlAuth derives one from the account
// credentials. Strings become bytes with Base64Utils.stringToUint8Array (one
// byte per code point, the low byte of its first UTF-16 unit), not UTF-8, so
// non-ASCII passwords are pinned too: changing the encoding would change
// those users' LNURL-auth identities. Expected values computed with Node's
// crypto and @noble/curves.
describe('LndHub.lnurlAuth', () => {
    const setCredentials = (fields: any) => {
        Object.keys(settingsStore).forEach(
            (key) => delete (settingsStore as any)[key]
        );
        Object.assign(settingsStore, fields);
    };

    const hashingKeyHex = async () => {
        const { signature } = await new LndHub().lnurlAuth(
            LNURLAUTH_CANONICAL_PHRASE
        );
        return Buffer.from(signature).toString('hex');
    };

    it.each([
        [
            'an ASCII password',
            'hunter2',
            '5fbf62e4cc87325806d9991ec117b613b3ed677b9b88bb327bd19a4af2f63a4f'
        ],
        [
            'a non-ASCII password',
            'pässwörd₿😀',
            'c222097aec5d0bda2e2befde259f1ef90747434c59974d254fbcfdd237a60693'
        ]
    ])(
        'derives the Alby hashing key for %s',
        async (_name, password, expected) => {
            setCredentials({
                settings: { lndHubLnAuthMode: 'Alby' },
                username: 'alice',
                password
            });
            expect(await hashingKeyHex()).toBe(expected);
        }
    );

    it('uses Alby mode by default', async () => {
        setCredentials({
            settings: {},
            username: 'alice',
            password: 'hunter2'
        });
        expect(await hashingKeyHex()).toBe(
            '5fbf62e4cc87325806d9991ec117b613b3ed677b9b88bb327bd19a4af2f63a4f'
        );
    });

    it('uses the credential bytes as the BlueWallet hashing key', async () => {
        setCredentials({
            settings: { lndHubLnAuthMode: 'BlueWallet' },
            username: 'alice',
            password: 'pässwörd₿😀'
        });
        // lndhub://alice:pässwörd₿😀 with ä, ö, ₿ and 😀 reduced to e4, f6, bf, 3d
        expect(await hashingKeyHex()).toBe(
            '6c6e646875623a2f2f616c6963653a70e4737377f67264bf3d'
        );
    });
});

describe('LndHub.login', () => {
    let lndHub: LndHub;

    const loginWith = (response: any) => {
        lndHub = new LndHub();
        jest.spyOn(lndHub, 'restReq').mockResolvedValue(response);
        return lndHub.login({ login: 'alice', password: 'secret' });
    };

    beforeEach(() => {
        Object.assign(settingsStore, {
            lndhubUrl: 'https://lndhub.example.com',
            accessToken: ''
        });
    });

    it('resolves with the tokens', async () => {
        await expect(
            loginWith({ access_token: 'at', refresh_token: 'rt' })
        ).resolves.toEqual({ access_token: 'at', refresh_token: 'rt' });
    });

    // BlueWallet LndHub sends this body with HTTP 200
    it('rejects a bad auth body with the body as the message', async () => {
        const body = { error: true, code: 1, message: 'bad auth' };

        const error = await loginWith(body).catch((e: Error) => e);

        expect(error).toBeInstanceOf(Error);
        expect(error.message).toBe(JSON.stringify(body));
        // SettingsStore.login matches on this to show lndhubLoginError
        expect(error.message).toContain('"bad auth"');
    });

    it('rejects an error body even when it has a token', async () => {
        await expect(
            loginWith({ error: true, access_token: 'at' })
        ).rejects.toThrow('"error":true');
    });

    it.each([
        ['without access_token', { refresh_token: 'rt' }],
        ['with an empty access_token', { access_token: '' }],
        ['empty', {}],
        ['undefined', undefined]
    ])('rejects a response %s', async (_label, response) => {
        await expect(loginWith(response)).rejects.toThrow(Error);
    });
});

describe('LndHub.lookupInvoice', () => {
    // LNbits returns the newest 20 invoices of /getuserinvoices unless asked
    // for more, so an invoice missing from the list may still exist
    it('does not throw the error callers read as "invoice not found" for a hash missing from the list', async () => {
        const lndHub = new LndHub();
        jest.spyOn(lndHub, 'getRequest').mockResolvedValue([]);

        const error = await lndHub
            .lookupInvoice({ r_hash: 'ab'.repeat(32) })
            .then(
                () => undefined,
                (e: any) => e
            );

        expect(error).toBeInstanceOf(Error);
        expect(isInvoiceNotFoundError(error)).toBe(false);
    });
});
