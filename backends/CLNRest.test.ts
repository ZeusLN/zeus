// Import-time scaffolding, as in LND.test.ts. CoreLightningRequestHandler
// additionally has to be stubbed because it and CLNRest import each other
// and it does `new CLNRest()` at module scope: with CLNRest as the entry
// point the cycle resolves with CLNRest still undefined. getURL touches
// none of these.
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
jest.mock('./CoreLightningRequestHandler', () => ({
    getBalance: jest.fn(),
    getChainTransactions: jest.fn(),
    getOffchainBalance: jest.fn(),
    getSpliceHistory: jest.fn(),
    listPeers: jest.fn(),
    listClosedChannels: jest.fn(),
    listPeerChannels: jest.fn()
}));

import { createHash } from 'crypto';

import CLNRest from './CLNRest';
import { LNURLAUTH_CANONICAL_PHRASE } from '../utils/LnurlAuthUtils';
import Invoice from '../models/Invoice';
import Payment from '../models/Payment';
import { paymentCreationTimeMs } from '../utils/PaymentLookupUtils';

// CLNRest's own `getURL` is not reachable with ws=true today — its single
// caller passes no ws argument — so these lock in the anchored behaviour
// against the day it acquires one, and keep it in step with LND.getURL.
describe('CLNRest.getURL', () => {
    const cln = new CLNRest();
    const url = (host: string, port: string | number = '', ws = false) =>
        cln.getURL(host, port, '/v1/route', ws);

    describe('scheme rewriting for WebSocket URLs', () => {
        it('rewrites https to wss and http to ws', () => {
            expect(url('https://node.example.com', 3010, true)).toBe(
                'wss://node.example.com:3010/v1/route'
            );
            expect(url('http://192.168.1.5', 3010, true)).toBe(
                'ws://192.168.1.5:3010/v1/route'
            );
        });

        it('leaves a host containing "http" in its name intact', () => {
            expect(url('https://httpbin.org', 3010, true)).toBe(
                'wss://httpbin.org:3010/v1/route'
            );
        });

        it('leaves an http host containing "https" in its name intact', () => {
            expect(url('http://myhttpserver.local', 3010, true)).toBe(
                'ws://myhttpserver.local:3010/v1/route'
            );
        });
    });

    describe('without the ws flag', () => {
        it('leaves the scheme alone', () => {
            expect(url('https://node.example.com', 3010)).toBe(
                'https://node.example.com:3010/v1/route'
            );
            expect(url('https://httpbin.org', 3010)).toBe(
                'https://httpbin.org:3010/v1/route'
            );
        });

        it('defaults a schemeless host to https', () => {
            expect(url('node.example.com', 3010)).toBe(
                'https://node.example.com:3010/v1/route'
            );
        });

        it('strips a trailing slash before appending the route', () => {
            expect(
                cln.getURL('https://node.example.com/', '', '/v1/route')
            ).toBe('https://node.example.com/v1/route');
        });
    });

    // #5584: the server address may carry a path (accepted since #2594);
    // the port belongs on the host, before that path
    describe('server address with a path', () => {
        it('puts the port between the host and the path', () => {
            expect(url('https://example.com/lnd', 3010)).toBe(
                'https://example.com:3010/lnd/v1/route'
            );
            expect(url('example.com/lnd', 3010)).toBe(
                'https://example.com:3010/lnd/v1/route'
            );
            expect(url('https://192.168.1.5/lnd', 3010)).toBe(
                'https://192.168.1.5:3010/lnd/v1/route'
            );
            expect(url('https://[2001:db8::1]/lnd', 3010)).toBe(
                'https://[2001:db8::1]:3010/lnd/v1/route'
            );
        });

        it('drops a trailing slash after the host or the path', () => {
            expect(url('https://example.com/', 3010)).toBe(
                'https://example.com:3010/v1/route'
            );
            expect(url('https://example.com/lnd/', 3010)).toBe(
                'https://example.com:3010/lnd/v1/route'
            );
        });

        it('does the same for ws URLs', () => {
            expect(url('https://example.com/lnd', 3010, true)).toBe(
                'wss://example.com:3010/lnd/v1/route'
            );
        });

        it('keeps a path stored in the port field working', () => {
            expect(url('https://example.com', '3010/lnd')).toBe(
                'https://example.com:3010/lnd/v1/route'
            );
            expect(url('https://example.com', '3010/')).toBe(
                'https://example.com:3010/v1/route'
            );
        });

        it('leaves a path-only address without a port unchanged', () => {
            expect(url('https://example.com/lnd')).toBe(
                'https://example.com/lnd/v1/route'
            );
        });
    });
});

describe('CLNRest.watchInvoicePaid', () => {
    const PREIMAGE = '0f'.repeat(32);
    const paid = (sats: number) => ({
        status: 'paid',
        amount_received_msat: sats * 1000,
        bolt11: 'lnbc1test',
        payment_preimage: PREIMAGE
    });
    const unpaid = () => ({ status: 'unpaid', amount_msat: 7100000 });

    let cln: CLNRest;
    let lookupInvoice: jest.SpyInstance;

    beforeEach(() => {
        jest.useFakeTimers();
        cln = new CLNRest();
        lookupInvoice = jest.spyOn(cln, 'lookupInvoice');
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
        lookupInvoice.mockResolvedValue(paid(7100));
        const onPaid = jest.fn();
        cln.watchInvoicePaid({ rHash: 'abcd' }, onPaid);

        await tick();

        expect(lookupInvoice).toHaveBeenCalledWith({ r_hash: 'abcd' });
        expect(onPaid).toHaveBeenCalledTimes(1);
        expect(onPaid).toHaveBeenCalledWith({
            amountSat: 7100,
            tx: 'lnbc1test',
            preimage: PREIMAGE
        });
    });

    it('fires for an amountless invoice paid any amount', async () => {
        lookupInvoice.mockResolvedValue(paid(500));
        const onPaid = jest.fn();
        cln.watchInvoicePaid({ rHash: 'abcd' }, onPaid);

        await tick();

        expect(onPaid).toHaveBeenCalledTimes(1);
    });

    it('does not fire while the invoice is unpaid', async () => {
        lookupInvoice.mockResolvedValue(unpaid());
        const onPaid = jest.fn();
        cln.watchInvoicePaid({ rHash: 'abcd' }, onPaid);

        await tick();
        await tick();

        expect(lookupInvoice).toHaveBeenCalledTimes(2);
        expect(onPaid).not.toHaveBeenCalled();
    });

    it('stops polling once unsubscribed', async () => {
        lookupInvoice.mockResolvedValue(unpaid());
        const unsubscribe = cln.watchInvoicePaid({ rHash: 'abcd' }, jest.fn());

        await tick();
        unsubscribe();
        await tick();

        expect(lookupInvoice).toHaveBeenCalledTimes(1);
    });
});

// Runs the query getPayments sends to /v1/sql against an in-memory SQLite
// sendpays table (CLN's sql plugin is SQLite too), one row per payment part.
describe('CLNRest.getPayments', () => {
    const { DatabaseSync } = require('node:sqlite');

    const getPaymentsFor = async (
        parts: Array<{ hash: string; groupid: number; status: string }>
    ) => {
        const db = new DatabaseSync(':memory:');
        db.exec(
            `create table sendpays (created_index integer primary key,
            payment_hash text, groupid integer, partid integer, status text,
            destination text, created_at integer, description text,
            bolt11 text, bolt12 text, amount_sent_msat integer,
            amount_msat integer, payment_preimage text)`
        );
        const insert = db.prepare(
            `insert into sendpays (payment_hash, groupid, partid, status,
            created_at, amount_sent_msat, amount_msat, payment_preimage)
            values (?, ?, ?, ?, 0, 5000500, 5000000, ?)`
        );
        parts.forEach((p, i) =>
            insert.run(
                p.hash,
                p.groupid,
                i,
                p.status,
                p.status === 'complete' ? 'aa'.repeat(32) : null
            )
        );

        const cln = new CLNRest();
        (cln as any).postRequest = jest.fn(
            async (_route: string, { query }: { query: string }) => ({
                rows: db
                    .prepare(query)
                    .all()
                    .map((row: any) => Object.values(row))
            })
        );
        const { payments } = await cln.getPayments();
        return payments;
    };

    const paymentsFor = async (
        parts: Array<{ hash: string; groupid: number; status: string }>
    ) =>
        Object.fromEntries(
            (await getPaymentsFor(parts)).map((p: any) => [
                p.payment_hash,
                p.status
            ])
        );

    it('reports an MPP group with failed and pending parts as pending', async () => {
        expect(
            await paymentsFor([
                { hash: 'mpp', groupid: 1, status: 'failed' },
                { hash: 'mpp', groupid: 1, status: 'pending' },
                { hash: 'mpp', groupid: 1, status: 'pending' }
            ])
        ).toEqual({ mpp: 'pending' });
    });

    it('reports a group with any complete part as complete', async () => {
        expect(
            await paymentsFor([
                { hash: 'mpp', groupid: 1, status: 'failed' },
                { hash: 'mpp', groupid: 1, status: 'complete' },
                { hash: 'mpp', groupid: 1, status: 'complete' }
            ])
        ).toEqual({ mpp: 'complete' });
    });

    it('reports a group whose parts all failed as failed', async () => {
        expect(
            await paymentsFor([
                { hash: 'mpp', groupid: 1, status: 'failed' },
                { hash: 'mpp', groupid: 1, status: 'failed' }
            ])
        ).toEqual({ mpp: 'failed' });
    });

    it('reports single-part payments by their own status', async () => {
        expect(
            await paymentsFor([
                { hash: 'a', groupid: 1, status: 'complete' },
                { hash: 'b', groupid: 2, status: 'pending' },
                { hash: 'c', groupid: 3, status: 'failed' }
            ])
        ).toEqual({ a: 'complete', b: 'pending', c: 'failed' });
    });

    // each part carries amount_msat 5000000 and amount_sent_msat 5000500
    it('sums the in-flight parts of a pending group, skipping failed ones', async () => {
        const [payment] = await getPaymentsFor([
            { hash: 'mpp', groupid: 1, status: 'failed' },
            { hash: 'mpp', groupid: 1, status: 'pending' },
            { hash: 'mpp', groupid: 1, status: 'pending' }
        ]);

        expect(payment.amount_msat).toBe(10000000);
        expect(payment.amount_sent_msat).toBe(10001000);
    });

    it('counts pending parts of a complete group in both amounts', async () => {
        const [payment] = await getPaymentsFor([
            { hash: 'mpp', groupid: 1, status: 'complete' },
            { hash: 'mpp', groupid: 1, status: 'pending' }
        ]);

        expect(payment.status).toBe('complete');
        expect(payment.amount_msat).toBe(10000000);
        expect(payment.amount_sent_msat).toBe(10001000);
        expect(new Payment(payment).getFee).toBe('1');
    });

    it('skips failed parts of a complete group', async () => {
        const [payment] = await getPaymentsFor([
            { hash: 'mpp', groupid: 1, status: 'failed' },
            { hash: 'mpp', groupid: 1, status: 'complete' },
            { hash: 'mpp', groupid: 1, status: 'complete' }
        ]);

        expect(payment.amount_msat).toBe(10000000);
        expect(payment.amount_sent_msat).toBe(10001000);
    });

    it('reports no amount for a group whose parts all failed', async () => {
        const [payment] = await getPaymentsFor([
            { hash: 'mpp', groupid: 1, status: 'failed' },
            { hash: 'mpp', groupid: 1, status: 'failed' }
        ]);

        expect(payment.amount_msat).toBe(0);
        expect(payment.amount_sent_msat).toBeNull();
    });

    it('supports maxPayments, offset, and creation date bounds in SQL', async () => {
        const db = new DatabaseSync(':memory:');
        db.exec(
            `create table sendpays (created_index integer primary key,
            payment_hash text, groupid integer, partid integer, status text,
            destination text, created_at integer, description text,
            bolt11 text, bolt12 text, amount_sent_msat integer,
            amount_msat integer, payment_preimage text)`
        );
        const insert = db.prepare(
            `insert into sendpays (payment_hash, groupid, partid, status,
            created_at, amount_sent_msat, amount_msat, payment_preimage)
            values (?, ?, 0, 'complete', ?, 1000, 1000, 'aa')`
        );
        insert.run('p1', 1, 100);
        insert.run('p2', 1, 200);
        insert.run('p3', 1, 300);
        insert.run('p4', 1, 400);

        const cln = new CLNRest();
        (cln as any).postRequest = jest.fn(
            async (_route: string, { query }: { query: string }) => ({
                rows: db
                    .prepare(query)
                    .all()
                    .map((row: any) => Object.values(row))
            })
        );

        const page1 = await cln.getPayments({
            maxPayments: 2,
            creationDateStart: 150,
            creationDateEnd: 350
        });
        expect(page1.payments.map((p: any) => p.payment_hash)).toEqual([
            'p3',
            'p2'
        ]);

        const page2 = await cln.getPayments({
            maxPayments: 2,
            offset: 2
        });
        expect(page2.payments.map((p: any) => p.payment_hash)).toEqual([
            'p2',
            'p1'
        ]);
    });

    it('filters MPP payment groups after aggregating all parts', async () => {
        const db = new DatabaseSync(':memory:');
        db.exec(
            `create table sendpays (created_index integer primary key,
            payment_hash text, groupid integer, partid integer, status text,
            destination text, created_at integer, description text,
            bolt11 text, bolt12 text, amount_sent_msat integer,
            amount_msat integer, payment_preimage text)`
        );
        const insert = db.prepare(
            `insert into sendpays (payment_hash, groupid, partid, status,
            created_at, amount_sent_msat, amount_msat, payment_preimage)
            values (?, ?, ?, ?, ?, ?, ?, ?)`
        );
        // Group straddling creationDateStart=100 (created at 99): must be
        // excluded entirely, not included with only its second part
        insert.run('straddle-start', 1, 0, 'complete', 99, 5000, 5000, 'aa');
        insert.run('straddle-start', 1, 1, 'complete', 101, 5000, 5000, 'aa');
        // Group straddling creationDateEnd=200 (created at 199): must be
        // included with both parts summed
        insert.run('straddle-end', 1, 0, 'complete', 199, 6000, 6000, 'bb');
        insert.run('straddle-end', 1, 1, 'complete', 205, 4000, 4000, 'bb');

        const cln = new CLNRest();
        (cln as any).postRequest = jest.fn(
            async (_route: string, { query }: { query: string }) => ({
                rows: db
                    .prepare(query)
                    .all()
                    .map((row: any) => Object.values(row))
            })
        );

        const { payments } = await cln.getPayments({
            creationDateStart: 100,
            creationDateEnd: 200
        });
        expect(payments).toHaveLength(1);
        expect(payments[0].payment_hash).toBe('straddle-end');
        expect(payments[0].amount_msat).toBe(10000);
        expect(payments[0].amount_sent_msat).toBe(10000);
    });
});

describe('CLNRest.createWithdrawalRequest', () => {
    it('takes the amount in sats and requests it in msat', async () => {
        const cln = new CLNRest();
        cln.postRequest = jest.fn().mockResolvedValue({ bolt12: 'lnr1...' });

        await cln.createWithdrawalRequest({
            amount: '100',
            description: 'pocket money'
        });

        expect(cln.postRequest).toHaveBeenCalledWith('/v1/invoicerequest', {
            amount: 100_000,
            description: 'pocket money'
        });
    });
});

// LNURL-auth hashing key: sha256 of the node's signature string, one byte
// per code point (Base64Utils.stringToUint8Array). Expected value computed
// with Node's crypto; a changed value would change every LNURL-auth identity.
describe('CLNRest.lnurlAuth', () => {
    it('returns sha256 of the node signature as the hashing key', async () => {
        const backend: any = new CLNRest();
        backend.signMessage = jest.fn().mockResolvedValue({
            signature:
                'd7xkpk3e8zfm6rjd9x6zgttdqohkxyqgcxkxrg4uhhrbg5fh1sx7kwsfdr6pmsxjhb9pwftgj8uznsyqdbj4ri8p3bp9m6ux8kqxoaz'
        });

        const { signature } = await backend.lnurlAuth(
            LNURLAUTH_CANONICAL_PHRASE
        );

        expect(backend.signMessage).toHaveBeenCalledWith(
            LNURLAUTH_CANONICAL_PHRASE
        );
        expect(Buffer.from(signature).toString('hex')).toBe(
            '974844ab2f50a8fc85ca54a9fc686854e902ad46f1b72219d05e0f371f29bb8c'
        );
    });
});

describe('CLNRest description hash', () => {
    // Invoices made by cln1 (CLN 25.12, regtest). ZAP_BOLT11 with
    // deschashonly for ZAP_REQUEST, as CLNRest.createInvoice makes one for a
    // NWC make_invoice with a description_hash; PLAIN_BOLT11 with the
    // description "Coffee".
    const ZAP_REQUEST = JSON.stringify({
        id: 'a'.repeat(64),
        pubkey: 'b'.repeat(64),
        created_at: 1764900000,
        kind: 9734,
        tags: [
            ['p', 'c'.repeat(64)],
            ['relays', 'wss://relay.example.com'],
            ['amount', '22000']
        ],
        content: 'Great post',
        sig: 'd'.repeat(128)
    });
    const ZAP_HASH = createHash('sha256').update(ZAP_REQUEST).digest('hex');
    const ZAP_BOLT11 =
        'lnbcrt220n1p43d8twsp5v0lff08mqpympxpfa653uxnks53dg46decfqygp2ts9nrypr7qlqpp5mg8uvzwdytlmsulv4cv6rw38x867h6dhjggtspwgqten7ewawcyqhp55txvujezr6uxm4xkwd96xr6p7rghap8yahawutc8f89v2gfnywfsxqyjw5qcqp29qxpqysgqutrmd976qtfl3af34upk5kcasfaejepdrhz25veh3hj6vsqear93xtzxlpke2pz9zqejpj55j4t9sm9a9wxkraejzyxjsmqsw5ps8zsqsvmhp5';
    const PLAIN_BOLT11 =
        'lnbcrt200n1p43d8v9sp5csltf5w5u0p47syxqfdhmzk096jfyayzqzh4f8tnzdr5ftq2mmespp56aawp3ataj65u7huqurd7eln6t933ehg86ehpal4v6xvd7mm0aqqdq2gdhkven9v5xqyjw5qcqp29qxpqysgquc42dmcq6s6f9pvgwam5e7g76yp3x34kl8fk8efn775jpwnnq8jh4ny9tev796ffpqtqszx95h5x3l5288qxz23fkg5tddp6fq8dwrgprn8m8p';

    // The sql plugin returns description JSON-escaped (CLN 25.12)
    const sqlEscaped = (text: string) => JSON.stringify(text).slice(1, -1);

    // a row of the getInvoices SQL query, in its column order
    const row = (bolt11: string | null, description: string | null) => [
        'label',
        bolt11,
        null,
        'cd'.repeat(32),
        22000,
        'paid',
        22000,
        1765090000,
        'ef'.repeat(32),
        description,
        1765093600
    ];

    const clnWith = (response: any) => {
        const cln = new CLNRest();
        (cln as any).postRequest = jest.fn(async () => response);
        return cln;
    };

    it('lists an invoice with the description hash of its bolt11', async () => {
        const cln = clnWith({
            rows: [
                row(ZAP_BOLT11, sqlEscaped(ZAP_REQUEST)),
                row(PLAIN_BOLT11, 'Coffee')
            ]
        });

        const { invoices } = await cln.getInvoices();

        expect(invoices[0].description_hash).toBe(ZAP_HASH);
        expect(invoices[0].description).toBe(ZAP_REQUEST);
        expect(invoices[1].description_hash).toBeUndefined();
        expect(invoices[1].description).toBe('Coffee');
    });

    it('lists a description with quotes and line breaks as it was made', async () => {
        const cln = clnWith({
            rows: [row(PLAIN_BOLT11, sqlEscaped('He said "hi"\nC:\\to'))]
        });

        const { invoices } = await cln.getInvoices();

        expect(invoices[0].description).toBe('He said "hi"\nC:\\to');
    });

    it('keeps a description that is not JSON-escaped as it is', async () => {
        // \p is no JSON escape, so this is not the content of a JSON string
        const cln = clnWith({ rows: [row(PLAIN_BOLT11, 'C:\\path')] });

        const { invoices } = await cln.getInvoices();

        expect(invoices[0].description).toBe('C:\\path');
    });

    it('keeps a missing description', async () => {
        const cln = clnWith({ rows: [row(null, null)] });

        const { invoices } = await cln.getInvoices();

        expect(invoices[0].description).toBeNull();
    });

    it('lists an invoice the app shows as the readable part of a zap', async () => {
        const cln = clnWith({
            rows: [row(ZAP_BOLT11, sqlEscaped(ZAP_REQUEST))]
        });

        const { invoices } = await cln.getInvoices();
        const invoice = new Invoice(invoices[0]);

        expect(invoice.getMemo).toBe('Great post');
        expect(invoice.isZap).toBe(true);
    });

    it('looks up an invoice with the description hash of its bolt11', async () => {
        const cln = clnWith({
            invoices: [
                {
                    bolt11: ZAP_BOLT11,
                    description: ZAP_REQUEST,
                    status: 'unpaid'
                }
            ]
        });

        const invoice = await cln.lookupInvoice({ r_hash: 'cd'.repeat(32) });

        expect(invoice.description_hash).toBe(ZAP_HASH);
        expect(invoice.description).toBe(ZAP_REQUEST);
        expect(new Invoice(invoice).getMemo).toBe('Great post');
    });

    it('looks up a BOLT 12 invoice, which has no bolt11', async () => {
        const cln = clnWith({
            invoices: [{ bolt12: 'lni1example', description: 'Coffee' }]
        });

        const invoice = await cln.lookupInvoice({ r_hash: 'cd'.repeat(32) });

        expect(invoice.description_hash).toBeUndefined();
        expect(invoice.description).toBe('Coffee');
    });
});

describe('CLNRest.lookupPayment', () => {
    const HASH = 'ab'.repeat(32);
    const pay = (overrides: Record<string, unknown>) => ({
        payment_hash: HASH,
        status: 'failed',
        created_at: 1700000000,
        destination: '02' + 'cd'.repeat(32),
        ...overrides
    });
    const lookup = (pays: any[]) => {
        const cln: any = new CLNRest();
        cln.postRequest = jest.fn().mockResolvedValue({ pays });
        return cln.lookupPayment({ payment_hash: HASH }).then((result: any) => {
            expect(cln.postRequest).toHaveBeenCalledWith('/v1/listpays', {
                payment_hash: HASH
            });
            return result;
        });
    };

    it('answers null when listpays has no entry for the hash', async () => {
        await expect(lookup([])).resolves.toBeNull();
    });

    it('exposes created_at where the stale-attempt check reads it', async () => {
        const result = await lookup([pay({ status: 'complete' })]);
        expect(paymentCreationTimeMs(result)).toBe(1700000000 * 1000);
        expect(new Payment(result).getTimestamp).toBe('1700000000');
    });

    it('prefers a settled retry group over failed ones', async () => {
        const result = await lookup([
            pay({ status: 'failed', created_at: 1 }),
            pay({ status: 'complete', created_at: 2, preimage: 'ff' }),
            pay({ status: 'failed', created_at: 3 })
        ]);
        expect(result.status).toBe('SUCCEEDED');
        expect(result.creation_date).toBe('2');
        expect(result.preimage).toBe('ff');
    });

    it('prefers a pending group over failed ones and maps it to IN_FLIGHT', async () => {
        const result = await lookup([
            pay({ status: 'failed', created_at: 1 }),
            pay({ status: 'pending', created_at: 2 })
        ]);
        expect(result.status).toBe('IN_FLIGHT');
        expect(result.creation_date).toBe('2');
    });

    it('falls back to the last failed group', async () => {
        const result = await lookup([
            pay({ status: 'failed', created_at: 1 }),
            pay({ status: 'failed', created_at: 2 })
        ]);
        expect(result.status).toBe('FAILED');
        expect(result.creation_date).toBe('2');
    });
});

describe('CLNRest splicing', () => {
    const { nodeInfoStore } = require('../stores/Stores');
    let cln: CLNRest;
    let postRequest: jest.SpyInstance;

    const answer = (splice: Promise<any> | any) =>
        postRequest.mockImplementation((route: string) => {
            if (route === '/v1/listpeerchannels') {
                return Promise.resolve({
                    channels: [
                        { funding_txid: 'other-txid', channel_id: 'other-id' },
                        { funding_txid: 'funding-txid', channel_id: 'chan-id' }
                    ]
                });
            }
            return Promise.resolve(splice);
        });
    const spliceCall = () =>
        postRequest.mock.calls.find(
            ([route]) => route !== '/v1/listpeerchannels'
        );

    beforeEach(() => {
        cln = new CLNRest();
        postRequest = jest.spyOn(cln, 'postRequest');
        answer({ psbt: 'psbt', txid: 'splice-txid' });
    });

    afterEach(() => {
        jest.useRealTimers();
        nodeInfoStore.nodeInfo = {};
    });

    it("splices in to the channel's id with the amount in sats", async () => {
        const result = await cln.spliceIn({
            fundingTxid: 'funding-txid',
            amountSats: 50000
        });

        expect(spliceCall()).toEqual([
            '/v1/splicein',
            { channel: 'chan-id', amount: '50000sat' },
            125000
        ]);
        expect(result).toEqual({
            success: true,
            funding_txid_str: 'splice-txid'
        });
    });

    it('splices out to the given address', async () => {
        await cln.spliceOut({
            fundingTxid: 'funding-txid',
            amountSats: 30000,
            address: 'bcrt1qdest'
        });

        expect(spliceCall()).toEqual([
            '/v1/spliceout',
            {
                channel: 'chan-id',
                amount: '30000sat',
                destination: 'bcrt1qdest'
            },
            125000
        ]);
    });

    it("leaves the destination to the node's own wallet when none is given", async () => {
        await cln.spliceOut({ fundingTxid: 'funding-txid', amountSats: 30000 });

        expect(spliceCall()?.[1]).toEqual({
            channel: 'chan-id',
            amount: '30000sat'
        });
    });

    it('does not splice a channel the node does not list', async () => {
        await expect(
            cln.spliceIn({ fundingTxid: 'unknown-txid', amountSats: 50000 })
        ).rejects.toThrow();

        expect(spliceCall()).toBeUndefined();
    });

    it("passes on the node's refusal", async () => {
        answer(Promise.reject(new Error('Peer does not support splicing')));

        await expect(
            cln.spliceIn({ fundingTxid: 'funding-txid', amountSats: 50000 })
        ).rejects.toThrow('Peer does not support splicing');
    });

    it('unwraps the error of the splice step that failed', async () => {
        answer(
            Promise.reject(
                new Error(
                    'addpsbtinput: {"code":301,"message":"Could not afford 3469690sat using all 3 available UTXOs: 258sat short"}'
                )
            )
        );

        await expect(
            cln.spliceIn({ fundingTxid: 'funding-txid', amountSats: 50000 })
        ).rejects.toThrow(
            /^addpsbtinput: Could not afford 3469690sat using all 3 available UTXOs: 258sat short$/
        );
    });

    it('leaves the raw transaction out of a failed broadcast', async () => {
        answer(
            Promise.reject(
                new Error(
                    'splice_signed: {"code":357,"message":"Error broadcasting splice error code: -25. Unsent tx discarded 02000000000101ab."}'
                )
            )
        );

        await expect(
            cln.spliceIn({ fundingTxid: 'funding-txid', amountSats: 50000 })
        ).rejects.toThrow(
            /^splice_signed: Error broadcasting splice error code: -25\.$/
        );
    });

    it('reports a splice still in negotiation as requested when the wait runs out', async () => {
        jest.useFakeTimers();
        answer(new Promise(() => {}));

        const result = cln.spliceIn({
            fundingTxid: 'funding-txid',
            amountSats: 50000
        });
        await jest.advanceTimersByTimeAsync(120000);

        await expect(result).resolves.toEqual({ success: true });
    });

    it.each([
        ['v26.06.8', true],
        ['v26.06.10', true],
        ['v26.09', true],
        ['v26.06.7', false],
        ['v26.04', false],
        ['v25.12', false],
        [undefined, false]
    ])('supports splicing on %s: %s', (version, supported) => {
        nodeInfoStore.nodeInfo = { version };

        expect(cln.supportsSplicing()).toBe(supported);
    });
});
