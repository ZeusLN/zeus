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
