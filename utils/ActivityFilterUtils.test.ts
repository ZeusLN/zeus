jest.mock('dateformat', () => ({}));
jest.mock('./LocaleUtils', () => ({
    localeString: (s: string) => s
}));
jest.mock('../stores/Stores', () => ({
    NotesStore: {
        notes: []
    }
}));

import Payment from '../models/Payment';
import CashuPayment from '../models/CashuPayment';
import Invoice from '../models/Invoice';
import Transaction from '../models/Transaction';
import CashuToken from '../models/CashuToken';
import Splice from '../models/Splice';
import { Filter } from '../stores/ActivityStore';
import ActivityFilterUtils from './ActivityFilterUtils';

describe('ActivityFilterUtils', () => {
    it('supports filtering by start date', () => {
        const filterStartDate = new Date(2000, 1, 2, 3, 4, 5);
        const activities: any[] = [
            new Transaction({
                amount: 1,
                time_stamp: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Transaction({
                amount: 2,
                time_stamp: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            }),
            new Invoice({
                value: '3',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Invoice({
                value: '4',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            }),
            new Payment({
                value: '5',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Payment({
                value: '6',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            })
        ];
        const filter = getDefaultFilter();
        filter.startDate = filterStartDate;

        const filteredActivities = ActivityFilterUtils.filterActivities(
            activities,
            filter
        );

        expect(filteredActivities.map((a) => a.getAmount)).toEqual([
            '2',
            4,
            '6'
        ]);
    });

    it('supports filtering by end date', () => {
        const filterEndDate = new Date(2000, 1, 1, 3, 4, 5);
        const activities: any[] = [
            new Transaction({
                amount: 1,
                time_stamp: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Transaction({
                amount: 2,
                time_stamp: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            }),
            new Invoice({
                value: '3',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Invoice({
                value: '4',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            }),
            new Payment({
                value: '5',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Payment({
                value: '6',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            })
        ];
        const filter = getDefaultFilter();
        filter.endDate = filterEndDate;

        const filteredActivities = ActivityFilterUtils.filterActivities(
            activities,
            filter
        );

        expect(filteredActivities.map((a) => a.getAmount)).toEqual([
            '1',
            3,
            '5'
        ]);
    });

    it.each([
        ['month end', [2000, 0, 31], [2000, 1, 1]],
        ['year end', [1999, 11, 31], [2000, 0, 1]],
        ['leap day', [2000, 1, 29], [2000, 2, 1]]
    ])(
        'includes the whole end date and nothing after it at %s',
        (_label, [y, m, d], [nextY, nextM, nextD]) => {
            const txAt = (amount: number, date: Date) =>
                new Transaction({
                    amount,
                    time_stamp: (date.getTime() / 1000).toString()
                });
            const activities: any[] = [
                txAt(1, new Date(y, m, d, 0, 0, 0)),
                txAt(2, new Date(y, m, d, 23, 59, 59)),
                txAt(3, new Date(nextY, nextM, nextD, 0, 0, 0)),
                txAt(4, new Date(nextY, nextM, nextD, 12, 0, 0))
            ];
            const filter = getDefaultFilter();
            filter.endDate = new Date(y, m, d, 12, 0, 0);

            const filteredActivities = ActivityFilterUtils.filterActivities(
                activities,
                filter
            );

            expect(filteredActivities.map((a) => a.getAmount)).toEqual([
                '1',
                '2'
            ]);
        }
    );

    it('supports filtering Cashu tokens by start and end date', () => {
        const activities: any[] = [
            new CashuToken({
                value: 1,
                sent: true,
                created_at: new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
            }),
            new CashuToken({
                value: 2,
                received: true,
                pendingClaim: true,
                received_at: new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
            })
        ];

        const startFilter = getDefaultFilter();
        startFilter.startDate = new Date(2000, 1, 2, 3, 4, 5);
        expect(
            ActivityFilterUtils.filterActivities(activities, startFilter).map(
                (a) => a.getAmount
            )
        ).toEqual([2]);

        const endFilter = getDefaultFilter();
        endFilter.endDate = new Date(2000, 1, 1, 3, 4, 5);
        expect(
            ActivityFilterUtils.filterActivities(activities, endFilter).map(
                (a) => a.getAmount
            )
        ).toEqual([1]);
    });

    it('supports filtering unconfirmed transactions', () => {
        const activities: any[] = [
            new Transaction({
                amount: 1,
                time_stamp: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString(),
                num_confirmations: 1
            }),
            new Transaction({
                amount: 2,
                time_stamp: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString(),
                num_confirmations: 0
            }),
            new Transaction({
                amount: 3,
                time_stamp: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString(),
                status: 'confirmed'
            }),
            new Transaction({
                amount: 4,
                time_stamp: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString(),
                status: 'unconfirmed'
            }),
            new Invoice({
                value: '5',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Payment({
                value: '6',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            })
        ];
        const filter = getDefaultFilter();
        filter.unconfirmed = false;

        const filteredActivities = ActivityFilterUtils.filterActivities(
            activities,
            filter
        );

        expect(filteredActivities.map((a) => a.getAmount)).toEqual([
            '1',
            '3',
            5,
            '6'
        ]);
    });
    // New test case for maximumAmount filtering
    it('supports filtering by maximum amount', () => {
        const activities: any[] = [
            new Invoice({
                value: '100',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString()
            }),
            new Payment({
                value: '200',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            }),
            new Payment({
                value: '300',
                creation_date: (
                    new Date(2000, 1, 3, 3, 4, 4).getTime() / 1000
                ).toString()
            })
        ];

        const filter = getDefaultFilter();
        filter.maximumAmount = 250;

        const filteredActivities = ActivityFilterUtils.filterActivities(
            activities,
            filter
        );

        expect(filteredActivities.map((a) => Number(a.getAmount))).toEqual([
            100, 200
        ]);
    });

    // Test cases for keysend filtering
    it('supports filtering keysend payments and invoices', () => {
        const activities: any[] = [
            new Payment({
                value: '100',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        status: 'SUCCEEDED',
                        route: {
                            total_amt: 100,
                            hops: [
                                {
                                    custom_records: {
                                        '34349334': 'test message'
                                    }
                                }
                            ]
                        }
                    }
                ]
            }),
            new Payment({
                value: '200',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 6).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        status: 'SUCCEEDED',
                        route: {
                            total_amt: 200,
                            hops: [
                                {
                                    custom_records: {
                                        '5482373484': 'test preimage'
                                    }
                                }
                            ]
                        }
                    }
                ]
            }),
            new Payment({
                value: '300',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            }),
            new Invoice({
                value: '400',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        custom_records: {
                            '34349334': 'test message'
                        }
                    }
                ]
            }),
            new Invoice({
                value: '500',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 6).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        custom_records: {
                            '5482373484': 'test preimage'
                        }
                    }
                ]
            }),
            new Invoice({
                value: '600',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString()
            })
        ];
        const filter = getDefaultFilter();
        filter.keysend = false;

        const filteredActivities = ActivityFilterUtils.filterActivities(
            activities,
            filter
        );

        expect(filteredActivities.map((a) => a.getAmount)).toEqual([
            '300',
            600
        ]);
    });

    //    test case for Memo Filter
    it('supports filtering by memo', () => {
        const activities: any[] = [
            {
                getNote: 'Payment for invoice'
            },
            {
                getNote: 'Refund issued'
            },
            {
                getNote: 'Monthly subscription'
            }
        ];

        const filter = getDefaultFilter();
        filter.memo = 'invoice';

        const filteredActivities = ActivityFilterUtils.filterActivities(
            activities,
            filter
        );

        expect(filteredActivities.length).toBe(1);
        expect(
            'getNote' in filteredActivities[0] && filteredActivities[0].getNote
        ).toBe('Payment for invoice');
    });

    // Test case for Keysend Filter
    it('supports filtering by keysend', () => {
        const activities: any[] = [
            new Payment({
                value: '100',
                creation_date: (
                    new Date(2000, 1, 1, 3, 4, 5).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        status: 'SUCCEEDED',
                        route: {
                            total_amt: 100,
                            hops: [
                                {
                                    custom_records: {
                                        '34349334':
                                            'Keysend payment with message'
                                    }
                                }
                            ]
                        }
                    }
                ]
            }),
            new Payment({
                value: '200',
                creation_date: (
                    new Date(2000, 1, 2, 3, 4, 4).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        status: 'SUCCEEDED',
                        route: {
                            total_amt: 200,
                            hops: [
                                {
                                    custom_records: {
                                        '5482373484': 'Keysend preimage'
                                    }
                                }
                            ]
                        }
                    }
                ]
            }),
            new Invoice({
                value: '400',
                creation_date: (
                    new Date(2000, 1, 4, 3, 4, 4).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        custom_records: {
                            '34349334': 'Keysend invoice with message'
                        }
                    }
                ]
            }),
            new Invoice({
                value: '500',
                creation_date: (
                    new Date(2000, 1, 5, 3, 4, 4).getTime() / 1000
                ).toString(),
                htlcs: [
                    {
                        custom_records: {
                            '5482373484': 'Keysend invoice preimage'
                        }
                    }
                ]
            }),
            new Payment({
                value: '600',
                creation_date: (
                    new Date(2000, 1, 6, 3, 4, 4).getTime() / 1000
                ).toString()
            }),
            new Invoice({
                value: '700',
                creation_date: (
                    new Date(2000, 1, 7, 3, 4, 4).getTime() / 1000
                ).toString(),
                htlcs: []
            })
        ];

        const filter = getDefaultFilter();
        filter.keysend = false;

        const filteredActivities = ActivityFilterUtils.filterActivities(
            activities,
            filter
        );

        // Should only include non-keysend activities
        expect(filteredActivities.length).toBe(2);
        expect(filteredActivities.map((a) => a.getAmount)).toEqual([
            '600',
            700
        ]);
    });

    it('hides in-flight CDK melts unless in-transit payments are shown', () => {
        const cdkMelt = {
            direction: 'outgoing' as const,
            fee: 1,
            mint_url: 'https://mint.example.com',
            timestamp: 1756200000,
            quote_id: 'quote-1'
        };
        const activities: any[] = [
            CashuPayment.fromCDKTransaction({
                ...cdkMelt,
                id: 'settled',
                amount: 200,
                state: 'Completed'
            }),
            CashuPayment.fromCDKTransaction({
                ...cdkMelt,
                id: 'in-flight',
                amount: 300,
                state: 'Pending'
            })
        ];

        const filter = getDefaultFilter();
        filter.inTransit = false;
        expect(
            ActivityFilterUtils.filterActivities(activities, filter).map(
                (a) => a.getAmount
            )
        ).toEqual([200]);

        filter.inTransit = true;
        expect(
            ActivityFilterUtils.filterActivities(activities, filter).map(
                (a) => a.getAmount
            )
        ).toEqual([200, 300]);
    });

    describe('splices', () => {
        const activities = () => [
            new Splice({
                txid: 'splice-txid',
                initiator: 'local',
                direction: 'in',
                amountSats: 100000,
                startedAt: 0,
                status: 'locked'
            }),
            new Transaction({ amount: -5000, time_stamp: '0' })
        ];

        it('lists splices by default', () => {
            const filtered = ActivityFilterUtils.filterActivities(
                activities(),
                getDefaultFilter()
            );

            expect(filtered.some((a) => a instanceof Splice)).toBe(true);
        });

        it('hides splices when their filter is off', () => {
            const filter = getDefaultFilter();
            filter.splices = false;

            const filtered = ActivityFilterUtils.filterActivities(
                activities(),
                filter
            );

            expect(filtered.some((a) => a instanceof Splice)).toBe(false);
            expect(filtered.some((a) => a instanceof Transaction)).toBe(true);
        });

        it('keeps splices when on-chain, sent or received is off', () => {
            const filter = getDefaultFilter();
            filter.onChain = false;
            filter.sent = false;
            filter.received = false;

            const filtered = ActivityFilterUtils.filterActivities(
                activities(),
                filter
            );

            expect(filtered).toHaveLength(1);
            expect(filtered[0]).toBeInstanceOf(Splice);
        });

        describe('hideTransactionsShownAsSplices', () => {
            const spliceItems = () => [
                new Splice({
                    txid: 'splice-txid',
                    initiator: 'local',
                    direction: 'in',
                    amountSats: 100000,
                    startedAt: 0,
                    status: 'locked'
                }),
                new Transaction({
                    tx_hash: 'splice-txid',
                    amount: -100250,
                    time_stamp: '0'
                }),
                new Transaction({
                    tx_hash: 'other-txid',
                    amount: -5000,
                    time_stamp: '0'
                })
            ];

            it("leaves out a listed splice's own transaction", () => {
                const shown =
                    ActivityFilterUtils.hideTransactionsShownAsSplices(
                        spliceItems()
                    );

                expect(shown).toHaveLength(2);
                expect(shown[0]).toBeInstanceOf(Splice);
                expect((shown[1] as Transaction).tx).toBe('other-txid');
            });

            it('keeps the transaction when splices are filtered out', () => {
                const filter = getDefaultFilter();
                filter.splices = false;

                const shown =
                    ActivityFilterUtils.hideTransactionsShownAsSplices(
                        ActivityFilterUtils.filterActivities(
                            spliceItems(),
                            filter
                        )
                    );

                expect(
                    shown.map((activity) => (activity as Transaction).tx)
                ).toEqual(['splice-txid', 'other-txid']);
            });
        });
    });

    const getDefaultFilter = () =>
        ({
            lightning: true,
            onChain: true,
            cashu: true,
            splices: true,
            sent: true,
            received: true,
            unpaid: true,
            unconfirmed: true,
            minimumAmount: 0,
            memo: '',
            keysend: true
        } as Filter);
});
