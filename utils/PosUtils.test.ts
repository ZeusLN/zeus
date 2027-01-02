import BigNumber from 'bignumber.js';
import {
    DEFAULT_CUSTOM_TIP_PERCENTAGE,
    calculateCustomTipSats,
    calculateDefaultCustomTipSats,
    calculateFiatAmountsWithoutRate,
    calculateSubTotalSats,
    calculateTaxSats,
    calculateTotalSats,
    formatDefaultCustomTipAmount,
    isPayableSatsAmount,
    calculateOrderFiatTotal,
    calculatePaidOrderFiatTotal
} from './PosUtils';

jest.mock('./UnitsUtils', () => ({
    SATS_PER_BTC: 100000000
}));

describe('calculateTotalSats', () => {
    it('calculates with 5% tip and no tax', () => {
        const result = calculateTotalSats('100', '5', '0');
        expect(result.toString()).toBe('105');
    });
    it('calculates with 50% tip and no tax', () => {
        const result = calculateTotalSats('100', '50', '0');
        expect(result.toString()).toBe('150');
    });

    it('calculates with 10% tip and 15 sats tax', () => {
        const result = calculateTotalSats('200', '10', '15');
        expect(result.toString()).toBe('235');
    });

    it('calculates with 0% tip and 0 tax', () => {
        const result = calculateTotalSats('500', '0', '0');
        expect(result.toString()).toBe('500');
    });

    it('calculates with 150% tip and 0 tax', () => {
        const result = calculateTotalSats('100', '150', '0');
        expect(result.toString()).toBe('250');
    });
});

describe('calculateTaxSats', () => {
    const rate = 113440.2; // Example rate: 1 BTC = $113,440.2

    it('calculates tax with a global tax rate', () => {
        const lineItems = [
            {
                name: 'Coffee',
                quantity: 2,
                base_price_money: { amount: 0, sats: 5000 },
                taxPercentage: ''
            }
        ];
        const subTotalSats = '10000';
        const taxPercentage = '10'; // Global tax 10%
        const result = calculateTaxSats(
            lineItems,
            subTotalSats,
            rate,
            taxPercentage
        );
        expect(result).toBe('1000');
    });

    it('calculates tax with per-item tax rates', () => {
        const lineItems = [
            {
                name: 'Coffee',
                quantity: 1,
                taxPercentage: '8',
                base_price_money: { amount: 0, sats: 10000 }
            },
            {
                name: 'Cake',
                quantity: 1,
                taxPercentage: '5',
                base_price_money: { amount: 0, sats: 20000 }
            }
        ];
        const subTotalSats = '30000';
        const result = calculateTaxSats(lineItems, subTotalSats, rate);
        // Tax: (10000 * 0.08) + (20000 * 0.05) = 800 + 1000 = 1800
        expect(result).toBe('1800');
    });

    it('calculates tax with mixed global and per-item tax rates', () => {
        const lineItems = [
            {
                name: 'Coffee',
                quantity: 1,
                taxPercentage: '8',
                base_price_money: { amount: 0, sats: 10000 }
            },
            {
                name: 'Tea',
                quantity: 1,
                base_price_money: { amount: 0, sats: 10000 }
            } // No individual tax, should use global
        ];
        const subTotalSats = '20000';
        const taxPercentage = '10'; // Global tax 10%
        const result = calculateTaxSats(
            lineItems,
            subTotalSats,
            rate,
            taxPercentage
        );
        // Tax: (10000 * 0.08) + (10000 * 0.10) = 800 + 1000 = 1800
        expect(result).toBe('1800');
    });

    it('calculates tax for items priced in fiat', () => {
        const lineItems = [
            {
                name: 'Sandwich',
                quantity: 1,
                taxPercentage: '15',
                base_price_money: { amount: 5, sats: 0 }
            } // $5
        ];
        // Subtotal for $5 at $113440.2/BTC is 4,407 sats
        const subTotalSats = '4407';
        const taxPercentage = '10';
        const result = calculateTaxSats(
            lineItems,
            subTotalSats,
            rate,
            taxPercentage
        );
        // Tax: (4407 * 0.15) = 661.05 -> rounded to 661
        expect(result).toBe('661');
    });

    it('returns 0 tax when no tax rates are provided', () => {
        const lineItems = [
            {
                name: 'Water',
                quantity: 1,
                base_price_money: { amount: 0, sats: 2000 }
            }
        ];
        const subTotalSats = '2000';
        const result = calculateTaxSats(lineItems, subTotalSats, rate);
        expect(result).toBe('0');
    });
});

describe('calculateCustomTipSats', () => {
    const rate = 100000; // 1 BTC = $100,000

    it('defaults to 21% of the subtotal in sats when empty (sats)', () => {
        expect(calculateCustomTipSats('', '10000', 'sats', rate)).toBe('2100');
    });

    it('defaults to 21% of the subtotal in sats when empty (fiat)', () => {
        expect(calculateCustomTipSats('', '10000', 'fiat', rate)).toBe('2100');
    });

    it('defaults to 21% of the subtotal in sats when empty (BTC)', () => {
        expect(calculateCustomTipSats('', '10000', 'BTC', rate)).toBe('2100');
    });

    it('rounds the default tip half up', () => {
        expect(calculateCustomTipSats('', '50', 'fiat', rate)).toBe('11');
    });

    it('uses a sats amount as-is', () => {
        expect(calculateCustomTipSats('500', '10000', 'sats', rate)).toBe(
            '500'
        );
    });

    it('converts a BTC amount to sats', () => {
        expect(calculateCustomTipSats('0.0001', '10000', 'BTC', rate)).toBe(
            '10000'
        );
    });

    it('converts a fiat amount to sats', () => {
        expect(calculateCustomTipSats('1', '10000', 'fiat', rate)).toBe('1000');
    });

    it('rounds a fiat amount to the nearest sat', () => {
        expect(calculateCustomTipSats('1', '10000', 'fiat', 97000)).toBe(
            '1031'
        );
    });

    it('keeps a typed 0 as no tip', () => {
        expect(calculateCustomTipSats('0', '10000', 'fiat', rate)).toBe('0');
        expect(calculateCustomTipSats('0', '10000', 'BTC', rate)).toBe('0');
        expect(calculateCustomTipSats('0', '10000', 'sats', rate)).toBe('0');
    });

    it('accepts the rate as a string, as Order passes it', () => {
        expect(
            calculateCustomTipSats('1.05', '5000', 'fiat', '100000.00')
        ).toBe('1050');
    });

    it('converts the smallest BTC amount to 1 sat', () => {
        expect(calculateCustomTipSats('0.00000001', '10000', 'BTC', rate)).toBe(
            '1'
        );
    });
});

describe('calculateDefaultCustomTipSats', () => {
    it('uses DEFAULT_CUSTOM_TIP_PERCENTAGE of the subtotal', () => {
        expect(DEFAULT_CUSTOM_TIP_PERCENTAGE).toBe('21');
        expect(calculateDefaultCustomTipSats('5000')).toBe('1050');
    });

    it('rounds half up', () => {
        expect(calculateDefaultCustomTipSats('50')).toBe('11');
    });
});

describe('formatDefaultCustomTipAmount', () => {
    const rate = 100000; // 1 BTC = $100,000

    it('shows the default in sats', () => {
        expect(formatDefaultCustomTipAmount('5000', 'sats', rate)).toBe('1050');
    });

    it('shows the default in fiat', () => {
        expect(formatDefaultCustomTipAmount('5000', 'fiat', rate)).toBe('1.05');
        expect(formatDefaultCustomTipAmount('5000', 'fiat', '100000.00')).toBe(
            '1.05'
        );
    });

    it('shows the default in BTC', () => {
        expect(formatDefaultCustomTipAmount('5000', 'BTC', rate)).toBe(
            '0.00001050'
        );
    });

    it('matches the tip applied for an empty amount', () => {
        ['sats', 'fiat', 'BTC'].forEach((units) => {
            const shown = formatDefaultCustomTipAmount('5000', units, rate);
            expect(calculateCustomTipSats(shown, '5000', units, rate)).toBe(
                calculateCustomTipSats('', '5000', units, rate)
            );
        });
    });
});

describe('calculateSubTotalSats', () => {
    const item = (amount: number, sats: number, quantity = 1) => ({
        name: 'item',
        quantity,
        base_price_money: { amount, sats }
    });

    it('adds sats-priced items at their sats price', () => {
        expect(calculateSubTotalSats([item(0, 1000, 2), item(0, 250)], 0)).toBe(
            '2250'
        );
    });

    it('converts fiat-priced items at the rate', () => {
        expect(calculateSubTotalSats([item(5, 0, 3)], 100000)).toBe('15000');
        expect(calculateSubTotalSats([item(5, 0)], '100000.00')).toBe('5000');
    });

    it('adds a sats item and a fiat item together', () => {
        expect(calculateSubTotalSats([item(0, 1000), item(5, 0)], 100000)).toBe(
            '6000'
        );
    });

    it('rounds the sum half up, not each item', () => {
        // each item is 0.5 sats at this rate
        expect(
            calculateSubTotalSats([item(0.01, 0), item(0.01, 0)], 2000000)
        ).toBe('1');
        expect(calculateSubTotalSats([item(0.01, 0)], 2000000)).toBe('1');
    });

    it.each([
        ['a zero rate', 0],
        ['a zero rate string', '0.00'],
        ['no rate', undefined as any]
    ])(
        "isn't payable with a fiat item and %s, even with a sats item",
        (_, rate) => {
            const sats = calculateSubTotalSats(
                [item(0, 1000), item(5, 0)],
                rate
            );
            expect(isPayableSatsAmount(sats)).toBe(false);
        }
    );

    it("doesn't need a rate for sats-priced items", () => {
        expect(calculateSubTotalSats([item(0, 1000)], 0)).toBe('1000');
    });

    it('counts an item with no price as 0', () => {
        const unpriced = {
            name: 'item',
            quantity: 1,
            base_price_money: { amount: 0 }
        };
        expect(calculateSubTotalSats([unpriced, item(0, 1000)], 0)).toBe(
            '1000'
        );
    });

    it('is 0 for no items', () => {
        expect(calculateSubTotalSats([], 100000)).toBe('0');
        expect(calculateSubTotalSats(undefined as any, 100000)).toBe('0');
    });
});

describe('isPayableSatsAmount', () => {
    it.each(['1', '10800', 21, '2100000000000000'])('accepts %s', (sats) => {
        expect(isPayableSatsAmount(sats)).toBe(true);
    });

    it.each([
        ['0', '0'],
        ['a negative amount', '-10800'],
        ['Infinity (rate 0)', 'Infinity'],
        ['-Infinity', '-Infinity'],
        ['NaN', 'NaN'],
        ['a fraction', '1.5'],
        ['an empty string', ''],
        ['undefined', undefined]
    ])('rejects %s', (_, sats) => {
        expect(isPayableSatsAmount(sats)).toBe(false);
    });

    it('rejects the total computed for a fiat order with a zero rate', () => {
        const sats = new BigNumber(1000).div(100).div('0.00').toFixed(0);
        expect(isPayableSatsAmount(sats)).toBe(false);
    });
});

describe('calculateFiatAmountsWithoutRate', () => {
    const fiatItem = (amount: number, quantity = 1) => ({
        name: 'item',
        quantity,
        base_price_money: { amount }
    });
    // $12.34 of items with 10% tax, as recalculateCurrentOrder stores it
    const standalone = {
        line_items: [fiatItem(5.17), fiatItem(3.585, 2)],
        total_money: { amount: 1234 },
        total_tax_money: { amount: 123.4 }
    };

    it('takes the subtotal and tax from the order', () => {
        expect(
            calculateFiatAmountsWithoutRate(standalone, false, {
                percentage: '0'
            })
        ).toEqual({
            subTotalFiat: '12.34',
            taxFiat: '1.23',
            tipFiat: '0.00',
            totalFiat: '13.57'
        });
    });

    it('applies a percentage tip to the fiat subtotal', () => {
        expect(
            calculateFiatAmountsWithoutRate(standalone, false, {
                percentage: '25'
            })
        ).toEqual({
            subTotalFiat: '12.34',
            taxFiat: '1.23',
            tipFiat: '3.09',
            totalFiat: '16.66'
        });
    });

    it('adds a tip entered in fiat', () => {
        expect(
            calculateFiatAmountsWithoutRate(standalone, false, { fiat: '2.5' })
        ).toEqual({
            subTotalFiat: '12.34',
            taxFiat: '1.23',
            tipFiat: '2.50',
            totalFiat: '16.07'
        });
    });

    it.each([
        ['no tip amount', {}],
        ['a tip that needed a rate', { fiat: 'Infinity' }]
    ])('leaves the tip and total unset for %s', (_, tip) => {
        expect(calculateFiatAmountsWithoutRate(standalone, false, tip)).toEqual(
            {
                subTotalFiat: '12.34',
                taxFiat: '1.23',
                tipFiat: undefined,
                totalFiat: undefined
            }
        );
    });

    it('subtracts the tax from a Square total that includes it', () => {
        const square = {
            line_items: [fiatItem(1100)],
            total_money: { amount: 1100 },
            total_tax_money: { amount: 100 }
        };
        expect(
            calculateFiatAmountsWithoutRate(square, true, { percentage: '20' })
        ).toEqual({
            subTotalFiat: '10.00',
            taxFiat: '1.00',
            tipFiat: '2.00',
            totalFiat: '13.00'
        });
    });

    it('leaves the fiat amounts unset when an item is priced in sats', () => {
        const mixed = {
            line_items: [
                fiatItem(5),
                {
                    name: 'sats item',
                    quantity: 1,
                    base_price_money: { amount: 0, sats: 1000 }
                }
            ],
            total_money: { amount: 500, sats: Infinity },
            total_tax_money: { amount: 50 }
        };
        expect(
            calculateFiatAmountsWithoutRate(mixed, false, { fiat: '1' })
        ).toEqual({
            subTotalFiat: undefined,
            taxFiat: undefined,
            tipFiat: '1.00',
            totalFiat: undefined
        });
    });

    it('leaves the subtotal unset when the order has no total', () => {
        const noTotal = {
            line_items: [fiatItem(5)],
            total_tax_money: { amount: 50 }
        };
        expect(
            calculateFiatAmountsWithoutRate(noTotal, false, { percentage: '0' })
        ).toEqual({
            subTotalFiat: undefined,
            taxFiat: '0.50',
            tipFiat: undefined,
            totalFiat: undefined
        });
    });

    it('leaves the tax unset when the order has no tax amount', () => {
        const noTax = {
            line_items: [fiatItem(5)],
            total_money: { amount: 500 }
        };
        expect(
            calculateFiatAmountsWithoutRate(noTax, false, { percentage: '0' })
        ).toEqual({
            subTotalFiat: '5.00',
            taxFiat: undefined,
            tipFiat: '0.00',
            totalFiat: undefined
        });
    });
});

describe('calculateOrderFiatTotal', () => {
    const satsItem = {
        name: 'Sticker',
        quantity: 1,
        base_price_money: { sats: 1000, amount: 0 }
    };
    const fiatItem = {
        name: 'Coffee',
        quantity: 1,
        base_price_money: { sats: 0, amount: 5 }
    };
    const mixedOrder: any = {
        line_items: [satsItem, fiatItem],
        total_money: { amount: 500, currency: 'USD' },
        total_tax_money: { amount: 0 }
    };

    it('returns 6.00 for a mixed order at rate 100000', () => {
        expect(calculateOrderFiatTotal(mixedOrder, 100000, '0')).toBe('6.00');
    });

    it('returns undefined for a mixed order without a usable rate', () => {
        expect(calculateOrderFiatTotal(mixedOrder, 0, '0')).toBeUndefined();
        expect(calculateOrderFiatTotal(mixedOrder, '', '0')).toBeUndefined();
    });

    it('includes 10% tax', () => {
        expect(calculateOrderFiatTotal(mixedOrder, 100000, '10')).toBe('6.60');
    });

    it('shows an all-fiat order without a rate', () => {
        const order = { ...mixedOrder, line_items: [fiatItem] };
        expect(calculateOrderFiatTotal(order, 0, '0')).toBe('5.00');
    });

    it('includes 10% tax for an all-fiat order without a rate', () => {
        const order = { ...mixedOrder, line_items: [fiatItem] };
        expect(calculateOrderFiatTotal(order, 0, '10')).toBe('5.50');
    });

    it('returns undefined for a sats-only order without a rate', () => {
        const order = { ...mixedOrder, line_items: [satsItem] };
        expect(calculateOrderFiatTotal(order, 0, '0')).toBeUndefined();
    });

    it('shows a sats-only order with a rate', () => {
        const order = { ...mixedOrder, line_items: [satsItem] };
        expect(calculateOrderFiatTotal(order, 100000, '0')).toBe('1.00');
    });

    it('returns 0.00 for an empty order', () => {
        const order = { ...mixedOrder, line_items: [] };
        expect(calculateOrderFiatTotal(order, 100000, '0')).toBe('0.00');
    });

    it('uses the stored total for a Square order', () => {
        expect(calculateOrderFiatTotal(mixedOrder, 0, '0', true)).toBe('5.00');
    });

    it('treats a free fiat item as fiat without a rate', () => {
        const freeItem = {
            name: 'Free sample',
            quantity: 1,
            base_price_money: { sats: 0, amount: 0 }
        };
        const order = {
            ...mixedOrder,
            line_items: [fiatItem, freeItem]
        };
        expect(calculateOrderFiatTotal(order, 0, '0')).toBe('5.00');
    });

    it('includes tax for a free fiat item without a rate', () => {
        const freeItem = {
            name: 'Free sample',
            quantity: 1,
            base_price_money: { sats: 0, amount: 0 }
        };
        const order = {
            ...mixedOrder,
            line_items: [fiatItem, freeItem]
        };
        expect(calculateOrderFiatTotal(order, 0, '10')).toBe('5.50');
    });

    it('multiplies a free fiat item by its quantity without a rate', () => {
        const freeItem = {
            name: 'Free sample',
            quantity: 2,
            base_price_money: { sats: 0, amount: 0 }
        };
        const order = {
            ...mixedOrder,
            line_items: [fiatItem, freeItem]
        };
        expect(calculateOrderFiatTotal(order, 0, '0')).toBe('5.00');
    });
});

describe('calculatePaidOrderFiatTotal', () => {
    it('uses the recorded payment', () => {
        expect(
            calculatePaidOrderFiatTotal({
                total_money: { amount: 500 },
                payment: { orderTotal: '6600', rate: '100000.00' }
            })
        ).toBe('6.60');
    });

    it('accepts numeric payment fields', () => {
        expect(
            calculatePaidOrderFiatTotal({
                total_money: { amount: 500 },
                payment: { orderTotal: 6600, rate: 100000 }
            })
        ).toBe('6.60');
    });

    it('falls back to the stored total for an old record', () => {
        expect(
            calculatePaidOrderFiatTotal({ total_money: { amount: 500 } })
        ).toBe('5.00');
    });

    it('falls back when the recorded rate is unusable', () => {
        expect(
            calculatePaidOrderFiatTotal({
                total_money: { amount: 500 },
                payment: { orderTotal: '6600', rate: '0' }
            })
        ).toBe('5.00');
    });

    it('falls back to the stored total for an empty orderTotal', () => {
        expect(
            calculatePaidOrderFiatTotal({
                total_money: { amount: 500 },
                payment: { orderTotal: '', rate: '100000.00' }
            })
        ).toBe('5.00');
    });

    it('falls back to the stored total for a blank orderTotal', () => {
        expect(
            calculatePaidOrderFiatTotal({
                total_money: { amount: 500 },
                payment: { orderTotal: '   ', rate: '100000.00' }
            })
        ).toBe('5.00');
    });

    it('returns undefined for a sats-only order without a usable rate', () => {
        const satsItem = {
            name: 'Sticker',
            quantity: 1,
            base_price_money: { sats: 1000, amount: 0 }
        };
        expect(
            calculatePaidOrderFiatTotal({
                line_items: [satsItem],
                total_money: { amount: 0 },
                payment: { orderTotal: '1000', rate: '0' }
            })
        ).toBeUndefined();
    });

    it('returns undefined for a sats-only order with no payment', () => {
        const satsItem = {
            name: 'Sticker',
            quantity: 1,
            base_price_money: { sats: 1000, amount: 0 }
        };
        expect(
            calculatePaidOrderFiatTotal({
                line_items: [satsItem],
                total_money: { amount: 0 }
            })
        ).toBeUndefined();
    });
});
