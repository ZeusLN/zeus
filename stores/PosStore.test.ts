// PosStore pulls in native-backed modules through its imports; stub them so the
// arithmetic can be exercised in isolation.
jest.mock('react-native-blob-util', () => ({ fetch: jest.fn() }));
jest.mock('../storage', () => ({
    __esModule: true,
    default: { getItem: jest.fn(async () => null), setItem: jest.fn() }
}));
jest.mock('./SettingsStore', () => ({
    PosEnabled: {
        Disabled: 'disabled',
        Square: 'square',
        Standalone: 'standalone'
    }
}));
jest.mock('./Stores', () => ({
    __esModule: true,
    fiatStore: { formatAmountForDisplay: (v: string) => `$${v}` }
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: { supportsCashuWallet: () => false }
}));
jest.mock('../utils/LocaleUtils');

import ReactNativeBlobUtil from 'react-native-blob-util';
import Storage from '../storage';
import PosStore, { POS_STANDALONE_KEY } from './PosStore';
import Order, { LineItem } from '../models/Order';

// $100,000/BTC keeps every expectation below an exact integer
const RATE = 100000;

const fiatStoreStub: any = {
    fiatRates: [{ code: 'USD', rate: RATE }],
    getRate: () => '$100,000.00'
};

const makeStore = (taxPercentage: string, units = 'fiat') =>
    new PosStore(
        { settings: { fiat: 'USD', pos: { taxPercentage } } } as any,
        fiatStoreStub,
        { units } as any
    );

const makeOrder = (line_items: LineItem[]) =>
    new Order({
        id: 'test-order',
        created_at: new Date(0).toISOString(),
        updated_at: new Date(0).toISOString(),
        line_items,
        total_tax_money: { amount: 0, currency: 'USD' },
        total_money: { amount: 0, currency: 'USD' }
    });

const fiatItem = (amount: number, taxPercentage = '', quantity = 1) => ({
    name: 'fiat-priced',
    quantity,
    taxPercentage,
    base_price_money: { amount, sats: 0 }
});

const satsItem = (sats: number, taxPercentage = '', quantity = 1) => ({
    name: 'sats-priced',
    quantity,
    taxPercentage,
    base_price_money: { amount: 0, sats }
});

const recalculate = (taxPercentage: string, line_items: LineItem[]) => {
    const store = makeStore(taxPercentage);
    store.currentOrder = makeOrder(line_items);
    store.recalculateCurrentOrder();
    return store.currentOrder;
};

describe('PosStore.recalculateCurrentOrder', () => {
    it('totals fiat-priced items in cents', () => {
        const order = recalculate('0', [fiatItem(10)]);
        expect(order.total_money.amount).toBe(1000);
        expect(order.total_money.sats).toBe(10000);
    });

    it('applies the global tax rate in cents', () => {
        const order = recalculate('8', [fiatItem(10)]);
        expect(order.total_tax_money.amount).toBe(80);
        expect(order.getTaxMoney).toBe('0.80');
    });

    it('applies a per-item tax rate in cents', () => {
        const order = recalculate('0', [fiatItem(10, '8')]);
        expect(order.total_tax_money.amount).toBe(80);
        expect(order.getTaxMoney).toBe('0.80');
    });

    it('taxes sats-priced items in cents', () => {
        const order = recalculate('0', [satsItem(10000, '8')]);
        expect(order.total_tax_money.amount).toBe(80);
    });

    it('normalises sats-priced and fiat-priced items alike', () => {
        const order = recalculate('0', [
            fiatItem(10, '8'),
            satsItem(10000, '8')
        ]);
        expect(order.total_money.amount).toBe(2000);
        expect(order.total_tax_money.amount).toBe(160);
    });

    it('scales with quantity', () => {
        const order = recalculate('0', [fiatItem(10, '8', 4)]);
        expect(order.total_tax_money.amount).toBe(320);
    });

    it('falls back to the global rate for items without their own', () => {
        const order = recalculate('10', [fiatItem(10, '8'), fiatItem(5)]);
        expect(order.total_tax_money.amount).toBe(80 + 50);
    });

    it('leaves untaxed items untaxed when there is no global rate', () => {
        const order = recalculate('0', [fiatItem(10, '8'), fiatItem(5)]);
        expect(order.total_tax_money.amount).toBe(80);
    });

    it('sums differing per-item rates', () => {
        const order = recalculate('0', [fiatItem(10, '8'), fiatItem(10, '20')]);
        expect(order.total_tax_money.amount).toBe(80 + 200);
    });

    it('resets the tax when the global rate is cleared', () => {
        const settingsStore: any = {
            settings: { fiat: 'USD', pos: { taxPercentage: '8' } }
        };
        const store = new PosStore(settingsStore, fiatStoreStub, {
            units: 'fiat'
        } as any);
        const order = makeOrder([fiatItem(10)]);
        store.currentOrder = order;

        store.recalculateCurrentOrder();
        expect(order.total_tax_money.amount).toBe(80);

        settingsStore.settings.pos.taxPercentage = '';
        store.recalculateCurrentOrder();
        expect(order.total_tax_money.amount).toBe(0);
    });

    it('sets the tax currency from the rate for the selected currency', () => {
        const store = makeStore('8');
        const order = makeOrder([fiatItem(10)]);
        order.total_tax_money.currency = 'EUR';
        store.currentOrder = order;

        store.recalculateCurrentOrder();

        expect(order.total_tax_money.currency).toBe('USD');
    });

    describe.each([
        ['an empty rate list', []],
        ['no rate for the currency', [{ code: 'EUR', rate: RATE }]],
        ['no rates', undefined]
    ])('with tax and %s', (_, fiatRates) => {
        const recalculateWithoutRate = (line_items: LineItem[]) => {
            const store = new PosStore(
                {
                    settings: { fiat: 'USD', pos: { taxPercentage: '8' } }
                } as any,
                { fiatRates, getRate: () => '$N/A' } as any,
                { units: 'fiat' } as any
            );
            store.currentOrder = makeOrder(line_items);
            store.recalculateCurrentOrder();
            return store.currentOrder;
        };

        it('keeps the fiat amounts and leaves the sats at 0', () => {
            const order = recalculateWithoutRate([fiatItem(10)]);
            expect(order.total_money.amount).toBe(1000);
            expect(order.total_money.sats).toBe(0);
            expect(order.total_tax_money.amount).toBe(80);
            expect(order.total_tax_money.currency).toBe('USD');
        });

        it('applies per-item tax rates', () => {
            const order = recalculateWithoutRate([fiatItem(10, '20')]);
            expect(order.total_money.amount).toBe(1000);
            expect(order.total_tax_money.amount).toBe(200);
            expect(order.total_tax_money.currency).toBe('USD');
        });
    });
});

describe('PosStore.processCheckout', () => {
    const quickPay = async (taxPercentage: string, units: string) => {
        const store = makeStore(taxPercentage, units);
        store.currentOrder = makeOrder([fiatItem(10, '8')]);
        store.recalculateCurrentOrder();

        const navigate = jest.fn();
        await store.processCheckout({ navigate } as any, true);
        expect(navigate).toHaveBeenCalledTimes(1);
        return navigate.mock.calls[0][1];
    };

    it('invoices the subtotal plus tax in sats', async () => {
        const params = await quickPay('0', 'sats');
        expect(params.orderTotal).toBe('10800');
        expect(params.amount).toBe('10800');
    });

    it('invoices the same amount in fiat', async () => {
        const params = await quickPay('0', 'fiat');
        expect(params.orderTotal).toBe('10800');
        expect(params.amount).toBe('10.80');
    });

    describe.each([
        ['a zero rate', [{ code: 'USD', rate: 0 }]],
        ['a negative rate', [{ code: 'USD', rate: -1 }]],
        ['a string rate', [{ code: 'USD', rate: 'x' }]],
        ['no rate for the currency', [{ code: 'EUR', rate: RATE }]],
        ['no rates', undefined]
    ])('with %s', (_, fiatRates) => {
        it.each(['sats', 'fiat'])(
            'shows the order instead of invoicing a fiat-priced order (%s)',
            async (units) => {
                const store = new PosStore(
                    { settings: { fiat: 'USD', pos: {} } } as any,
                    { fiatRates, getRate: () => '$N/A' } as any,
                    { units } as any
                );
                const order = makeOrder([fiatItem(10)]);
                store.currentOrder = order;
                store.recalculateCurrentOrder();

                const navigate = jest.fn();
                await store.processCheckout({ navigate } as any, true);

                expect(navigate).toHaveBeenCalledTimes(1);
                expect(navigate).toHaveBeenCalledWith('Order', { order });
            }
        );
    });

    it('invoices the subtotal plus the global tax in fiat', async () => {
        const store = makeStore('8', 'fiat');
        store.currentOrder = makeOrder([fiatItem(10)]);
        store.recalculateCurrentOrder();
        expect(store.currentOrder.total_money.sats).toBe(10000);
        expect(store.currentOrder.total_tax_money.amount).toBe(80);

        const navigate = jest.fn();
        await store.processCheckout({ navigate } as any, true);

        expect(navigate).toHaveBeenCalledWith(
            'Receive',
            expect.objectContaining({ amount: '10.80', orderTotal: '10800' })
        );
    });

    describe.each([
        ['quick pay', true],
        ['request', false]
    ])('%s with tax and an empty rate list', (_, isQuickPay) => {
        // the steps the POS keypad runs for each tap
        const tap = async (store: PosStore, navigate: jest.Mock) => {
            if (!store.currentOrder) store.createCurrentOrder('USD');
            store.currentOrder!.line_items.push(fiatItem(10));
            store.recalculateCurrentOrder();
            await store.processCheckout({ navigate } as any, isQuickPay);
        };

        it('shows an order with one line item and creates no invoice', async () => {
            const store = new PosStore(
                {
                    settings: { fiat: 'USD', pos: { taxPercentage: '8' } }
                } as any,
                { fiatRates: [], getRate: () => '$N/A' } as any,
                { units: 'fiat' } as any
            );
            const navigate = jest.fn();

            await tap(store, navigate);
            await tap(store, navigate);

            expect(navigate).toHaveBeenCalledTimes(2);
            navigate.mock.calls.forEach(([route, params]) => {
                expect(route).toBe('Order');
                expect(params.order.line_items).toHaveLength(1);
                expect(params.order.total_money.sats).toBe(0);
            });
            expect(navigate.mock.calls[0][1].order).not.toBe(
                navigate.mock.calls[1][1].order
            );
            expect(store.currentOrder).toBeNull();
        });
    });

    it('invoices a sats-priced order without a rate in sats', async () => {
        const store = new PosStore(
            { settings: { fiat: 'USD', pos: {} } } as any,
            { fiatRates: undefined, getRate: () => '$N/A' } as any,
            { units: 'sats' } as any
        );
        store.currentOrder = makeOrder([satsItem(10000)]);
        store.recalculateCurrentOrder();

        const navigate = jest.fn();
        await store.processCheckout({ navigate } as any, true);

        expect(navigate).toHaveBeenCalledWith(
            'Receive',
            expect.objectContaining({ amount: '10000', orderTotal: '10000' })
        );
    });

    it('shows a sats-priced order instead of invoicing it in fiat without a rate', async () => {
        const store = new PosStore(
            { settings: { fiat: 'USD', pos: {} } } as any,
            { fiatRates: undefined, getRate: () => '$N/A' } as any,
            { units: 'fiat' } as any
        );
        const order = makeOrder([satsItem(10000)]);
        store.currentOrder = order;
        store.recalculateCurrentOrder();

        const navigate = jest.fn();
        await store.processCheckout({ navigate } as any, true);

        expect(navigate).toHaveBeenCalledWith('Order', { order });
    });

    describe('for a sats-priced item and a fiat-priced item', () => {
        const mixedStore = (fiatRates: any, units: string) => {
            const fiatStore: any = { fiatRates, getRate: () => '$N/A' };
            const store = new PosStore(
                { settings: { fiat: 'USD', pos: {} } } as any,
                fiatStore,
                { units } as any
            );
            store.currentOrder = makeOrder([satsItem(1000), fiatItem(5)]);
            store.recalculateCurrentOrder();
            return { store, fiatStore };
        };

        it.each(['sats', 'BTC', 'fiat'])(
            'shows the order instead of invoicing only the sats item without a rate (%s)',
            async (units) => {
                const { store } = mixedStore(undefined, units);
                const order = store.currentOrder;
                // the fiat item adds no sats without a rate
                expect(order!.total_money.sats).toBe(1000);

                const navigate = jest.fn();
                await store.processCheckout({ navigate } as any, true);

                expect(navigate).toHaveBeenCalledTimes(1);
                expect(navigate).toHaveBeenCalledWith('Order', { order });
            }
        );

        it.each([
            ['fiat', '6.00'],
            ['sats', '6000'],
            ['BTC', '0.00006000']
        ])(
            'invoices both items when rates load after they were added (%s)',
            async (units, amount) => {
                const { store, fiatStore } = mixedStore(undefined, units);
                fiatStore.fiatRates = [{ code: 'USD', rate: RATE }];

                const navigate = jest.fn();
                await store.processCheckout({ navigate } as any, true);

                expect(navigate).toHaveBeenCalledWith(
                    'Receive',
                    expect.objectContaining({ amount, orderTotal: '6000' })
                );
            }
        );
    });

    it('clears the current order once checked out', async () => {
        const store = makeStore('0');
        store.currentOrder = makeOrder([fiatItem(10, '8')]);
        store.recalculateCurrentOrder();
        await store.processCheckout({ navigate: jest.fn() } as any, true);
        expect(store.currentOrder).toBeNull();
    });
});

describe('PosStore.saveStandaloneOrder', () => {
    it('keeps the tax current when re-saving an open order', async () => {
        const store = makeStore('0');
        store.openOrders = [recalculate('0', [fiatItem(10, '8')])];

        await store.saveStandaloneOrder(
            recalculate('0', [fiatItem(10, '8'), fiatItem(10, '20')])
        );

        expect(Storage.setItem).toHaveBeenLastCalledWith(POS_STANDALONE_KEY, [
            expect.objectContaining({
                total_money: expect.objectContaining({ amount: 2000 }),
                total_tax_money: expect.objectContaining({ amount: 80 + 200 })
            })
        ]);
    });
});

describe('PosStore.recordInvoice', () => {
    it('keeps the LSP fee the invoice was priced with, for Receive to show on reuse', () => {
        makeStore('0').recordInvoice({
            orderId: 'A',
            payment_request: 'lnbc-wrapped-a',
            lspFeeSats: 10000,
            rHash: 'hash-a',
            exchangeRate: '',
            amount: '1000',
            tip: '',
            createdAt: 0,
            expirySeconds: '3600'
        });

        expect(Storage.setItem).toHaveBeenLastCalledWith(
            'pos-invoice-A',
            expect.objectContaining({
                payment_request: 'lnbc-wrapped-a',
                lspFeeSats: 10000
            })
        );
    });
});

describe('PosStore.getOrdersHistorical', () => {
    // a $10 order with 8% tax, as the Square Orders API returns it
    const squareOrder = (overrides: any = {}) => ({
        id: 'square-order',
        line_items: [],
        tenders: [{ note: 'Paid with ZEUS' }],
        total_money: { amount: 1080, currency: 'USD' },
        total_tax_money: { amount: 80, currency: 'USD' },
        ...overrides
    });

    const squareItem = (name: string, amount: number) => ({
        name,
        quantity: 1,
        base_price_money: { amount }
    });

    const mockSearch = (orders: any[], status = 200) =>
        (ReactNativeBlobUtil.fetch as jest.Mock).mockResolvedValueOnce({
            info: () => ({ status }),
            json: () => ({ orders })
        });

    const recon = async (orders: any[]) => {
        mockSearch(orders);
        const store = makeStore('0');
        await store.getOrdersHistorical();
        return store;
    };

    // the payment record ZEUS saves locally when square-order is paid
    const storePayment = (overrides: any = {}) =>
        (Storage.getItem as jest.Mock).mockImplementation(async (key: string) =>
            key === 'pos-square-order'
                ? JSON.stringify({
                      orderId: 'square-order',
                      orderTotal: '10800',
                      orderTip: '1000',
                      exchangeRate: fiatStoreStub.getRate(),
                      rate: RATE,
                      type: 'ln',
                      tx: 'lnbc1',
                      ...overrides
                  })
                : null
        );

    afterEach(() =>
        (Storage.getItem as jest.Mock).mockImplementation(async () => null)
    );

    it('does not add tax on top of the Square total', async () => {
        const store = await recon([squareOrder()]);
        expect(store.reconTotal).toBe('10.80');
        expect(store.reconTax).toBe('0.80');
    });

    it('converts a stored Lightning tip to fiat and exports the payment', async () => {
        storePayment();

        const store = await recon([squareOrder()]);

        expect(store.reconTips).toBe('1.00');
        expect(store.reconExport).toBe(
            'orderId,totalSats,tipSats,rateFull,rateNumerical,type,tx\n' +
                '"square-order","10800","1000","$100,000.00","100000","ln","lnbc1"\n'
        );
    });

    it('escapes quotes inside an exported field', async () => {
        storePayment({ exchangeRate: '100,000 "USD"' });

        const store = await recon([squareOrder()]);

        expect(store.reconExport.split('\n')[1]).toBe(
            '"square-order","10800","1000","100,000 ""USD""","100000","ln","lnbc1"'
        );
    });

    it('leaves a field missing from an older payment record empty', async () => {
        storePayment({ tx: undefined });

        const store = await recon([squareOrder()]);

        expect(store.reconExport.split('\n')[1]).toBe(
            '"square-order","10800","1000","$100,000.00","100000","ln",""'
        );
    });

    it('falls back to an auto-gratuity line item for tips', async () => {
        const store = await recon([
            squareOrder({
                line_items: [
                    squareItem('Coffee', 1000),
                    squareItem('Gratuity', 150)
                ],
                total_money: { amount: 1230, currency: 'USD' }
            })
        ]);
        expect(store.reconTips).toBe('1.50');
    });

    it('leaves out orders not paid through ZEUS', async () => {
        const store = await recon([
            squareOrder(),
            squareOrder({
                id: 'cash-order',
                tenders: [{ note: 'Cash' }],
                line_items: [squareItem('Gratuity', 500)],
                total_money: { amount: 2660, currency: 'USD' },
                total_tax_money: { amount: 160, currency: 'USD' }
            }),
            squareOrder({ id: 'card-order', tenders: [{}] })
        ]);

        expect(store.completedOrders.map((o) => o.id)).toEqual([
            'square-order'
        ]);
        expect(store.reconTotal).toBe('10.80');
        expect(store.reconTax).toBe('0.80');
        expect(store.reconTips).toBe('0.00');
    });

    it('counts a missing tax as zero', async () => {
        const store = await recon([
            squareOrder({
                total_money: { amount: 1000, currency: 'USD' },
                total_tax_money: undefined
            })
        ]);
        expect(store.reconTotal).toBe('10.00');
        expect(store.reconTax).toBe('0.00');
    });

    it('flags an error and clears the orders on a non-200 response', async () => {
        mockSearch([], 401);
        const store = makeStore('0');
        store.completedOrders = [new Order(squareOrder())];

        await store.getOrdersHistorical();

        expect(store.error).toBe(true);
        expect(store.completedOrders).toEqual([]);
        expect(store.loading).toBe(false);
    });

    it('uses the recorded payment total over the stored total', async () => {
        // Payment: 12000 sats at 100000 = $12.00, no tip
        // Stored total_money.amount: 1080 cents = $10.80
        storePayment({ orderTotal: '12000', orderTip: '0' });

        const store = await recon([squareOrder()]);

        // Fail-before: '10.80' (stored total); pass: '12.00' (payment)
        expect(store.reconTotal).toBe('12.00');
    });

    it('excludes a recorded tip from the recon total', async () => {
        // Payment: 12000 sats at 100000 = $12.00, of which $2.00 is tip
        storePayment({ orderTotal: '12000', orderTip: '2000' });

        const store = await recon([squareOrder()]);

        // orderTotal includes the tip; the total excludes it and
        // reconTips reports it separately
        expect(store.reconTotal).toBe('10.00');
        expect(store.reconTips).toBe('2.00');
    });

    it('does not subtract an auto-gratuity line item from the payment total', async () => {
        // A gratuity line item is part of the order's line items and the
        // invoiced total; it is reported in reconTips separately, as before
        storePayment({ orderTotal: '11000', orderTip: '0' });

        const store = await recon([
            squareOrder({
                line_items: [
                    squareItem('Coffee', 1000),
                    squareItem('Gratuity', 100)
                ],
                total_money: { amount: 1100, currency: 'USD' },
                total_tax_money: { amount: 0, currency: 'USD' }
            })
        ]);

        expect(store.reconTotal).toBe('11.00');
        expect(store.reconTips).toBe('1.00');
    });

    it('does not subtract the tip when the recorded total is blank', async () => {
        storePayment({ orderTotal: '', orderTip: '2000' });

        const store = await recon([squareOrder()]);

        expect(store.reconTotal).toBe('10.80');
        expect(store.reconTips).toBe('2.00');
    });

    it('counts a blank orderTip as zero', async () => {
        storePayment({ orderTotal: '12000', orderTip: '' });

        const store = await recon([squareOrder()]);

        expect(store.reconTotal).toBe('12.00');
        expect(store.reconTips).toBe('0.00');
    });

    it('counts a missing orderTip as zero', async () => {
        storePayment({ orderTotal: '12000', orderTip: undefined });

        const store = await recon([squareOrder()]);

        expect(store.reconTotal).toBe('12.00');
        expect(store.reconTips).toBe('0.00');
    });
});
