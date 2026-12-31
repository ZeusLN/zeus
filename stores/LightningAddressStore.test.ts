jest.mock('react-native-blob-util', () => ({ fetch: jest.fn() }));
jest.mock('react-native-notifications', () => ({
    Notifications: { postLocalNotification: jest.fn() }
}));
jest.mock('socket.io-client', () => ({ io: jest.fn() }));
jest.mock('nostr-tools', () => ({
    getPublicKey: jest.fn(),
    SimplePool: jest.fn()
}));
jest.mock('./CashuStore', () => ({}));
jest.mock('./NodeInfoStore', () => ({}));
jest.mock('./SettingsStore', () => ({}));
jest.mock('../utils/BackendUtils', () => ({}));
jest.mock('../utils/LocaleUtils');
jest.mock('../storage', () => ({
    getItem: jest.fn().mockResolvedValue(null),
    setItem: jest.fn().mockResolvedValue(true),
    removeItem: jest.fn().mockResolvedValue(true)
}));

import ReactNativeBlobUtil from 'react-native-blob-util';
import { Notifications } from 'react-native-notifications';
import Storage from '../storage';
import { io } from 'socket.io-client';
import LightningAddressStore, {
    HASHES_STORAGE_STRING,
    REDEEM_ALL_TOTAL_HOLD_MS
} from './LightningAddressStore';

// A finished Redeem All batch starts a hold timer; reset every store after
// each test so no timer outlives it
const createdStores: LightningAddressStore[] = [];
afterEach(() => createdStores.splice(0).forEach((store) => store.reset()));

const newStore = (settings: any = {}) => {
    const store = new LightningAddressStore(
        {
            cashuWallets: { 'https://mint.test': { pubkey: '02ab' } }
        } as any,
        { nodeInfo: { identity_pubkey: '03cd' } } as any,
        {
            settings,
            updateSettings: jest.fn().mockResolvedValue(undefined),
            updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
        } as any
    );
    createdStores.push(store);
    return store;
};

const flushPromises = () => new Promise((resolve) => setImmediate(resolve));

describe('LightningAddressStore', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => jest.restoreAllMocks());

    describe('status', () => {
        const mockStatusResponse = (data: any) =>
            (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({
                    success: true,
                    handle: 'satoshi',
                    domain: 'zeuspay.com',
                    minimumSats: 1,
                    ...data
                })
            });

        const statusStore = () => {
            const store = newStore();
            jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
                verification: 'v',
                signature: 's'
            });
            return store;
        };

        it('keeps open payments for a Cashu address', async () => {
            const store = statusStore();
            const paid = [
                {
                    quote_id: 'q1',
                    mint_url: 'https://mint.test',
                    amount_msat: 1000
                }
            ];
            mockStatusResponse({ addressType: 'cashu', paid });

            await store.status();

            expect(store.paid).toEqual(paid);
            expect(store.lightningAddressType).toBe('cashu');
            expect(store.lightningAddress).toBe('satoshi@zeuspay.com');
            expect(store.minimumSats).toBe(1);
            expect(store.loading).toBe(false);
        });

        it('drops held payments for a retired Zaplocker address and submits no hashes', async () => {
            const store = statusStore();
            mockStatusResponse({
                addressType: 'zaplocker',
                results: 0,
                paid: [{ hash: 'h1', amount_msat: 1000, hodl: 'lnbc1' }]
            });

            await store.status();

            expect(store.paid).toEqual([]);
            expect(store.lightningAddressType).toBe('zaplocker');
            expect(ReactNativeBlobUtil.fetch).toHaveBeenCalledTimes(1);
            expect(
                (ReactNativeBlobUtil.fetch as jest.Mock).mock.calls[0][1]
            ).toBe('https://zeuspay.com/api/lnurl/status');
        });

        it('sets no open payments for an NWC address without a paid list', async () => {
            const store = statusStore();
            mockStatusResponse({ addressType: 'nwc' });

            await store.status();

            expect(store.paid).toEqual([]);
            expect(store.lightningAddressType).toBe('nwc');
        });

        it('keeps only the object entries of a Cashu paid list', async () => {
            const store = statusStore();
            const payment = {
                quote_id: 'q1',
                mint_url: 'https://mint.test',
                amount_msat: 1000
            };
            mockStatusResponse({
                addressType: 'cashu',
                paid: [null, 1, 'x', ['q0'], payment]
            });

            await store.status();

            expect(store.paid).toEqual([payment]);
        });

        it.each([
            ['an object', {}],
            ['a string', 'x'],
            ['a number', 5],
            ['null', null],
            ['missing', undefined]
        ])(
            'stores no open payments when paid is %s',
            async (_name: string, paid: any) => {
                const store = statusStore();
                mockStatusResponse({ addressType: 'cashu', paid });

                await store.status();

                expect(store.paid).toEqual([]);
            }
        );

        it('lets Redeem All finish after a paid value that is not an array', async () => {
            const store = statusStore();
            mockStatusResponse({ addressType: 'cashu', paid: {} });
            await store.status();
            const redeem = jest
                .spyOn(store, 'redeemCashu')
                .mockResolvedValue(true);

            await expect(
                store.redeemAllOpenPaymentsCashu(true)
            ).resolves.toBeUndefined();
            // the status call at the end of Redeem All
            await flushPromises();

            expect(redeem).not.toHaveBeenCalled();
            expect(store.redeemingAll).toBe(false);
        });

        const quotePayment = {
            quote_id: 'q1',
            mint_url: 'https://mint.test',
            amount_msat: 1000
        };

        it.each([
            ['no fields', {}],
            [
                'no quote id',
                { mint_url: 'https://mint.test', amount_msat: 1000 }
            ],
            [
                'a number as quote id',
                {
                    quote_id: 5,
                    mint_url: 'https://mint.test',
                    amount_msat: 1000
                }
            ],
            [
                'an empty quote id',
                {
                    quote_id: '',
                    mint_url: 'https://mint.test',
                    amount_msat: 1000
                }
            ]
        ])(
            'drops a Cashu paid entry with %s',
            async (_name: string, entry: any) => {
                const store = statusStore();
                mockStatusResponse({
                    addressType: 'cashu',
                    paid: [entry, quotePayment]
                });

                await store.status();

                expect(store.paid).toEqual([quotePayment]);
            }
        );

        // the lower limit of the rule: an entry with a quote id stays even
        // with no other field, because the user can still delete it
        it('keeps a Cashu paid entry that has only a quote id', async () => {
            const store = statusStore();
            mockStatusResponse({
                addressType: 'cashu',
                paid: [{ quote_id: 'q2' }]
            });

            await store.status();

            expect(store.paid).toEqual([{ quote_id: 'q2' }]);
        });

        it('records the error and rethrows when the server rejects the call', async () => {
            const store = statusStore();
            (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
                info: () => ({ status: 400 }),
                json: () => ({ success: false, error: 'invalid signature' })
            });

            await expect(store.status()).rejects.toBe('invalid signature');

            expect(store.error).toBe(true);
            expect(store.error_msg).toBe('invalid signature');
            expect(store.loading).toBe(false);
        });
    });

    describe('preference saves', () => {
        it('counts pending saves and ends them', () => {
            const store = newStore();
            const first = store.beginPreferenceSave();
            const second = store.beginPreferenceSave();
            expect(store.preferenceSaves).toBe(2);
            store.endPreferenceSave(first);
            store.endPreferenceSave(second);
            expect(store.preferenceSaves).toBe(0);
        });

        it('keeps and clears unsaved values', () => {
            const store = newStore();
            const generation = store.beginPreferenceSave();
            store.setPreferenceUnsaved(generation, 'allowComments', true, true);
            expect(store.unsavedPreferences).toEqual({ allowComments: true });
            store.setPreferenceUnsaved(generation, 'allowComments', false);
            expect(store.unsavedPreferences).toEqual({});
        });

        it('drops pending saves and unsaved values on reset', () => {
            const store = newStore();
            const generation = store.beginPreferenceSave();
            store.setPreferenceUnsaved(generation, 'allowComments', true, true);
            store.reset();
            expect(store.preferenceSaves).toBe(0);
            expect(store.unsavedPreferences).toEqual({});
        });

        it('ignores a save from before reset', () => {
            const store = newStore();
            const stale = store.beginPreferenceSave();
            store.reset();
            const current = store.beginPreferenceSave();
            store.endPreferenceSave(stale);
            store.setPreferenceUnsaved(stale, 'allowComments', true, true);
            expect(store.preferenceSaves).toBe(1);
            expect(store.unsavedPreferences).toEqual({});
            store.endPreferenceSave(current);
            expect(store.preferenceSaves).toBe(0);
        });
    });

    describe('redeemAllOpenPaymentsCashu', () => {
        it('redeems oldest first and only checks the mint on the last payment', async () => {
            const store = newStore();
            store.paid = [
                {
                    quote_id: 'q3',
                    mint_url: 'https://mint.test',
                    amount_msat: 3000
                },
                {
                    quote_id: 'q2',
                    mint_url: 'https://mint.test',
                    amount_msat: 2000
                },
                {
                    quote_id: 'q1',
                    mint_url: 'https://mint.test',
                    amount_msat: 1000
                }
            ];
            const redeem = jest
                .spyOn(store, 'redeemCashu')
                .mockResolvedValue(true);
            const status = jest
                .spyOn(store, 'status')
                .mockResolvedValue(undefined as any);

            await store.redeemAllOpenPaymentsCashu(true);

            expect(redeem.mock.calls).toEqual([
                ['q1', 'https://mint.test', 1000, true, true, true],
                ['q2', 'https://mint.test', 2000, true, true, true],
                ['q3', 'https://mint.test', 3000, true, true, false]
            ]);
            expect(status).toHaveBeenCalledWith(true);
            expect(store.redeemingAll).toBe(false);
        });

        describe('progress', () => {
            const MINT = 'https://mint.test';
            const UNTRUSTED_MINT = 'https://untrusted.mint';

            const payments = (...amounts: any[]) =>
                amounts.map((amount_msat, i) => ({
                    quote_id: `q${i + 1}`,
                    mint_url: MINT,
                    amount_msat
                }));

            const setUp = (paid: any[]) => {
                const checkInvoicePaid = jest
                    .fn()
                    .mockResolvedValue({ isPaid: false });
                const cashuStore: any = {
                    checkInvoicePaid,
                    receiveTokenCDK: jest.fn(),
                    decodeTokenCDK: jest.fn(),
                    mintUrls: [MINT]
                };
                const store = new LightningAddressStore(
                    cashuStore,
                    { nodeInfo: { identity_pubkey: '03cd' } } as any,
                    {
                        settings: { lightningAddress: { mintUrl: MINT } }
                    } as any
                );
                createdStores.push(store);
                store.paid = paid;
                jest.spyOn(store, 'status').mockResolvedValue(undefined as any);
                const callRedeemEndpoint = jest
                    .spyOn(store as any, 'callRedeemEndpoint')
                    .mockResolvedValue({ success: true });
                return {
                    store,
                    checkInvoicePaid,
                    cashuStore,
                    callRedeemEndpoint
                };
            };

            const mintQuote = (amtSat: number) => ({
                isPaid: true,
                minted: true,
                amtSat
            });

            // a finished batch starts the hold timer
            beforeEach(() => {
                jest.useFakeTimers();
                jest.spyOn(console, 'warn').mockImplementation(() => {});
            });
            afterEach(() => jest.useRealTimers());

            it('counts every redeemed payment and its credited amount', async () => {
                const { store, checkInvoicePaid } = setUp(
                    payments(1000, 2000, 3000)
                );
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    mintQuote(Number(quoteId.slice(1)))
                );

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllTotal).toBe(3);
                expect(store.redeemAllRedeemed).toBe(3);
                expect(store.redeemAllAmountMsat).toBe(6000);
            });

            it('updates the count after each payment', async () => {
                const { store, checkInvoicePaid } = setUp(
                    payments(1000, 2000, 3000)
                );
                const seen: number[][] = [];
                checkInvoicePaid.mockImplementation(async (quoteId: string) => {
                    seen.push([
                        store.redeemAllRedeemed,
                        store.redeemAllAmountMsat,
                        store.redeemAllTotal
                    ]);
                    return mintQuote(Number(quoteId.slice(1)));
                });

                await store.redeemAllOpenPaymentsCashu();

                // oldest (last in the list) first
                expect(seen).toEqual([
                    [0, 0, 3],
                    [1, 3000, 3],
                    [2, 5000, 3]
                ]);
            });

            it('accumulates the mint credited amount rather than the server list amount', async () => {
                const { store, checkInvoicePaid } = setUp(payments(5000, 5000));
                checkInvoicePaid.mockResolvedValue(mintQuote(4));

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(8000);
            });

            it('counts and accumulates a server-returned token received via receiveTokenCDK', async () => {
                const {
                    store,
                    checkInvoicePaid,
                    cashuStore,
                    callRedeemEndpoint
                } = setUp(payments(5000, 5000));
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    quoteId === 'q1'
                        ? mintQuote(3)
                        : { isPaid: true, minted: false }
                );
                callRedeemEndpoint.mockImplementation(async (quoteId: any) =>
                    quoteId === 'q2'
                        ? { success: true, token: 'cashuBtoken' }
                        : { success: true }
                );
                cashuStore.decodeTokenCDK.mockResolvedValue({ mint_url: MINT });
                cashuStore.receiveTokenCDK.mockResolvedValue(4);

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(7000);
            });

            it('does not count an already-issued quote when no token is returned', async () => {
                const { store, checkInvoicePaid } = setUp(payments(5000, 5000));
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    quoteId === 'q2'
                        ? { isPaid: true, minted: false, amtSat: 5 }
                        : mintQuote(5)
                );

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllTotal).toBe(2);
                expect(store.redeemAllRedeemed).toBe(1);
                expect(store.redeemAllAmountMsat).toBe(5000);
            });

            it('counts a payment even when a concurrent socket quote sets error', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000, 2000));
                let finishQ2: (value: any) => void = () => {};
                checkInvoicePaid.mockImplementation((quoteId: string) => {
                    if (quoteId === 'q2') {
                        return new Promise((resolve) => {
                            finishQ2 = resolve;
                        });
                    }
                    if (quoteId === 'q-socket') {
                        return Promise.resolve({ isPaid: false });
                    }
                    return Promise.resolve(mintQuote(1));
                });

                const batch = store.redeemAllOpenPaymentsCashu();
                await Promise.resolve();

                // an unrelated unpaid socket quote leaves store.error set
                await store.redeemCashu('q-socket', MINT, 9000, true, true);
                expect(store.error).toBe(true);

                finishQ2(mintQuote(2));
                await batch;

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(3000);
            });

            it('does not count a payment whose redeem failed', async () => {
                const { store, checkInvoicePaid } = setUp(
                    payments(1000, 2000, 3000)
                );
                checkInvoicePaid.mockImplementation(async (quoteId: string) => {
                    if (quoteId === 'q2') return { isPaid: false };
                    return mintQuote(Number(quoteId.slice(1)));
                });

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(4000);
            });

            it('does not count a payment rejected for its mint', async () => {
                const { store, checkInvoicePaid } = setUp([
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 },
                    { quote_id: 'q2', mint_url: MINT, amount_msat: 2000 },
                    {
                        quote_id: 'q3',
                        mint_url: UNTRUSTED_MINT,
                        amount_msat: 3000
                    }
                ]);
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    mintQuote(Number(quoteId.slice(1)))
                );

                await store.redeemAllOpenPaymentsCashu(true);

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(3000);
            });

            it('does not count a payment that threw, and keeps counting the rest', async () => {
                const { store, checkInvoicePaid } = setUp(
                    payments(1000, 2000, 3000)
                );
                checkInvoicePaid.mockImplementation(async (quoteId: string) => {
                    if (quoteId === 'q3') throw new Error('boom');
                    return mintQuote(Number(quoteId.slice(1)));
                });

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(3000);
            });

            it('does not count a minted response with a missing or non-positive amount', async () => {
                const { store, checkInvoicePaid } = setUp(
                    payments(1000, 2000, 3000)
                );
                checkInvoicePaid.mockImplementation(async (quoteId: string) => {
                    if (quoteId === 'q1') return { isPaid: true, minted: true };
                    if (quoteId === 'q2') {
                        return { isPaid: true, minted: true, amtSat: 0 };
                    }
                    return mintQuote(3);
                });

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(1);
                expect(store.redeemAllAmountMsat).toBe(3000);
            });

            it('reuses the active batch when Redeem All is called concurrently', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000, 2000));
                let finishQ2: (value: any) => void = () => {};
                checkInvoicePaid.mockImplementation((quoteId: string) => {
                    if (quoteId === 'q2') {
                        return new Promise((resolve) => {
                            finishQ2 = resolve;
                        });
                    }
                    return Promise.resolve(mintQuote(1));
                });

                const auto = store.redeemAllOpenPaymentsCashu(true);
                const manual = store.redeemAllOpenPaymentsCashu();

                expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
                expect(store.redeemingAll).toBe(true);

                finishQ2(mintQuote(2));
                await Promise.all([auto, manual]);

                expect(checkInvoicePaid).toHaveBeenCalledTimes(2);
                expect(store.redeemAllTotal).toBe(2);
                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(3000);
                expect(store.redeemingAll).toBe(false);
                expect(store.showRedeemAllTotal).toBe(true);
                expect(jest.getTimerCount()).toBe(1);
            });

            it('surfaces a mint rejection to a manual caller joining an automatic batch', async () => {
                // Processed in reverse, so q1 runs first and stays pending
                // while the manual caller joins, then q2 hits the mint check.
                const { store, checkInvoicePaid } = setUp([
                    {
                        quote_id: 'q2',
                        mint_url: UNTRUSTED_MINT,
                        amount_msat: 2000
                    },
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 }
                ]);
                let finishQ1: (value: any) => void = () => {};
                checkInvoicePaid.mockImplementation(
                    () =>
                        new Promise((resolve) => {
                            finishQ1 = resolve;
                        })
                );

                const auto = store.redeemAllOpenPaymentsCashu(true);
                const manual = store.redeemAllOpenPaymentsCashu();

                expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
                finishQ1(mintQuote(1));
                await Promise.all([auto, manual]);

                expect(store.redeemAllRedeemed).toBe(1);
                expect(store.error).toBe(true);
                expect(store.error_msg).toBe(
                    'stores.LightningAddressStore.Cashu.mintMismatch'
                );
            });

            it('counts confirmed minted sats when callRedeemEndpoint fails after minting', async () => {
                // Processed in reverse: q2 mints 5 sats and fails at the
                // server endpoint; q1 mints 2 sats cleanly. Both credited the
                // wallet, so the batch must report 2 of 2 and 7 sats while
                // preserving the endpoint error on the failing quote.
                const { store, checkInvoicePaid, callRedeemEndpoint } = setUp(
                    payments(2000, 5000)
                );
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    mintQuote(quoteId === 'q2' ? 5 : 2)
                );
                callRedeemEndpoint.mockImplementation(async (quoteId: any) => {
                    if (quoteId === 'q2') throw new Error('endpoint down');
                    return { success: true };
                });

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllTotal).toBe(2);
                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(7000);
                // The later successful quote must not wipe the earlier error.
                expect(store.error).toBe(true);
                expect(store.error_msg).toContain(
                    'stores.LightningAddressStore.Cashu.redeemErr'
                );
            });

            it('counts confirmed minted sats when receiveTokenCDK fails after minting', async () => {
                const {
                    store,
                    checkInvoicePaid,
                    cashuStore,
                    callRedeemEndpoint
                } = setUp(payments(2000, 5000));
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    mintQuote(quoteId === 'q2' ? 5 : 2)
                );
                callRedeemEndpoint.mockImplementation(async (quoteId: any) =>
                    quoteId === 'q2'
                        ? { success: true, token: 'cashuBtoken' }
                        : { success: true }
                );
                cashuStore.decodeTokenCDK.mockResolvedValue({ mint_url: MINT });
                cashuStore.receiveTokenCDK.mockRejectedValue(
                    new Error('token receive failed')
                );

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllTotal).toBe(2);
                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(7000);
                // The later successful quote must not wipe the earlier error.
                expect(store.error).toBe(true);
                expect(store.error_msg).toContain(
                    'stores.LightningAddressStore.Cashu.quotePaymentErr'
                );
            });

            it('keeps mint rejection precedence over quote errors on manual batches and preserves quote errors on automatic batches', async () => {
                // Processed in reverse: q3 is an untrusted mint, q2 fails at
                // the endpoint after minting, q1 succeeds.
                const items = [
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 },
                    { quote_id: 'q2', mint_url: MINT, amount_msat: 2000 },
                    {
                        quote_id: 'q3',
                        mint_url: UNTRUSTED_MINT,
                        amount_msat: 3000
                    }
                ];

                const manual = setUp(items);
                manual.checkInvoicePaid.mockImplementation(
                    async (quoteId: string) =>
                        mintQuote(quoteId === 'q2' ? 2 : 1)
                );
                manual.callRedeemEndpoint.mockImplementation(
                    async (quoteId: any) => {
                        if (quoteId === 'q2') throw new Error('endpoint down');
                        return { success: true };
                    }
                );
                await manual.store.redeemAllOpenPaymentsCashu();
                expect(manual.store.error).toBe(true);
                expect(manual.store.error_msg).toBe(
                    'stores.LightningAddressStore.Cashu.mintMismatch'
                );

                const auto = setUp(items);
                auto.checkInvoicePaid.mockImplementation(
                    async (quoteId: string) =>
                        mintQuote(quoteId === 'q2' ? 2 : 1)
                );
                auto.callRedeemEndpoint.mockImplementation(
                    async (quoteId: any) => {
                        if (quoteId === 'q2') throw new Error('endpoint down');
                        return { success: true };
                    }
                );
                await auto.store.redeemAllOpenPaymentsCashu(true);
                expect(auto.store.error).toBe(true);
                expect(auto.store.error_msg).toContain(
                    'stores.LightningAddressStore.Cashu.redeemErr'
                );
            });

            it('counts confirmed minted sats when an untrusted server token is rejected after minting', async () => {
                const {
                    store,
                    checkInvoicePaid,
                    cashuStore,
                    callRedeemEndpoint
                } = setUp(payments(2000, 5000));
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    mintQuote(quoteId === 'q2' ? 5 : 2)
                );
                callRedeemEndpoint.mockImplementation(async (quoteId: any) =>
                    quoteId === 'q2'
                        ? { success: true, token: 'cashuBuntrusted' }
                        : { success: true }
                );
                cashuStore.decodeTokenCDK.mockResolvedValue({
                    mint_url: UNTRUSTED_MINT
                });

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllTotal).toBe(2);
                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(7000);
                expect(store.error).toBe(true);
                expect(store.error_msg).toBe(
                    'stores.LightningAddressStore.Cashu.mintMismatch'
                );
            });

            it('redeems newly added quotes from this.paid when a concurrent caller joins the batch', async () => {
                const { store, checkInvoicePaid } = setUp([
                    { quote_id: 'q2', mint_url: MINT, amount_msat: 2000 },
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 }
                ]);
                let finishQ1: (value: any) => void = () => {};
                checkInvoicePaid.mockImplementation((quoteId: string) => {
                    if (quoteId === 'q1') {
                        return new Promise((resolve) => {
                            finishQ1 = resolve;
                        });
                    }
                    return Promise.resolve(mintQuote(Number(quoteId.slice(1))));
                });

                const first = store.redeemAllOpenPaymentsCashu(true);
                expect(store.redeemAllTotal).toBe(2);

                // Reconnect catch-up refreshes this.paid with a new quote q3
                // and joins the active batch.
                store.paid = [
                    { quote_id: 'q3', mint_url: MINT, amount_msat: 3000 },
                    { quote_id: 'q2', mint_url: MINT, amount_msat: 2000 },
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 }
                ];
                const joined = store.redeemAllOpenPaymentsCashu(true);

                finishQ1(mintQuote(1));
                await Promise.all([first, joined]);

                expect(
                    checkInvoicePaid.mock.calls.map((call) => call[0])
                ).toEqual(['q1', 'q2', 'q3']);
                expect(store.redeemAllTotal).toBe(3);
                expect(store.redeemAllRedeemed).toBe(3);
                expect(store.redeemAllAmountMsat).toBe(6000);
                expect(store.showRedeemAllTotal).toBe(true);
            });

            it('deduplicates repeated quote ids in this.paid without skewing total or skipMintCheck', async () => {
                const { store, checkInvoicePaid } = setUp([
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 },
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 }
                ]);
                checkInvoicePaid.mockResolvedValue(mintQuote(1));

                await store.redeemAllOpenPaymentsCashu();

                expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
                // skipMintCheck must be false since q1 is the only unique item
                expect(checkInvoicePaid.mock.calls[0][3]).toBe(false);
                expect(store.redeemAllTotal).toBe(1);
                expect(store.redeemAllRedeemed).toBe(1);
                expect(store.showRedeemAllTotal).toBe(false);
            });

            it('starts a fresh batch if a new quote arrives right as the previous batch finishes', async () => {
                const { store, checkInvoicePaid } = setUp([
                    { quote_id: 'q1', mint_url: MINT, amount_msat: 1000 }
                ]);
                let finishQ1: (value: any) => void = () => {};
                checkInvoicePaid.mockImplementation((quoteId: string) => {
                    if (quoteId === 'q1') {
                        return new Promise((resolve) => {
                            finishQ1 = resolve;
                        });
                    }
                    return Promise.resolve(mintQuote(2));
                });

                const first = store.redeemAllOpenPaymentsCashu(true);
                // Schedule a caller immediately after the first batch settles
                // to verify there is no microtask window where
                // redeemAllInFlight is still set after the loop exits.
                const followUp = first.then(() => {
                    store.paid = [
                        { quote_id: 'q2', mint_url: MINT, amount_msat: 2000 }
                    ];
                    return store.redeemAllOpenPaymentsCashu(true);
                });

                finishQ1(mintQuote(1));
                await followUp;

                expect(
                    checkInvoicePaid.mock.calls.map((call) => call[0])
                ).toEqual(['q1', 'q2']);
            });

            it('keeps the total on screen for a while after a multi-payment batch', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000, 2000));
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    mintQuote(Number(quoteId.slice(1)))
                );

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemingAll).toBe(false);
                expect(store.showRedeemAllTotal).toBe(true);

                jest.advanceTimersByTime(REDEEM_ALL_TOTAL_HOLD_MS - 1);
                expect(store.showRedeemAllTotal).toBe(true);

                jest.advanceTimersByTime(1);
                expect(store.showRedeemAllTotal).toBe(false);
                // the final numbers stay readable while the view fades back
                expect(store.redeemAllRedeemed).toBe(2);
            });

            it('does not hold the total for a single payment', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000));
                checkInvoicePaid.mockResolvedValue(mintQuote(1));

                await store.redeemAllOpenPaymentsCashu();

                expect(store.showRedeemAllTotal).toBe(false);
            });

            it('does not hold the total when nothing was redeemed', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000, 2000));
                checkInvoicePaid.mockResolvedValue({ isPaid: false });

                await store.redeemAllOpenPaymentsCashu();

                expect(store.showRedeemAllTotal).toBe(false);
            });

            it('starts a new batch from zero and drops the previous hold', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000, 2000));
                checkInvoicePaid.mockImplementation(async (quoteId: string) =>
                    mintQuote(Number(quoteId.slice(1)))
                );
                await store.redeemAllOpenPaymentsCashu();
                expect(store.showRedeemAllTotal).toBe(true);

                store.paid = payments(5000, 6000, 7000);
                const seen: boolean[] = [];
                checkInvoicePaid.mockImplementation(async (quoteId: string) => {
                    seen.push(store.showRedeemAllTotal);
                    return mintQuote(Number(quoteId.slice(1)) + 4);
                });
                const second = store.redeemAllOpenPaymentsCashu();
                expect(store.redeemAllTotal).toBe(3);
                expect(store.redeemAllRedeemed).toBe(0);
                expect(store.redeemAllAmountMsat).toBe(0);
                await second;

                expect(seen).toEqual([false, false, false]);
                expect(store.redeemAllAmountMsat).toBe(18000);

                // the first batch's timer no longer ends the second hold
                jest.advanceTimersByTime(REDEEM_ALL_TOTAL_HOLD_MS - 1);
                expect(store.showRedeemAllTotal).toBe(true);
                jest.advanceTimersByTime(1);
                expect(store.showRedeemAllTotal).toBe(false);
            });

            it('clears progress and the hold on reset', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000, 2000));
                checkInvoicePaid.mockResolvedValue(mintQuote(1));
                await store.redeemAllOpenPaymentsCashu();

                store.reset();

                expect(store.showRedeemAllTotal).toBe(false);
                expect(store.redeemAllTotal).toBe(0);
                expect(store.redeemAllRedeemed).toBe(0);
                expect(store.redeemAllAmountMsat).toBe(0);
                expect(jest.getTimerCount()).toBe(0);
            });

            it('does not count a payment that finishes after a reset', async () => {
                const { store, checkInvoicePaid } = setUp(payments(1000, 2000));
                let finish: (v: any) => void = () => {};
                checkInvoicePaid.mockImplementation(
                    () =>
                        new Promise((resolve) => {
                            finish = resolve;
                        })
                );

                const run = store.redeemAllOpenPaymentsCashu();
                await Promise.resolve();
                store.reset();
                finish(mintQuote(2));
                await run;

                expect(store.redeemAllRedeemed).toBe(0);
                expect(store.redeemAllAmountMsat).toBe(0);
                expect(store.showRedeemAllTotal).toBe(false);
                expect(jest.getTimerCount()).toBe(0);
            });
        });
    });

    describe('update', () => {
        const updateStore = () => {
            const store = newStore();
            jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
                verification: 'v',
                signature: 's'
            });
            return store;
        };

        const mockUpdateResponse = (status: number, data: any) =>
            (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
                info: () => ({ status }),
                json: () => data
            });

        it('clears local hashes after switching address type', async () => {
            const store = updateStore();
            mockUpdateResponse(200, { success: true });

            await expect(
                store.update({ address_type: 'cashu' })
            ).resolves.toEqual({ success: true });

            expect(Storage.setItem).toHaveBeenCalledWith(
                HASHES_STORAGE_STRING,
                ''
            );
        });

        it('still resolves if clearing local hashes fails', async () => {
            const store = updateStore();
            mockUpdateResponse(200, { success: true });
            (Storage.setItem as jest.Mock).mockRejectedValueOnce(
                new Error('keychain error')
            );

            await expect(
                store.update({ address_type: 'nwc' })
            ).resolves.toEqual({ success: true });
            expect(store.error).toBe(false);
        });

        it('keeps local hashes when the address type is unchanged', async () => {
            const store = updateStore();
            mockUpdateResponse(200, { success: true, handle: 'satoshi' });

            await store.update({ handle: 'satoshi' });

            expect(Storage.setItem).not.toHaveBeenCalledWith(
                HASHES_STORAGE_STRING,
                expect.anything()
            );
        });

        it('keeps local hashes when the server rejects the switch', async () => {
            const store = updateStore();
            mockUpdateResponse(400, { success: false, error: 'rejected' });

            await expect(
                store.update({ address_type: 'cashu' })
            ).rejects.toEqual('rejected');

            expect(Storage.setItem).not.toHaveBeenCalledWith(
                HASHES_STORAGE_STRING,
                expect.anything()
            );
            expect(store.error).toBe(true);
        });
    });

    describe('createCashu', () => {
        const mockCreateResponse = () =>
            (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
                info: () => ({ status: 200 }),
                json: () => ({
                    success: true,
                    handle: 'satoshi',
                    domain: 'zeuspay.com'
                })
            });

        it('resolves and handles a failed push credential update', async () => {
            const store = newStore();
            jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
                verification: 'v',
                signature: 's'
            });
            mockCreateResponse();
            jest.spyOn(store, 'updatePushCredentials').mockRejectedValue(
                new Error('update failed')
            );

            await expect(
                store.createCashu('https://mint.test')
            ).resolves.toEqual({ success: true });
            await flushPromises();

            expect(store.loading).toBe(false);
            expect(console.log).toHaveBeenCalledWith(
                'Failed to update push credentials',
                expect.any(Error)
            );
        });
    });

    describe('redeemCashu', () => {
        const QUOTE = 'quote-1';
        const MINT = 'https://mint.test';
        const transportError = {
            type: 'Network',
            message:
                'Http transport error None: error sending request for url (https://mint.test/v1/keysets)'
        };

        const setup = (cashuStore: any) => {
            const store = new LightningAddressStore(
                {
                    decodeTokenCDK: jest
                        .fn()
                        .mockResolvedValue({ mint_url: MINT }),
                    ...cashuStore
                },
                { nodeInfo: { identity_pubkey: '03cd' } } as any,
                { settings: { lightningAddress: { mintUrl: MINT } } } as any
            );
            jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
                verification: 'v',
                signature: 's'
            });
            jest.spyOn(store, 'status').mockResolvedValue(undefined as any);
            return store;
        };

        const mockRedeemResponse = (status: number, body: any) =>
            (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValue({
                info: () => ({ status }),
                json: () => body
            });

        const redeem = (store: LightningAddressStore) =>
            store.redeemCashu(QUOTE, MINT, 21000, true);

        it('says the mint is unreachable and keeps the cause when the claim step has no connectivity', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockRejectedValue(transportError)
            });

            await expect(redeem(store)).resolves.toBe(true);

            expect(store.error).toBe(true);
            expect(store.redeeming).toBe(false);
            expect(store.error_msg).toBe(
                `stores.LightningAddressStore.Cashu.mintUnreachable: ${transportError.message}`
            );
            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
        });

        it('appends the cause to the generic message for non-network claim failures', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockRejectedValue({
                    type: 'Generic',
                    message: 'Signature verification failed'
                })
            });

            await redeem(store);

            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.quotePaymentErr: Signature verification failed'
            );
        });

        it('extracts the mint detail from a raw FFI error string', async () => {
            const store = setup({
                checkInvoicePaid: jest
                    .fn()
                    .mockRejectedValue(
                        new Error(
                            'CashuDevKit.FfiError.Cdk(code: 20001, errorMessage: "code: 20001, detail: quote not paid")'
                        )
                    )
            });

            await redeem(store);

            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.quotePaymentErr: Quote not paid'
            );
        });

        it('keeps the ZEUS Pay /redeem error instead of overwriting it with the generic message', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockResolvedValue({ isPaid: true })
            });
            mockRedeemResponse(400, {
                success: false,
                error: 'Invoice is not paid'
            });

            await expect(redeem(store)).resolves.toBe(true);

            expect(store.error).toBe(true);
            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.redeemErr: Invoice is not paid'
            );
        });

        it('does not call a /redeem connectivity failure a mint outage', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockResolvedValue({ isPaid: true })
            });
            (ReactNativeBlobUtil.fetch as jest.Mock).mockRejectedValue(
                new Error('Unable to resolve host "zeuspay.com"')
            );

            await redeem(store);

            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.redeemErr: Unable to resolve host "zeuspay.com"'
            );
        });

        it('falls back to the bare prefix when /redeem fails without an error field', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockResolvedValue({ isPaid: true })
            });
            mockRedeemResponse(500, { success: false });

            await redeem(store);

            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.redeemErr'
            );
        });

        it('does not promise a retry when receiving a server token fails after /redeem', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockResolvedValue({ isPaid: true }),
                receiveTokenCDK: jest.fn().mockRejectedValue(transportError)
            });
            mockRedeemResponse(200, { success: true, token: 'cashuB...' });

            await redeem(store);

            expect(store.error_msg).toBe(
                `stores.LightningAddressStore.Cashu.quotePaymentErr: ${transportError.message}`
            );
        });

        it('does not report a redeem failure when the notification throws after /redeem succeeds', async () => {
            (
                Notifications.postLocalNotification as jest.Mock
            ).mockImplementationOnce(() => {
                throw new TypeError('post failed');
            });
            const store = setup({
                checkInvoicePaid: jest.fn().mockResolvedValue({
                    isPaid: true,
                    minted: true,
                    amtSat: 21
                })
            });
            mockRedeemResponse(200, { success: true });

            await expect(
                store.redeemCashu(QUOTE, MINT, 21000, false, true)
            ).resolves.toBe(true);

            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.redeeming).toBe(false);
            expect(console.log).toHaveBeenCalledWith(
                'Error posting payment notification',
                expect.any(TypeError)
            );
            expect(store.status).toHaveBeenCalledWith(true);
        });

        it('clears the error state on success', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockResolvedValue({ isPaid: true })
            });
            mockRedeemResponse(200, { success: true });

            await expect(redeem(store)).resolves.toBe(true);

            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.redeeming).toBe(false);
        });

        it('reports an unpaid quote without a cause suffix', async () => {
            const store = setup({
                checkInvoicePaid: jest.fn().mockResolvedValue({ isPaid: false })
            });

            await redeem(store);

            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.quoteNotPaid'
            );
            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
        });

        it('clears redeeming on reset', async () => {
            let resolveA: (v: any) => void = () => {};
            const store = setup({
                checkInvoicePaid: jest.fn(
                    () =>
                        new Promise((resolve) => {
                            resolveA = resolve;
                        })
                )
            });

            const runA = store.redeemCashu('quote-a', MINT, 21000, true);
            expect(store.redeeming).toBe(true);

            store.reset();
            expect(store.redeeming).toBe(false);

            resolveA({ isPaid: false });
            await runA;
            expect(store.redeeming).toBe(false);
        });

        it('does not overwrite the next wallet state when a pre-reset redeem rejects', async () => {
            let rejectA: (err: any) => void = () => {};
            let resolveB: (v: any) => void = () => {};
            const store = setup({
                checkInvoicePaid: jest.fn((quoteId: string) => {
                    if (quoteId === 'quote-a') {
                        return new Promise((_, reject) => {
                            rejectA = reject;
                        });
                    }
                    return new Promise((resolve) => {
                        resolveB = resolve;
                    });
                })
            });
            mockRedeemResponse(200, { success: true });

            const runA = store.redeemCashu('quote-a', MINT, 21000, true);
            store.reset();
            const runB = store.redeemCashu('quote-b', MINT, 21000, true);
            expect(store.redeeming).toBe(true);

            rejectA(transportError);
            await runA;

            expect(store.redeeming).toBe(true);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');

            resolveB({ isPaid: true, minted: true, amtSat: 21 });
            await runB;
            expect(store.redeeming).toBe(false);
            expect(store.error).toBe(false);
        });

        it('does not overwrite the next wallet state when a pre-reset redeem returns unpaid', async () => {
            let resolveA: (v: any) => void = () => {};
            let resolveB: (v: any) => void = () => {};
            const store = setup({
                checkInvoicePaid: jest.fn((quoteId: string) => {
                    if (quoteId === 'quote-a') {
                        return new Promise((resolve) => {
                            resolveA = resolve;
                        });
                    }
                    return new Promise((resolve) => {
                        resolveB = resolve;
                    });
                })
            });
            mockRedeemResponse(200, { success: true });

            const runA = store.redeemCashu('quote-a', MINT, 21000, true);
            store.reset();
            const runB = store.redeemCashu('quote-b', MINT, 21000, true);

            resolveA({ isPaid: false });
            await runA;

            expect(store.redeeming).toBe(true);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');

            resolveB({ isPaid: true, minted: true, amtSat: 21 });
            await runB;
            expect(store.redeeming).toBe(false);
            expect(store.error).toBe(false);
        });

        it('stops follow-up steps and leaves the next wallet state intact when a pre-reset redeem resolves paid', async () => {
            let resolveA: (v: any) => void = () => {};
            let resolveB: (v: any) => void = () => {};
            const store = setup({
                checkInvoicePaid: jest.fn((quoteId: string) => {
                    if (quoteId === 'quote-a') {
                        return new Promise((resolve) => {
                            resolveA = resolve;
                        });
                    }
                    return new Promise((resolve) => {
                        resolveB = resolve;
                    });
                })
            });

            const runA = store.redeemCashu('quote-a', MINT, 21000, false, true);
            store.reset();
            const runB = store.redeemCashu('quote-b', MINT, 21000, true);

            resolveA({ isPaid: true, minted: true, amtSat: 21 });
            await runA;

            expect(store.redeeming).toBe(true);
            expect(store.error).toBe(false);
            expect(ReactNativeBlobUtil.fetch).not.toHaveBeenCalled();
            expect(Notifications.postLocalNotification).not.toHaveBeenCalled();
            expect(store.status).not.toHaveBeenCalled();

            mockRedeemResponse(200, { success: true });
            resolveB({ isPaid: true, minted: true, amtSat: 21 });
            await runB;
            expect(store.redeeming).toBe(false);
        });

        it('does not process a server token or clear redeeming when reset occurs during /redeem', async () => {
            let resolveRedeemA: (v: any) => void = () => {};
            let resolveB: (v: any) => void = () => {};
            const decodeTokenCDK = jest
                .fn()
                .mockResolvedValue({ mint_url: 'https://untrusted.mint' });
            const receiveTokenCDK = jest.fn();
            const store = setup({
                checkInvoicePaid: jest.fn((quoteId: string) => {
                    if (quoteId === 'quote-a') {
                        return Promise.resolve({ isPaid: true });
                    }
                    return new Promise((resolve) => {
                        resolveB = resolve;
                    });
                }),
                decodeTokenCDK,
                receiveTokenCDK
            });
            (ReactNativeBlobUtil.fetch as jest.Mock).mockImplementationOnce(
                () =>
                    new Promise((resolve) => {
                        resolveRedeemA = resolve;
                    })
            );

            const runA = store.redeemCashu('quote-a', MINT, 21000, false);
            await flushPromises();
            store.reset();
            const runB = store.redeemCashu('quote-b', MINT, 21000, true);

            resolveRedeemA({
                info: () => ({ status: 200 }),
                json: () => ({ success: true, token: 'cashuBtoken' })
            });
            await runA;

            expect(decodeTokenCDK).not.toHaveBeenCalled();
            expect(receiveTokenCDK).not.toHaveBeenCalled();
            expect(store.redeeming).toBe(true);
            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
            expect(store.status).not.toHaveBeenCalled();

            mockRedeemResponse(200, { success: true });
            resolveB({ isPaid: true, minted: true, amtSat: 21 });
            await runB;
            expect(store.redeeming).toBe(false);
        });
    });
});

const CONFIGURED_MINT = 'https://mint.zeusnuts.com';
const LOCAL_MINT = 'https://mint.minibits.cash/Bitcoin';
const ATTACKER_MINT = 'http://attacker-mint.example:3338';

const makeStore = (configuredMintUrl?: string, localMintUrls?: string[]) => {
    const checkInvoicePaid = jest.fn().mockResolvedValue({ isPaid: false });
    const cashuStore: any = {
        checkInvoicePaid,
        receiveTokenCDK: jest.fn(),
        decodeTokenCDK: jest.fn(),
        mintUrls: localMintUrls
    };
    const settingsStore: any = {
        settings: {
            lightningAddress: configuredMintUrl
                ? { mintUrl: configuredMintUrl }
                : {}
        }
    };
    const nodeInfoStore: any = { nodeInfo: {} };
    const store = new LightningAddressStore(
        cashuStore,
        nodeInfoStore,
        settingsStore
    );
    createdStores.push(store);
    return { store, checkInvoicePaid, cashuStore };
};

describe('subscribeUpdatesCashu', () => {
    afterEach(() => jest.restoreAllMocks());
    class FakeSocket {
        connected = false;
        private listeners: Record<string, Array<(...a: any[]) => any>> = {};
        on = jest.fn((evt: string, fn: any) => {
            (this.listeners[evt] = this.listeners[evt] || []).push(fn);
        });
        off = jest.fn((evt: string, fn: any) => {
            this.listeners[evt] = (this.listeners[evt] || []).filter(
                (f) => f !== fn
            );
        });
        emit = jest.fn();
        connect = jest.fn(() => this);
        // socket.io's connect() returns the socket; master chains .connect()
        disconnect = jest.fn();
        fire = async (evt: string) => {
            if (evt === 'connect') this.connected = true;
            await Promise.all((this.listeners[evt] || []).map((f) => f()));
        };
    }

    it('authenticates on every connect, refetching the challenge each time', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        let n = 0;
        const authSpy = jest
            .spyOn(store as any, 'getAuthData')
            .mockImplementation(async () => {
                n += 1;
                return {
                    verification: `challenge-${n}`,
                    signature: `sig-${n}`
                };
            });

        await (store as any).subscribeUpdatesCashu();
        expect(socket.connect).toHaveBeenCalledTimes(1);
        // no one-shot emit: the handler is the only emit site
        expect(socket.emit).not.toHaveBeenCalled();

        // the fail-fast fetch above consumed challenge-1; start the handler's
        // numbering at 1 so the assertions read as before
        n = 0;
        authSpy.mockClear();

        await socket.fire('connect');
        expect(socket.emit).toHaveBeenCalledTimes(1);
        expect(socket.emit).toHaveBeenNthCalledWith(1, 'auth', {
            pubkey: '03cd',
            message: 'challenge-1',
            signature: 'sig-1'
        });

        await socket.fire('connect');
        expect(socket.emit).toHaveBeenCalledTimes(2);

        const first = socket.emit.mock.calls[0][1];
        const second = socket.emit.mock.calls[1][1];
        expect(second.message).not.toBe(first.message);
    });

    it('registers the paid handler and one connect handler per socket', async () => {
        const first = new FakeSocket();
        (io as jest.Mock).mockReturnValue(first);

        const store = newStore();
        jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
            verification: 'c',
            signature: 's'
        });

        await (store as any).subscribeUpdatesCashu();

        const second = new FakeSocket();
        (io as jest.Mock).mockReturnValue(second);
        await (store as any).subscribeUpdatesCashu();

        expect(first.off).toHaveBeenCalledWith('connect', expect.any(Function));
        expect(first.disconnect).toHaveBeenCalledTimes(1);

        expect(
            second.on.mock.calls.filter(([e]) => e === 'connect')
        ).toHaveLength(1);
        expect(second.on.mock.calls.filter(([e]) => e === 'paid')).toHaveLength(
            1
        );
    });

    it('does not authenticate when the wallet generation changes during the connect auth fetch', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        let authCalls = 0;
        const authSpy = jest
            .spyOn(store as any, 'getAuthData')
            .mockImplementation(async () => {
                authCalls += 1;
                // first call: fail-fast fetch in subscribeUpdatesCashu
                // second call: handler fetch on connect — simulate reset()
                if (authCalls === 2) {
                    (store as any).generation += 1;
                }
                return { verification: 'c', signature: 's' };
            });

        await (store as any).subscribeUpdatesCashu();

        const callsBefore = authSpy.mock.calls.length;
        await socket.fire('connect');

        // the handler reached the fetch ...
        expect(authSpy.mock.calls.length).toBe(callsBefore + 1);
        // ... and the generation guard stopped it from emitting
        expect(socket.emit).not.toHaveBeenCalled();
    });

    it('authenticates the latest connect when an earlier connect fetch fails', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        let calls = 0;
        let rejectFirstConnect!: (e: Error) => void;
        const firstConnectFetch = new Promise<never>((_, reject) => {
            rejectFirstConnect = reject;
        });

        jest.spyOn(store as any, 'getAuthData').mockImplementation(async () => {
            calls += 1;
            if (calls === 1) {
                // fail-fast fetch in subscribeUpdatesCashu
                return { verification: 'init', signature: 'init' };
            }
            if (calls === 2) {
                return firstConnectFetch;
            }
            return { verification: 'latest', signature: 'latest' };
        });
        jest.spyOn(console, 'warn').mockImplementation(() => {});

        await (store as any).subscribeUpdatesCashu();

        const first = socket.fire('connect');
        const second = socket.fire('connect');
        await second;

        expect(socket.emit).toHaveBeenCalledTimes(1);
        expect(socket.emit).toHaveBeenCalledWith('auth', {
            pubkey: '03cd',
            message: 'latest',
            signature: 'latest'
        });

        rejectFirstConnect(new Error('offline'));
        await first;

        expect(socket.emit).toHaveBeenCalledTimes(1);
    });

    it('retries auth on failure and emits on the retry', async () => {
        jest.useFakeTimers();
        try {
            const socket = new FakeSocket();
            (io as jest.Mock).mockReturnValue(socket);

            const store = newStore();
            let calls = 0;
            jest.spyOn(store as any, 'getAuthData').mockImplementation(
                async () => {
                    calls += 1;
                    if (calls === 1) {
                        // fail-fast fetch in subscribeUpdatesCashu
                        return { verification: 'init', signature: 'init' };
                    }
                    if (calls === 2) {
                        throw new Error('offline');
                    }
                    return {
                        verification: 'retry-ok',
                        signature: 'retry-sig'
                    };
                }
            );
            jest.spyOn(console, 'warn').mockImplementation(() => {});

            await (store as any).subscribeUpdatesCashu();

            await socket.fire('connect');
            expect(socket.emit).not.toHaveBeenCalled();

            await jest.advanceTimersByTimeAsync(2000);
            await Promise.resolve();

            expect(socket.emit).toHaveBeenCalledTimes(1);
            expect(socket.emit).toHaveBeenCalledWith('auth', {
                pubkey: '03cd',
                message: 'retry-ok',
                signature: 'retry-sig'
            });
        } finally {
            jest.useRealTimers();
        }
    });

    it('cancels the auth retry when the socket disconnects before it fires', async () => {
        jest.useFakeTimers();
        try {
            const socket = new FakeSocket();
            (io as jest.Mock).mockReturnValue(socket);

            const store = newStore();
            let calls = 0;
            jest.spyOn(store as any, 'getAuthData').mockImplementation(
                async () => {
                    calls += 1;
                    if (calls === 1) {
                        return { verification: 'init', signature: 'init' };
                    }
                    if (calls === 2) {
                        throw new Error('offline');
                    }
                    // A retry that runs would emit; used to catch a missing
                    // disconnect handler.
                    return {
                        verification: 'retry-ok',
                        signature: 'retry-sig'
                    };
                }
            );
            jest.spyOn(console, 'warn').mockImplementation(() => {});

            await (store as any).subscribeUpdatesCashu();

            await socket.fire('connect');
            expect(socket.emit).not.toHaveBeenCalled();

            // fire('disconnect') invokes the registered clearRetry handler;
            // it does not set connected = false, so the test isolates
            // clearRetry rather than the !socket.connected guard.
            await socket.fire('disconnect');

            await jest.advanceTimersByTimeAsync(20000);
            await Promise.resolve();

            expect(socket.emit).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it('refreshes open payments via status and redeems on reconnect', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        const payment = {
            quote_id: 'q9',
            mint_url: 'https://mint.test',
            amount_msat: 5000
        };
        store.paid = [];

        const status = jest
            .spyOn(store, 'status')
            .mockImplementation(async () => {
                store.paid = [payment];
            });
        const redeemCashu = jest
            .spyOn(store, 'redeemCashu')
            .mockResolvedValue(true);
        jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
            verification: 'c',
            signature: 's'
        });

        await (store as any).subscribeUpdatesCashu();

        // first connect: no status, no redeem — startup already handles
        // the initial refresh/redeem in the real flow
        await socket.fire('connect');
        expect(status).not.toHaveBeenCalled();
        expect(redeemCashu).not.toHaveBeenCalled();

        // reconnect: status refreshes this.paid, then redeemAll runs
        await socket.fire('connect');
        await flushPromises();

        expect(status).toHaveBeenCalledWith(true);
        expect(redeemCashu).toHaveBeenCalledTimes(1);
        expect(redeemCashu.mock.calls[0][0]).toBe('q9');
    });

    it('redeems a payment fetched by reconnect catch-up while a batch is already running', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        const q1 = {
            quote_id: 'q1',
            mint_url: 'https://mint.test',
            amount_msat: 1000
        };
        const q2 = {
            quote_id: 'q2',
            mint_url: 'https://mint.test',
            amount_msat: 2000
        };
        store.paid = [q1];

        let finishQ1: (v: boolean) => void = () => {};
        const redeemCashu = jest
            .spyOn(store, 'redeemCashu')
            .mockImplementation((quoteId: string) => {
                if (quoteId === 'q1') {
                    return new Promise<boolean>((resolve) => {
                        finishQ1 = resolve;
                    });
                }
                return Promise.resolve(true);
            });
        jest.spyOn(store, 'status').mockImplementation(async () => {
            store.paid = [q2, q1];
        });
        jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
            verification: 'c',
            signature: 's'
        });

        await (store as any).subscribeUpdatesCashu();
        await socket.fire('connect');

        const runningBatch = store.redeemAllOpenPaymentsCashu(true);
        expect(redeemCashu).toHaveBeenCalledTimes(1);
        expect(redeemCashu.mock.calls[0][0]).toBe('q1');

        // Reconnect while q1 is still redeeming: catchUp refreshes this.paid
        // to [q2, q1] and joins the running batch.
        await socket.fire('connect');
        await flushPromises();

        finishQ1(true);
        await runningBatch;
        await flushPromises();

        expect(redeemCashu.mock.calls.map((call) => call[0])).toEqual([
            'q1',
            'q2'
        ]);
    });

    it('does not redeem when status returns no open payments', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        store.paid = [];

        const status = jest.spyOn(store, 'status').mockResolvedValue(undefined);
        const redeemAll = jest
            .spyOn(store, 'redeemAllOpenPaymentsCashu')
            .mockResolvedValue(undefined);
        jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
            verification: 'c',
            signature: 's'
        });

        await (store as any).subscribeUpdatesCashu();

        await socket.fire('connect');
        await socket.fire('connect');
        await flushPromises();

        // one status call on the reconnect; paid is empty, redeemAll skipped
        expect(status).toHaveBeenCalledTimes(1);
        expect(redeemAll).not.toHaveBeenCalled();
    });

    it('does not redeem when the wallet generation changes during the status refresh', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        const payment = {
            quote_id: 'q9',
            mint_url: 'https://mint.test',
            amount_msat: 5000
        };
        store.paid = [];

        jest.spyOn(store, 'status').mockImplementation(async () => {
            // reset() lands while /status is in flight
            (store as any).generation += 1;
            store.paid = [payment];
        });
        const redeemAll = jest
            .spyOn(store, 'redeemAllOpenPaymentsCashu')
            .mockResolvedValue(undefined);
        jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
            verification: 'c',
            signature: 's'
        });

        await (store as any).subscribeUpdatesCashu();

        await socket.fire('connect');
        await socket.fire('connect');
        await flushPromises();

        expect(redeemAll).not.toHaveBeenCalled();
    });

    it('a status failure on reconnect does not trigger an auth retry', async () => {
        jest.useFakeTimers();
        try {
            const socket = new FakeSocket();
            (io as jest.Mock).mockReturnValue(socket);

            const store = newStore();
            store.paid = [];

            jest.spyOn(store, 'status').mockRejectedValue(
                new Error('status offline')
            );
            jest.spyOn(console, 'log').mockImplementation(() => {});
            jest.spyOn(console, 'warn').mockImplementation(() => {});
            const authSpy = jest
                .spyOn(store as any, 'getAuthData')
                .mockResolvedValue({ verification: 'c', signature: 's' });

            await (store as any).subscribeUpdatesCashu();

            await socket.fire('connect');
            const afterFirst = authSpy.mock.calls.length;

            // reconnect: auth succeeds, status fails
            await socket.fire('connect');
            await Promise.resolve();

            // no auth retry should fire; advance past all backoff windows
            await jest.advanceTimersByTimeAsync(20000);
            await Promise.resolve();

            expect(authSpy.mock.calls.length).toBe(afterFirst + 1);
        } finally {
            jest.useRealTimers();
        }
    });

    it('does not redeem open payments when the reconnect auth fetch fails', async () => {
        jest.useFakeTimers();
        try {
            const socket = new FakeSocket();
            (io as jest.Mock).mockReturnValue(socket);

            const store = newStore();
            store.paid = [];

            const status = jest
                .spyOn(store, 'status')
                .mockResolvedValue(undefined);
            let calls = 0;
            jest.spyOn(store as any, 'getAuthData').mockImplementation(
                async () => {
                    calls += 1;
                    if (calls === 1) {
                        return { verification: 'init', signature: 'init' };
                    }
                    if (calls === 2) {
                        return { verification: 'first', signature: 'first' };
                    }
                    throw new Error('offline');
                }
            );
            jest.spyOn(console, 'warn').mockImplementation(() => {});

            await (store as any).subscribeUpdatesCashu();

            await socket.fire('connect');
            expect(status).not.toHaveBeenCalled();

            await socket.fire('connect');
            await Promise.resolve();

            expect(status).not.toHaveBeenCalled();
        } finally {
            jest.useRealTimers();
        }
    });

    it('redeems open payments after a reconnect auth that succeeds on retry', async () => {
        jest.useFakeTimers();
        try {
            const socket = new FakeSocket();
            (io as jest.Mock).mockReturnValue(socket);

            const store = newStore();
            const payment = {
                quote_id: 'q9',
                mint_url: 'https://mint.test',
                amount_msat: 5000
            };
            store.paid = [];

            const status = jest
                .spyOn(store, 'status')
                .mockImplementation(async () => {
                    store.paid = [payment];
                });
            const redeemCashu = jest
                .spyOn(store, 'redeemCashu')
                .mockResolvedValue(true);

            let calls = 0;
            jest.spyOn(store as any, 'getAuthData').mockImplementation(
                async () => {
                    calls += 1;
                    if (calls === 1) {
                        return { verification: 'init', signature: 'init' };
                    }
                    if (calls === 2) {
                        return { verification: 'first', signature: 'first' };
                    }
                    if (calls === 3) {
                        // reconnect auth fails once
                        throw new Error('offline');
                    }
                    // retry succeeds
                    return { verification: 'retry', signature: 'retry' };
                }
            );
            jest.spyOn(console, 'warn').mockImplementation(() => {});

            await (store as any).subscribeUpdatesCashu();

            await socket.fire('connect');
            expect(status).not.toHaveBeenCalled();

            await socket.fire('connect');
            await Promise.resolve();
            expect(status).not.toHaveBeenCalled();

            // advance past the first retry delay (2 s)
            await jest.advanceTimersByTimeAsync(2000);
            await Promise.resolve();
            await Promise.resolve();
            await Promise.resolve();

            expect(status).toHaveBeenCalledWith(true);
            expect(redeemCashu).toHaveBeenCalledTimes(1);
            expect(redeemCashu.mock.calls[0][0]).toBe('q9');
        } finally {
            jest.useRealTimers();
        }
    });

    it('a superseded reconnect does not redeem when its status resolves after a newer connect', async () => {
        const socket = new FakeSocket();
        (io as jest.Mock).mockReturnValue(socket);

        const store = newStore();
        const payment = {
            quote_id: 'q9',
            mint_url: 'https://mint.test',
            amount_msat: 5000
        };
        store.paid = [];

        let resolveStatus1!: () => void;
        let resolveStatus2!: () => void;
        const status1 = new Promise<void>((r) => (resolveStatus1 = r));
        const status2 = new Promise<void>((r) => (resolveStatus2 = r));
        let statusCalls = 0;
        jest.spyOn(store, 'status').mockImplementation(async () => {
            statusCalls += 1;
            if (statusCalls === 1) {
                await status1;
            } else {
                await status2;
            }
            store.paid = [payment];
        });
        const redeemCashu = jest
            .spyOn(store, 'redeemCashu')
            .mockResolvedValue(true);
        jest.spyOn(store as any, 'getAuthData').mockResolvedValue({
            verification: 'c',
            signature: 's'
        });

        await (store as any).subscribeUpdatesCashu();

        // connect 1 (initial): no catch-up
        await socket.fire('connect');
        // connect 2: catch-up awaits status1
        await socket.fire('connect');
        // connect 3: supersedes connect 2, catch-up awaits status2
        await socket.fire('connect');

        // connect 2's /status resolves after connect 3 started — its catch-up
        // must bail at connect !== latestConnect and not redeem
        resolveStatus1();
        await flushPromises();
        expect(redeemCashu).not.toHaveBeenCalled();

        // connect 3's /status resolves — its catch-up redeems once
        resolveStatus2();
        await flushPromises();

        expect(redeemCashu).toHaveBeenCalledTimes(1);
        expect(redeemCashu.mock.calls[0][0]).toBe('q9');
    });
});

describe('LightningAddressStore.redeemCashu mint binding', () => {
    it('refuses to redeem against a mint that is not approved', async () => {
        const { store, checkInvoicePaid } = makeStore(CONFIGURED_MINT, [
            LOCAL_MINT
        ]);

        const result = await store.redeemCashu(
            'attacker-quote-id',
            ATTACKER_MINT,
            21000,
            false,
            true
        );

        expect(result).toBe(false);
        expect(checkInvoicePaid).not.toHaveBeenCalled();
    });

    it('proceeds when the event mint matches the configured mint', async () => {
        const { store, checkInvoicePaid } = makeStore(CONFIGURED_MINT);

        await store.redeemCashu(
            'quote-id',
            CONFIGURED_MINT,
            21000,
            false,
            true
        );

        expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
        expect(checkInvoicePaid.mock.calls[0][1]).toBe(CONFIGURED_MINT);
    });

    it('matches on trailing slash or scheme/host case differences and forwards the configured spelling', async () => {
        const { store, checkInvoicePaid } = makeStore(CONFIGURED_MINT);

        await store.redeemCashu(
            'quote-id',
            `${CONFIGURED_MINT.toUpperCase()}/`,
            21000,
            false,
            true
        );

        expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
        expect(checkInvoicePaid.mock.calls[0][1]).toBe(CONFIGURED_MINT);
    });

    it('treats the URL path as case-sensitive', async () => {
        const { store, checkInvoicePaid } = makeStore(LOCAL_MINT);

        const result = await store.redeemCashu(
            'quote-id',
            'https://mint.minibits.cash/bitcoin',
            21000,
            false,
            true
        );

        expect(result).toBe(false);
        expect(checkInvoicePaid).not.toHaveBeenCalled();
    });

    it('accepts a locally added mint that differs from the configured mint and forwards the local spelling', async () => {
        const { store, checkInvoicePaid } = makeStore(CONFIGURED_MINT, [
            LOCAL_MINT
        ]);

        await store.redeemCashu(
            'quote-id',
            `${LOCAL_MINT}/`,
            21000,
            false,
            true
        );

        expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
        expect(checkInvoicePaid.mock.calls[0][1]).toBe(LOCAL_MINT);
    });

    it('accepts a locally added mint when no mint is configured', async () => {
        const { store, checkInvoicePaid } = makeStore(undefined, [LOCAL_MINT]);

        await store.redeemCashu('quote-id', LOCAL_MINT, 21000, false, true);

        expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
        expect(checkInvoicePaid.mock.calls[0][1]).toBe(LOCAL_MINT);
    });

    it('refuses to redeem when no mint is configured or locally added', async () => {
        const { store, checkInvoicePaid } = makeStore(undefined);

        const result = await store.redeemCashu(
            'quote-id',
            CONFIGURED_MINT,
            21000,
            false,
            true
        );

        expect(result).toBe(false);
        expect(checkInvoicePaid).not.toHaveBeenCalled();
    });

    it('surfaces an error message on a manual redeem of an unapproved mint', async () => {
        const { store } = makeStore(CONFIGURED_MINT);

        const result = await store.redeemCashu(
            'quote-id',
            ATTACKER_MINT,
            21000
        );

        expect(result).toBe(false);
        expect(store.error).toBe(true);
        expect(store.error_msg).toBe(
            'stores.LightningAddressStore.Cashu.mintMismatch'
        );
    });

    it('stays silent on an automatic redeem of an unapproved mint', async () => {
        const { store } = makeStore(CONFIGURED_MINT);

        const result = await store.redeemCashu(
            'quote-id',
            ATTACKER_MINT,
            21000,
            false,
            true // localNotification: automatic socket path
        );

        expect(result).toBe(false);
        expect(store.error).toBe(false);
        expect(store.error_msg).toBe('');
    });

    it.each([12345, { url: CONFIGURED_MINT }, [CONFIGURED_MINT], true, null])(
        'refuses a non-string mint_url (%p) without throwing',
        async (mintUrl) => {
            const { store, checkInvoicePaid } = makeStore(CONFIGURED_MINT);

            const result = await store.redeemCashu(
                'quote-id',
                mintUrl as any,
                21000,
                false,
                true
            );

            expect(result).toBe(false);
            expect(checkInvoicePaid).not.toHaveBeenCalled();
        }
    );

    it('does not clear the redeeming flag of a redeem in progress when refusing', async () => {
        const { store } = makeStore(CONFIGURED_MINT);
        store.redeeming = true;

        await store.redeemCashu('quote-id', ATTACKER_MINT, 21000, false, true);

        expect(store.redeeming).toBe(true);
    });

    it('keeps redeeming the open payments list after a non-string mint_url', async () => {
        const { store, checkInvoicePaid } = makeStore(CONFIGURED_MINT);
        jest.spyOn(store, 'status').mockResolvedValue(undefined as any);
        // Processed in reverse, so the bad item goes first.
        store.paid = [
            { quote_id: 'legit', mint_url: CONFIGURED_MINT, amount_msat: 1000 },
            { quote_id: 'bad', mint_url: 12345 as any, amount_msat: 1000 }
        ];

        await store.redeemAllOpenPaymentsCashu(true);

        expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
        expect(checkInvoicePaid.mock.calls[0][0]).toBe('legit');
        expect(store.redeemingAll).toBe(false);
    });

    describe('Redeem All with an unapproved mint', () => {
        // Processed in reverse, so the rejected item goes first and the
        // legit redeem after it clears the error again.
        const redeemAllStore = () => {
            const ctx = makeStore(CONFIGURED_MINT);
            ctx.checkInvoicePaid.mockResolvedValue({ isPaid: true });
            jest.spyOn(
                ctx.store as any,
                'callRedeemEndpoint'
            ).mockResolvedValue({ success: true });
            jest.spyOn(ctx.store, 'status').mockResolvedValue(undefined as any);
            ctx.store.paid = [
                {
                    quote_id: 'legit',
                    mint_url: CONFIGURED_MINT,
                    amount_msat: 1000
                },
                {
                    quote_id: 'forged',
                    mint_url: ATTACKER_MINT,
                    amount_msat: 1000
                }
            ];
            return ctx;
        };

        it('keeps the mint mismatch error on a manual Redeem All', async () => {
            const { store, checkInvoicePaid } = redeemAllStore();

            await store.redeemAllOpenPaymentsCashu();

            expect(checkInvoicePaid).toHaveBeenCalledTimes(1);
            expect(checkInvoicePaid.mock.calls[0][0]).toBe('legit');
            expect(store.error).toBe(true);
            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.mintMismatch'
            );
            expect(store.redeemingAll).toBe(false);
        });

        it('stays silent on the automatic startup redeem', async () => {
            const { store } = redeemAllStore();

            await store.redeemAllOpenPaymentsCashu(true);

            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
        });

        it('sets no error when every payment is from an approved mint', async () => {
            const { store } = redeemAllStore();
            store.paid = [store.paid[0]];

            await store.redeemAllOpenPaymentsCashu();

            expect(store.error).toBe(false);
            expect(store.error_msg).toBe('');
        });
    });

    describe('server redeem token', () => {
        const paidStore = (tokenMintUrl?: string) => {
            const ctx = makeStore(CONFIGURED_MINT);
            ctx.checkInvoicePaid.mockResolvedValue({ isPaid: true });
            jest.spyOn(
                ctx.store as any,
                'callRedeemEndpoint'
            ).mockResolvedValue({ success: true, token: 'cashuBtoken' });
            if (tokenMintUrl) {
                ctx.cashuStore.decodeTokenCDK.mockResolvedValue({
                    mint_url: tokenMintUrl
                });
            }
            return ctx;
        };

        it('refuses a token from a mint other than the approved mint', async () => {
            const { store, cashuStore } = paidStore(ATTACKER_MINT);

            const result = await store.redeemCashu(
                'quote-id',
                CONFIGURED_MINT,
                21000,
                true
            );

            expect(result).toBe(false);
            expect(cashuStore.decodeTokenCDK).toHaveBeenCalledWith(
                'cashuBtoken'
            );
            expect(cashuStore.receiveTokenCDK).not.toHaveBeenCalled();
            expect(store.redeeming).toBe(false);
            expect(store.error_msg).toBe(
                'stores.LightningAddressStore.Cashu.mintMismatch'
            );
        });

        it('receives a token from the approved mint', async () => {
            const { store, cashuStore } = paidStore(`${CONFIGURED_MINT}/`);

            const result = await store.redeemCashu(
                'quote-id',
                CONFIGURED_MINT,
                21000,
                true
            );

            expect(result).toBe(true);
            expect(cashuStore.receiveTokenCDK).toHaveBeenCalledTimes(1);
            expect(cashuStore.receiveTokenCDK.mock.calls[0][0]).toBe(
                'cashuBtoken'
            );
        });

        it('does not receive a token that fails to decode', async () => {
            const { store, cashuStore } = paidStore();
            cashuStore.decodeTokenCDK.mockRejectedValue(
                new Error('invalid token')
            );

            await store.redeemCashu('quote-id', CONFIGURED_MINT, 21000, true);

            expect(cashuStore.receiveTokenCDK).not.toHaveBeenCalled();
            expect(store.redeeming).toBe(false);
            expect(store.error).toBe(true);
        });
    });
});
