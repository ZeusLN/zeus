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
            const payments = (...amounts: any[]) =>
                amounts.map((amount_msat, i) => ({
                    quote_id: `q${i + 1}`,
                    mint_url: 'https://mint.test',
                    amount_msat
                }));

            const setUp = (paid: any[]) => {
                const store = newStore();
                store.paid = paid;
                jest.spyOn(store, 'status').mockResolvedValue(undefined as any);
                return store;
            };

            // a finished batch starts the hold timer
            beforeEach(() => jest.useFakeTimers());
            afterEach(() => jest.useRealTimers());

            it('counts every redeemed payment and its amount', async () => {
                const store = setUp(payments(1000, 2000, 3000));
                jest.spyOn(store, 'redeemCashu').mockResolvedValue(true);

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllTotal).toBe(3);
                expect(store.redeemAllRedeemed).toBe(3);
                expect(store.redeemAllAmountMsat).toBe(6000);
            });

            it('updates the count after each payment', async () => {
                const store = setUp(payments(1000, 2000, 3000));
                const seen: number[][] = [];
                jest.spyOn(store, 'redeemCashu').mockImplementation(
                    async () => {
                        seen.push([
                            store.redeemAllRedeemed,
                            store.redeemAllAmountMsat,
                            store.redeemAllTotal
                        ]);
                        return true;
                    }
                );

                await store.redeemAllOpenPaymentsCashu();

                // oldest (last in the list) first
                expect(seen).toEqual([
                    [0, 0, 3],
                    [1, 3000, 3],
                    [2, 5000, 3]
                ]);
            });

            it('does not count a payment whose redeem failed', async () => {
                const store = setUp(payments(1000, 2000, 3000));
                jest.spyOn(store, 'redeemCashu').mockImplementation(
                    async (quote_id: string) => {
                        // redeemCashu clears the error at the start of
                        // every call and records a handled failure in it
                        store.error = quote_id === 'q2';
                        return true;
                    }
                );

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(4000);
            });

            it('does not count a payment rejected for its mint', async () => {
                const store = setUp(payments(1000, 2000, 3000));
                jest.spyOn(store, 'redeemCashu').mockImplementation(
                    async (quote_id: string) => quote_id !== 'q3'
                );

                await store.redeemAllOpenPaymentsCashu(true);

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(3000);
            });

            it('does not count a payment that threw, and keeps counting the rest', async () => {
                const store = setUp(payments(1000, 2000, 3000));
                jest.spyOn(store, 'redeemCashu').mockImplementation(
                    async (quote_id: string) => {
                        if (quote_id === 'q3') throw new Error('boom');
                        return true;
                    }
                );

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(2);
                expect(store.redeemAllAmountMsat).toBe(3000);
            });

            it('counts a payment with a missing or non-numeric amount as 0 msat', async () => {
                const store = setUp(payments(undefined, 'abc', 2000));
                jest.spyOn(store, 'redeemCashu').mockResolvedValue(true);

                await store.redeemAllOpenPaymentsCashu();

                expect(store.redeemAllRedeemed).toBe(3);
                expect(store.redeemAllAmountMsat).toBe(2000);
            });

            it('keeps the total on screen for a while after a multi-payment batch', async () => {
                const store = setUp(payments(1000, 2000));
                jest.spyOn(store, 'redeemCashu').mockResolvedValue(true);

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
                const store = setUp(payments(1000));
                jest.spyOn(store, 'redeemCashu').mockResolvedValue(true);

                await store.redeemAllOpenPaymentsCashu();

                expect(store.showRedeemAllTotal).toBe(false);
            });

            it('does not hold the total when nothing was redeemed', async () => {
                const store = setUp(payments(1000, 2000));
                jest.spyOn(store, 'redeemCashu').mockImplementation(
                    async () => {
                        store.error = true;
                        return true;
                    }
                );

                await store.redeemAllOpenPaymentsCashu();

                expect(store.showRedeemAllTotal).toBe(false);
            });

            it('starts a new batch from zero and drops the previous hold', async () => {
                const store = setUp(payments(1000, 2000));
                const redeem = jest
                    .spyOn(store, 'redeemCashu')
                    .mockResolvedValue(true);
                await store.redeemAllOpenPaymentsCashu();
                expect(store.showRedeemAllTotal).toBe(true);

                store.paid = payments(5000, 6000, 7000);
                const seen: boolean[] = [];
                redeem.mockImplementation(async () => {
                    seen.push(store.showRedeemAllTotal);
                    return true;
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
                const store = setUp(payments(1000, 2000));
                jest.spyOn(store, 'redeemCashu').mockResolvedValue(true);
                await store.redeemAllOpenPaymentsCashu();

                store.reset();

                expect(store.showRedeemAllTotal).toBe(false);
                expect(store.redeemAllTotal).toBe(0);
                expect(store.redeemAllRedeemed).toBe(0);
                expect(store.redeemAllAmountMsat).toBe(0);
                expect(jest.getTimerCount()).toBe(0);
            });

            it('does not count a payment that finishes after a reset', async () => {
                const store = setUp(payments(1000, 2000));
                let finish: (v: boolean) => void = () => {};
                jest.spyOn(store, 'redeemCashu').mockImplementation(
                    () =>
                        new Promise<boolean>((resolve) => {
                            finish = resolve;
                        })
                );

                const run = store.redeemAllOpenPaymentsCashu();
                await Promise.resolve();
                store.reset();
                finish(true);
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
