const mockPostRequest = jest.fn();
const mockSupportsSplicing = jest.fn(() => true);

// the handler constructs its CLNRest instance at import time, so postRequest
// has to resolve the mock lazily
jest.mock('./CLNRest', () => ({
    __esModule: true,
    default: class {
        postRequest(...args: Array<any>) {
            return mockPostRequest(...args);
        }
        supportsSplicing() {
            return mockSupportsSplicing();
        }
    }
}));
// AddressUtils is not mocked here: these tests cover the addresses it
// derives from the outputs of a transaction, on the connected node's network
jest.mock('react-native-encrypted-storage', () => ({
    setItem: jest.fn(() => Promise.resolve()),
    getItem: jest.fn(() => Promise.resolve()),
    removeItem: jest.fn(() => Promise.resolve()),
    clear: jest.fn(() => Promise.resolve())
}));
jest.mock('../stores/Stores');

import {
    getChainTransactions,
    getSpliceHistory
} from './CoreLightningRequestHandler';
import { nodeInfoStore } from '../stores/Stores';

const TXID = 'ab'.repeat(32);

// One wallet deposit whose transaction has the P2WPKH, P2WSH and P2TR output
// scripts from the BIP173 and BIP350 test vectors
const respond = () =>
    mockPostRequest.mockImplementation((route: string, body: any) => {
        if (route === '/v1/sql' && body.query.includes('transactions_outputs'))
            return Promise.resolve({
                rows: [
                    [TXID, '0014751e76e8199196d454941c45d1b3a323f1433bd6'],
                    [
                        TXID,
                        '00201863143c14c5166804bd19203356da136c985678cd4d27a1b8c6329604903262'
                    ],
                    [
                        TXID,
                        '512079be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798'
                    ]
                ]
            });
        if (route === '/v1/sql')
            return Promise.resolve({
                rows: [
                    ['wallet', 'deposit', `${TXID}:0`, 21000000, 0, null, 95, 1]
                ]
            });
        if (route === '/v1/getinfo')
            return Promise.resolve({ blockheight: 100 });
        return Promise.reject(new Error(`unexpected route ${route}`));
    });

describe('CoreLightningRequestHandler.getChainTransactions', () => {
    const originalNodeInfo = nodeInfoStore.nodeInfo;
    afterEach(() => {
        (nodeInfoStore as any).nodeInfo = originalNodeInfo;
    });

    it.each([
        [
            'mainnet',
            {},
            [
                'bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4',
                'bc1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3qccfmv3',
                'bc1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vqzk5jj0'
            ]
        ],
        // CLN reports signet as network: 'signet'
        [
            'signet',
            { isSigNet: true },
            [
                'tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx',
                'tb1qrp33g0q5c5txsp9arysrx4k6zdkfs4nce4xj0gdcccefvpysxf3q0sl5k7',
                'tb1p0xlxvlhemja6c4dqv22uapctqupfhlxm9h8z3k2e72q4k9hcz7vq47zagq'
            ]
        ]
    ])(
        'sets the %s destination addresses of a deposit',
        async (_name, nodeInfo, addresses) => {
            (nodeInfoStore as any).nodeInfo = nodeInfo;
            respond();

            const { transactions } = await getChainTransactions();

            expect(transactions).toHaveLength(1);
            expect(transactions[0]).toMatchObject({
                txid: TXID,
                dest_addresses: addresses
            });
        }
    );
});

describe('CoreLightningRequestHandler splices', () => {
    const SPLICE = 'cd'.repeat(32);
    const OLD_FUNDING = 'ef'.repeat(32);
    const CHANNEL = '38'.repeat(32);

    // The splice query's rows: account, tag, outpoint, credit_msat,
    // debit_msat, txid, blockheight, timestamp. The old funding output's
    // spend is channel_close keyed by that output with the splice as its
    // txid; the new funding output is channel_open on the splice
    const spendsOldFunding = [
        CHANNEL,
        'channel_close',
        `${OLD_FUNDING}:0`,
        0,
        1_000_000_000,
        SPLICE,
        120,
        5000
    ];
    const createsNewFunding = (capacityMsat: number) => [
        CHANNEL,
        'channel_open',
        `${SPLICE}:0`,
        capacityMsat,
        0,
        null,
        120,
        5000
    ];
    const walletDeposit = (msat: number) => [
        'wallet',
        'deposit',
        `${SPLICE}:1`,
        msat,
        0,
        null,
        120,
        5000
    ];
    const walletSpend = (msat: number) => [
        'wallet',
        'withdrawal',
        `${'aa'.repeat(32)}:1`,
        0,
        msat,
        SPLICE,
        120,
        5000
    ];

    const respond = (
        spliceRows: Array<any> | Error,
        listed: Array<any> = [{ hash: SPLICE, outputs: [] }]
    ) =>
        mockPostRequest.mockImplementation((route: string, body: any) => {
            if (route === '/v1/sql') {
                if (body.query.includes('transactions_outputs'))
                    return Promise.resolve({
                        rows: listed
                            .filter(({ hash }) => body.query.includes(hash))
                            .map(({ hash }) => [
                                hash,
                                '0014751e76e8199196d454941c45d1b3a323f1433bd6'
                            ])
                    });
                return spliceRows instanceof Error
                    ? Promise.reject(spliceRows)
                    : Promise.resolve({ rows: spliceRows });
            }
            if (route === '/v1/listtransactions')
                return Promise.resolve({ transactions: listed });
            if (route === '/v1/getinfo')
                return Promise.resolve({ blockheight: 122 });
            return Promise.reject(new Error(`unexpected route ${route}`));
        });

    // as alice's node recorded a 100,000 splice-in on regtest
    const spliceIn = [
        walletSpend(3_499_690_000),
        walletDeposit(3_399_432_000),
        spendsOldFunding,
        createsNewFunding(1_100_000_000)
    ];

    beforeEach(() => {
        mockPostRequest.mockReset();
        mockSupportsSplicing.mockReturnValue(true);
    });

    describe('getChainTransactions', () => {
        it('lists a splice-in by the coins it spent less its change', async () => {
            respond(spliceIn);

            const { transactions } = await getChainTransactions();

            expect(transactions).toEqual([
                expect.objectContaining({
                    txid: SPLICE,
                    amount: -100258,
                    block_height: 120,
                    num_confirmations: 3
                })
            ]);
        });

        it('lists a splice-in that left no change', async () => {
            respond([
                walletSpend(100_258_000),
                spendsOldFunding,
                createsNewFunding(1_100_000_000)
            ]);

            const { transactions } = await getChainTransactions();

            expect(transactions).toEqual([
                expect.objectContaining({ txid: SPLICE, amount: -100258 })
            ]);
        });

        it('lists a splice-out by what it paid to the wallet', async () => {
            respond([
                walletDeposit(50_000_000),
                spendsOldFunding,
                createsNewFunding(949_812_000)
            ]);

            const { transactions } = await getChainTransactions();

            expect(transactions).toEqual([
                expect.objectContaining({ txid: SPLICE, amount: 50000 })
            ]);
        });

        it("leaves out the peer's splice when it didn't touch the wallet", async () => {
            respond([spendsOldFunding, createsNewFunding(1_080_000_000)]);

            const { transactions } = await getChainTransactions();

            expect(transactions).toEqual([]);
        });

        it('still leaves out a channel open, which spends no funding output', async () => {
            respond([
                walletSpend(1_000_200_000),
                walletDeposit(40_000_000),
                createsNewFunding(960_000_000)
            ]);

            const { transactions } = await getChainTransactions();

            expect(transactions).toEqual([]);
        });

        it('looks for no splices on a node that cannot splice', async () => {
            mockSupportsSplicing.mockReturnValue(false);
            respond(spliceIn);

            const { transactions } = await getChainTransactions();

            expect(transactions).toEqual([]);
            expect(mockPostRequest.mock.calls[0][1].query).not.toContain(
                'withdrawal'
            );
        });
    });

    describe('getSpliceHistory', () => {
        it('records our splice-in with what went into the channel', async () => {
            respond(spliceIn);

            const { splices } = await getSpliceHistory();

            expect(splices).toEqual([
                {
                    userChannelId: '',
                    channelId: CHANNEL,
                    txid: SPLICE,
                    initiator: 'local',
                    direction: 'in',
                    amountSats: 100000,
                    startedAt: 5_000_000,
                    status: 'locked',
                    lockedAt: 5_000_000,
                    capacityBefore: 1_000_000,
                    capacityAfter: 1_100_000,
                    confirmationHeight: 120
                }
            ]);
        });

        it('records our splice-out with what the wallet got', async () => {
            respond([
                walletDeposit(50_000_000),
                spendsOldFunding,
                createsNewFunding(949_812_000)
            ]);

            const { splices } = await getSpliceHistory();

            expect(splices[0]).toMatchObject({
                initiator: 'local',
                direction: 'out',
                amountSats: 50000,
                capacityAfter: 949_812
            });
        });

        // as alice's node recorded bob's 80,000 splice-in on regtest:
        // bookkeeper's amounts are her balance, which didn't change
        it("records the peer's splice from its funding outputs", async () => {
            respond(
                [
                    [
                        CHANNEL,
                        'channel_close',
                        `${OLD_FUNDING}:1`,
                        0,
                        1_029_602_000,
                        SPLICE,
                        130,
                        5000
                    ],
                    [
                        CHANNEL,
                        'channel_open',
                        `${SPLICE}:1`,
                        1_029_602_000,
                        0,
                        null,
                        130,
                        5000
                    ]
                ],
                [
                    {
                        hash: OLD_FUNDING,
                        outputs: [
                            { index: 0, amount_msat: 20_000_000 },
                            { index: 1, amount_msat: 1_029_602_000 }
                        ]
                    },
                    {
                        hash: SPLICE,
                        outputs: [
                            { index: 0, amount_msat: 919_742_000 },
                            { index: 1, amount_msat: 1_109_602_000 }
                        ]
                    }
                ]
            );

            const { splices } = await getSpliceHistory();

            expect(splices[0]).toMatchObject({
                initiator: 'remote',
                direction: 'in',
                amountSats: undefined,
                capacityBefore: 1_029_602,
                capacityAfter: 1_109_602
            });
        });

        it('takes the capacities from the funding outputs when the peer has a balance too', async () => {
            // our balance is 1,029,602 sats of a 1,500,000 sat channel
            respond(
                [
                    [
                        CHANNEL,
                        'channel_close',
                        `${OLD_FUNDING}:1`,
                        0,
                        1_029_602_000,
                        SPLICE,
                        130,
                        5000
                    ],
                    [
                        CHANNEL,
                        'channel_open',
                        `${SPLICE}:1`,
                        1_029_602_000,
                        0,
                        null,
                        130,
                        5000
                    ]
                ],
                [
                    {
                        hash: OLD_FUNDING,
                        outputs: [{ index: 1, amount_msat: 1_500_000_000 }]
                    },
                    {
                        hash: SPLICE,
                        outputs: [{ index: 1, amount_msat: 1_580_000_000 }]
                    }
                ]
            );

            const { splices } = await getSpliceHistory();

            expect(splices[0]).toMatchObject({
                capacityBefore: 1_500_000,
                capacityAfter: 1_580_000
            });
        });

        it('falls back to our balance when the node does not list the funding', async () => {
            respond(spliceIn, []);

            const { splices } = await getSpliceHistory();

            expect(splices[0]).toMatchObject({
                capacityBefore: 1_000_000,
                capacityAfter: 1_100_000
            });
        });

        it('fails when the node cannot say', async () => {
            respond(new Error('no such column: txid'));

            await expect(getSpliceHistory()).rejects.toThrow();
        });
    });
});

describe('CoreLightningRequestHandler.getChainTransactions pages', () => {
    const { DatabaseSync } = require('node:sqlite');
    // the longest query the node's sql plugin takes
    const MAX_QUERY = 10000;
    const TIP = 200;
    let db: any;

    const txidOf = (n: number) => n.toString(16).padStart(64, '0');
    const addEvent = (
        n: number,
        account: string,
        tag: string,
        sats: number,
        blockheight: number,
        timestamp: number
    ) => {
        db.prepare(
            `insert into bkpr_accountevents (account, tag, outpoint,
            credit_msat, debit_msat, blockheight, timestamp)
            values (?, ?, ?, ?, 0, ?, ?)`
        ).run(
            account,
            tag,
            `${txidOf(n)}:0`,
            sats * 1000,
            blockheight,
            timestamp
        );
        const hash = Buffer.from(txidOf(n), 'hex');
        if (db.prepare('select 1 from transactions where hash = ?').get(hash))
            return;
        const { lastInsertRowid } = db
            .prepare('insert into transactions (hash) values (?)')
            .run(hash);
        db.prepare(
            'insert into transactions_outputs (row, arrindex, scriptPubKey) values (?, 0, ?)'
        ).run(
            lastInsertRowid,
            Buffer.from('0014751e76e8199196d454941c45d1b3a323f1433bd6', 'hex')
        );
    };
    const deposit = (n: number, blockheight: number) =>
        addEvent(n, 'wallet', 'deposit', n, blockheight, blockheight * 600);
    // as a v25.12 node records it: the payment when it is broadcast, the
    // change when it confirms
    const send = (n: number, blockheight: number, broadcastAt: number) => {
        addEvent(n, 'external', 'deposit', 300, blockheight, broadcastAt);
        if (blockheight)
            addEvent(
                n,
                'wallet',
                'deposit',
                9000,
                blockheight,
                blockheight * 600
            );
    };
    const channelOpen = (n: number, blockheight: number) => {
        const at = blockheight * 600;
        addEvent(n, 'wallet', 'deposit', 9000, blockheight, at);
        addEvent(n, 'channel', 'channel_open', 500, blockheight, at + 1);
    };

    const queries = () =>
        mockPostRequest.mock.calls
            .filter(([route]) => route === '/v1/sql')
            .map(([, body]) => body.query);
    const amounts = ({ transactions }: any) =>
        transactions.map((tx: any) => [parseInt(tx.txid, 16), tx.amount]);
    const allPages = async (params: any) => {
        const pages: any[] = [];
        let cursor: number | undefined;
        do {
            const page = await getChainTransactions({
                ...params,
                ...(cursor !== undefined && { cursor })
            });
            pages.push(amounts(page));
            cursor = page.nextCursor;
        } while (cursor !== undefined);
        return pages;
    };

    beforeEach(() => {
        db = new DatabaseSync(':memory:');
        db.exec(
            `create table bkpr_accountevents (account text, tag text,
            outpoint text, credit_msat integer, debit_msat integer, txid blob,
            blockheight integer, timestamp integer);
            create table transactions (hash blob);
            create table transactions_outputs (row integer, arrindex integer,
            scriptPubKey blob)`
        );
        mockSupportsSplicing.mockReturnValue(true);
        mockPostRequest.mockReset();
        mockPostRequest.mockImplementation(async (route: string, body: any) => {
            if (route === '/v1/getinfo') return { blockheight: TIP };
            if (body.query.length > MAX_QUERY)
                throw new Error('query failed with string or blob too big');
            return {
                rows: db
                    .prepare(body.query)
                    .all()
                    .map((row: any) =>
                        Object.values(row).map((value) =>
                            value instanceof Uint8Array
                                ? Buffer.from(value).toString('hex')
                                : value
                        )
                    )
            };
        });
    });
    afterEach(() => db.close());

    it('lists transactions beyond the first 150 events', async () => {
        for (let n = 1; n <= 160; n++) deposit(n, n);

        const pages = await allPages({ limit: 50 });

        expect(pages.map((page) => page.length)).toEqual([50, 50, 50, 10]);
        expect(pages.flat()).toEqual(
            Array.from({ length: 160 }, (_, i) => [160 - i, 160 - i])
        );
    });

    it.each([1, 2, 3, 4, 5, 50])(
        'lists the same with %i events a page, never half a transaction',
        async (limit) => {
            deposit(1, 101);
            // broadcast before the deposit above was seen
            send(2, 102, 101 * 600 - 5);
            channelOpen(3, 103);
            send(4, 104, 103 * 600 + 5);
            deposit(5, 104);

            const pages = await allPages({ limit });

            expect(pages.flat().sort()).toEqual([
                [1, 1],
                [2, -300],
                [4, -300],
                [5, 5]
            ]);
        }
    );

    it('puts an unconfirmed payment on the first page only', async () => {
        deposit(1, 101);
        deposit(2, 102);
        send(3, 0, 102 * 600 + 5);

        const page = await getChainTransactions({ limit: 1 });

        expect(amounts(page)).toEqual([
            [3, -300],
            [2, 2]
        ]);
        expect(page.transactions[0].num_confirmations).toBe(0);
        expect(page.transactions[1].num_confirmations).toBe(TIP - 102 + 1);
        expect(page.nextCursor).toBe(102);
        expect(
            amounts(await getChainTransactions({ limit: 1, cursor: 102 }))
        ).toEqual([[1, 1]]);
    });

    it('pages through a date range by whole blocks', async () => {
        deposit(1, 101);
        // only the payment is in the range, its change is not
        send(2, 104, 102 * 600);
        deposit(3, 103);
        deposit(4, 110);

        const pages = await allPages({
            limit: 1,
            creationDateStart: 102 * 600,
            creationDateEnd: 103 * 600
        });

        expect(pages.flat()).toEqual([
            [2, -300],
            [3, 3]
        ]);
    });

    it('lists a block with more transactions than fit in one query', async () => {
        for (let n = 1; n <= 250; n++) deposit(n, 101);

        const { transactions, nextCursor } = await getChainTransactions({
            limit: 50
        });

        expect(transactions).toHaveLength(250);
        expect(transactions[0].dest_addresses).toHaveLength(1);
        expect(nextCursor).toBe(101);
        expect(queries()).toHaveLength(4);
        expect(await getChainTransactions({ limit: 50, cursor: 101 })).toEqual({
            transactions: [],
            nextCursor: undefined
        });
    });

    it('takes only whole numbers into the query', async () => {
        await getChainTransactions({
            limit: '1; drop table transactions',
            cursor: 1.5,
            creationDateStart: -1,
            creationDateEnd: NaN
        } as any);

        expect(queries()[0]).toContain('LIMIT 150)');
        expect(queries()[0]).not.toMatch(/drop|1\.5|-1|NaN/);
    });

    it('lists nothing for a node without bookkeeper', async () => {
        mockPostRequest.mockRejectedValue(
            Object.assign(
                new Error("Unknown command 'bkpr-listaccountevents'"),
                { jsonRpcCode: -32601 }
            )
        );

        expect(await getChainTransactions()).toEqual({ transactions: [] });
    });

    it('does not take a failed page for the last one', async () => {
        mockPostRequest.mockRejectedValue(new Error('Request timed out'));

        await expect(getChainTransactions({ limit: 50 })).rejects.toThrow(
            'Request timed out'
        );
    });
});
