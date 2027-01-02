import BigNumber from 'bignumber.js';
import { SATS_PER_BTC } from './BitcoinConstants';
import { LineItem } from '../models/Order';

/**
 * Calculates total sats including tip percentage and tax.
 *
 * @param subTotalSats - The base amount in sats
 * @param tipPercentage - Tip percentage to apply
 * @param taxSats - Tax amount in sats
 * @returns - Total sats after applying tip and tax
 */
export const calculateTotalSats = (
    subTotalSats: string,
    tipPercentage: string,
    taxSats: string
): string => {
    const subtotal = new BigNumber(subTotalSats);
    const tip = new BigNumber(tipPercentage).div(100);

    return subtotal
        .multipliedBy(new BigNumber(1).plus(tip))
        .plus(taxSats)
        .toFixed(0);
};

/**
 * Calculates tax in sats based on line items and global tax settings.
 *
 * @param lineItems - Array of items in the order
 * @param subTotalSats - The subtotal of the order in sats
 * @param rate - The current fiat conversion rate
 * @param taxPercentage - The global tax percentage
 * @returns - The calculated tax in sats as a string
 */
export const calculateTaxSats = (
    lineItems: Array<LineItem>,
    subTotalSats: string | number | undefined,
    rate: number | string,
    taxPercentage?: string
): string => {
    const hasIndividualTaxRates = lineItems?.some((item) => item.taxPercentage);

    if (hasIndividualTaxRates) {
        let totalTaxSats = new BigNumber(0);
        lineItems?.forEach((item) => {
            const itemTaxRate = item.taxPercentage || taxPercentage || '0';
            const validTaxRate = itemTaxRate || '0';
            const fiatPriced = item.base_price_money.amount > 0;

            let itemSubtotalSats: string;

            if (fiatPriced) {
                let fiatAmount = new BigNumber(
                    item.base_price_money.amount
                ).multipliedBy(item.quantity);
                itemSubtotalSats = fiatAmount
                    .div(rate)
                    .multipliedBy(SATS_PER_BTC)
                    .integerValue(BigNumber.ROUND_HALF_UP)
                    .toFixed(0);
            } else {
                itemSubtotalSats = new BigNumber(
                    item.base_price_money.sats || 0
                )
                    .multipliedBy(item.quantity)
                    .toFixed(0);
            }

            const itemTaxSats = new BigNumber(itemSubtotalSats)
                .multipliedBy(new BigNumber(validTaxRate))
                .dividedBy(100)
                .integerValue(BigNumber.ROUND_HALF_UP)
                .toFixed(0);

            totalTaxSats = totalTaxSats.plus(itemTaxSats);
        });

        return totalTaxSats.toFixed(0);
    } else {
        return new BigNumber(subTotalSats || 0)
            .multipliedBy(new BigNumber(taxPercentage || '0'))
            .dividedBy(100)
            .integerValue(BigNumber.ROUND_HALF_UP)
            .toFixed(0);
    }
};

export const DEFAULT_CUSTOM_TIP_PERCENTAGE = '21';

/**
 * Calculates the default custom tip in sats, used when the custom tip
 * fields are left empty.
 *
 * @param subTotalSats - The subtotal of the order in sats
 * @returns - DEFAULT_CUSTOM_TIP_PERCENTAGE of the subtotal in sats
 */
export const calculateDefaultCustomTipSats = (subTotalSats: string): string =>
    new BigNumber(subTotalSats)
        .multipliedBy(DEFAULT_CUSTOM_TIP_PERCENTAGE)
        .dividedBy(100)
        .integerValue(BigNumber.ROUND_HALF_UP)
        .toFixed(0);

/**
 * Formats the default custom tip amount in the selected units, for the
 * placeholder of the custom tip amount field.
 *
 * @param subTotalSats - The subtotal of the order in sats
 * @param units - The selected units ('sats', 'BTC' or 'fiat')
 * @param rate - The current fiat conversion rate
 * @returns - The default tip in the selected units as a string
 */
export const formatDefaultCustomTipAmount = (
    subTotalSats: string,
    units: string,
    rate: number | string
): string => {
    const defaultTipSats = calculateDefaultCustomTipSats(subTotalSats);

    if (units === 'fiat') {
        return new BigNumber(defaultTipSats)
            .multipliedBy(rate)
            .dividedBy(SATS_PER_BTC)
            .toFixed(2);
    }

    if (units === 'BTC') {
        return new BigNumber(defaultTipSats).dividedBy(SATS_PER_BTC).toFixed(8);
    }

    return defaultTipSats;
};

/**
 * Calculates a custom tip amount in sats.
 *
 * When no custom amount has been entered, the default tip is
 * DEFAULT_CUSTOM_TIP_PERCENTAGE of the subtotal, which is already
 * denominated in sats and must not be converted using the currently
 * selected display units.
 *
 * @param customAmount - The custom tip amount entered, in the selected units
 * @param subTotalSats - The subtotal of the order in sats
 * @param units - The selected units ('sats', 'BTC' or 'fiat')
 * @param rate - The current fiat conversion rate
 * @returns - The tip amount in sats as a string
 */
export const calculateCustomTipSats = (
    customAmount: string,
    subTotalSats: string,
    units: string,
    rate: number | string
): string => {
    if (customAmount === '') {
        return calculateDefaultCustomTipSats(subTotalSats);
    }

    if (units === 'fiat') {
        return new BigNumber(customAmount)
            .div(rate)
            .multipliedBy(SATS_PER_BTC)
            .toFixed(0);
    }

    if (units === 'BTC') {
        return new BigNumber(customAmount)
            .multipliedBy(SATS_PER_BTC)
            .toFixed(0);
    }

    return new BigNumber(customAmount).toFixed(0);
};

/**
 * Calculates the subtotal of a standalone order in sats from its line items:
 * sats-priced items at their sats price and fiat-priced items converted at
 * the given rate. The order's stored total_money.sats leaves out fiat-priced
 * items that were added without a rate, so it can't be used for an order
 * that mixes the two. Without a usable rate a fiat-priced item makes the
 * subtotal Infinity or NaN, so the order can't be invoiced.
 *
 * @param lineItems - Array of items in the order, with fiat prices in major units
 * @param rate - The current fiat conversion rate
 * @returns - The subtotal in sats as a string
 */
export const calculateSubTotalSats = (
    lineItems: Array<LineItem>,
    rate: number | string
): string =>
    (lineItems || [])
        .reduce((subTotal: BigNumber, item: LineItem) => {
            const itemSats =
                item.base_price_money.amount > 0
                    ? new BigNumber(item.base_price_money.amount)
                          .div(rate)
                          .multipliedBy(SATS_PER_BTC)
                    : new BigNumber(item.base_price_money.sats || 0);
            return subTotal.plus(itemSats.multipliedBy(item.quantity));
        }, new BigNumber(0))
        .toFixed(0);

/**
 * Whether an order total can be invoiced: a finite, positive whole number
 * of sats. A missing or zero fiat rate yields 0, NaN or Infinity here.
 *
 * @param sats - The order total in sats
 * @returns - true if an invoice can be created for this amount
 */
export const isPayableSatsAmount = (
    sats: string | number | undefined
): boolean => {
    const amount = new BigNumber(sats ?? NaN);
    return amount.isFinite() && amount.isInteger() && amount.gt(0);
};

/**
 * Fiat amounts for the order screen when there is no usable fiat rate.
 * Without a rate the sats amounts are Infinity or NaN, and converting them
 * back to fiat gives NaN, so these come from the order's own fiat totals,
 * which are in cents. A value is undefined when it needs a rate: an order
 * with sats-priced items, or a tip entered in sats or BTC.
 *
 * @param order - The order, with total_money and total_tax_money in cents
 * @param includesTax - Whether total_money already includes the tax (Square)
 * @param tip - The tip as a percentage of the subtotal, or as a fiat amount
 * @returns - The subtotal, tax, tip and total in fiat, with two decimals
 */
export const calculateFiatAmountsWithoutRate = (
    order: {
        line_items?: Array<LineItem>;
        total_money?: { amount: number };
        total_tax_money?: { amount: number };
    },
    includesTax: boolean,
    tip: { percentage?: string; fiat?: string }
): {
    subTotalFiat?: string;
    taxFiat?: string;
    tipFiat?: string;
    totalFiat?: string;
} => {
    const fiatPriced = (order?.line_items || []).every(
        (item) => item.base_price_money.amount > 0
    );

    let subTotal = new BigNumber(NaN);
    let tax = new BigNumber(NaN);
    if (fiatPriced) {
        tax = new BigNumber(order?.total_tax_money?.amount ?? NaN).div(100);
        subTotal = new BigNumber(order?.total_money?.amount ?? NaN)
            .div(100)
            .minus(includesTax ? tax : 0);
    }

    const tipAmount =
        tip.percentage !== undefined
            ? subTotal.multipliedBy(tip.percentage).div(100)
            : new BigNumber(tip.fiat ?? NaN);

    const toFiat = (amount: BigNumber) =>
        amount.isFinite() ? amount.toFixed(2) : undefined;

    return {
        subTotalFiat: toFiat(subTotal),
        taxFiat: toFiat(tax),
        tipFiat: toFiat(tipAmount),
        totalFiat: toFiat(subTotal.plus(tax).plus(tipAmount))
    };
};

/**
 * Fiat total of an open/cart order at the current rate, including tax.
 * Returns undefined when a sats-priced item needs a usable rate.
 */
export const calculateOrderFiatTotal = (
    order: {
        line_items?: Array<LineItem>;
        total_money?: { amount: number; currency?: string };
        total_tax_money?: { amount: number };
    },
    rate: number | string,
    taxPercentage?: string,
    isSquare?: boolean
): string | undefined => {
    if (isSquare) {
        const stored = Number(order?.total_money?.amount);
        return Number.isFinite(stored)
            ? new BigNumber(stored).div(100).toFixed(2)
            : undefined;
    }

    const lineItems = order?.line_items || [];
    if (!lineItems.length) return '0.00';

    if (Number(rate) > 0) {
        const subTotalSats = calculateSubTotalSats(lineItems, rate);
        const taxSats = Number(
            calculateTaxSats(lineItems, subTotalSats, rate, taxPercentage)
        );
        return new BigNumber(subTotalSats || 0)
            .plus(taxSats || 0)
            .multipliedBy(rate)
            .dividedBy(SATS_PER_BTC)
            .toFixed(2);
    }

    // No usable rate: only an order with no sats-priced items can still
    // show a total. A free item (amount 0, sats 0) is fiat-priced.
    const allFiat = lineItems.every(
        (item) => !(Number(item.base_price_money.sats) > 0)
    );
    if (!allFiat) return undefined;

    const subTotalFiat = lineItems
        .reduce(
            (sum, item) =>
                sum.plus(
                    new BigNumber(
                        item.base_price_money.amount || 0
                    ).multipliedBy(item.quantity)
                ),
            new BigNumber(0)
        )
        .toFixed(2);

    // Apply the same tax rules as the rate path above so the two paths
    // agree even when the stored tax is missing or stale.
    const hasIndividualTaxRates = lineItems.some(
        (item) => item.taxPercentage && item.taxPercentage !== ''
    );
    let taxFiat = new BigNumber(0);
    if (hasIndividualTaxRates) {
        lineItems.forEach((item) => {
            const itemTaxRate =
                item.taxPercentage && item.taxPercentage !== ''
                    ? item.taxPercentage
                    : taxPercentage || '0';
            taxFiat = taxFiat.plus(
                new BigNumber(item.base_price_money.amount || 0)
                    .multipliedBy(item.quantity)
                    .multipliedBy(itemTaxRate)
                    .dividedBy(100)
            );
        });
    } else if (taxPercentage) {
        taxFiat = new BigNumber(subTotalFiat)
            .multipliedBy(taxPercentage)
            .dividedBy(100);
    }

    return new BigNumber(subTotalFiat).plus(taxFiat).toFixed(2);
};

export const hasUsableRecordedPayment = (payment?: {
    orderTotal?: string | number;
    rate?: string | number;
}): boolean => {
    if (!payment) return false;
    const rawOrderTotal = payment.orderTotal;
    const rawRate = payment.rate;
    const hasOrderTotal =
        rawOrderTotal !== undefined &&
        rawOrderTotal !== null &&
        String(rawOrderTotal).trim() !== '';
    const hasRate =
        rawRate !== undefined &&
        rawRate !== null &&
        String(rawRate).trim() !== '';
    const sats = Number(rawOrderTotal);
    const rate = Number(rawRate);
    return hasOrderTotal && hasRate && Number.isFinite(sats) && rate > 0;
};

/**
 * Fiat total of a paid order from the recorded payment.
 * orderTotal is sats, rate is fiat per BTC. Falls back to the stored
 * total_money.amount (cents) for old records.
 */
export const calculatePaidOrderFiatTotal = (order: {
    line_items?: Array<LineItem>;
    total_money?: { amount: number };
    payment?: {
        orderTotal?: string | number;
        rate?: string | number;
    };
}): string | undefined => {
    const payment = order?.payment;

    if (hasUsableRecordedPayment(payment)) {
        const sats = Number(payment?.orderTotal);
        const rate = Number(payment?.rate);
        return new BigNumber(sats)
            .multipliedBy(rate)
            .dividedBy(SATS_PER_BTC)
            .toFixed(2);
    }

    // A sats-priced item paid without a usable rate cannot be shown in
    // fiat; the stored total is 0 for a sats-only order added without a
    // rate. Show N/A as the Order screen does.
    const hasSatsItem = (order?.line_items || []).some(
        (item) => Number(item.base_price_money.sats) > 0
    );
    if (hasSatsItem) return undefined;

    const stored = Number(order?.total_money?.amount);
    if (Number.isFinite(stored)) {
        return new BigNumber(stored).div(100).toFixed(2);
    }
    return undefined;
};
