import type { DecodedOffer } from '../ldknode/LdkNodeInjection';

import { getOfferPayBlockers } from './Bolt12OfferUtils';

const NOW = 1_800_000_000;

const offer = (overrides: Partial<DecodedOffer> = {}): DecodedOffer => ({
    offerId: 'offer-id',
    isExpired: false,
    expectsQuantity: false,
    ...overrides
});

describe('getOfferPayBlockers', () => {
    it('allows an amountless, unexpired offer', () => {
        const result = getOfferPayBlockers(offer(), '1000', NOW);
        expect(result).toEqual({
            isExpired: false,
            isFiatDenominated: false,
            expectsQuantity: false,
            isUnderpaying: false,
            isMissingAmount: false,
            isFractionalAmount: false,
            offerAmountSats: undefined,
            cannotPay: false
        });
    });

    it('blocks when the native decode flagged the offer as expired', () => {
        const result = getOfferPayBlockers(
            offer({ isExpired: true }),
            '1000',
            NOW
        );
        expect(result.isExpired).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('blocks an offer that expired after it was decoded', () => {
        const result = getOfferPayBlockers(
            offer({ isExpired: false, absoluteExpirySeconds: NOW - 1 }),
            '1000',
            NOW
        );
        expect(result.isExpired).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('blocks at the exact expiry second', () => {
        const result = getOfferPayBlockers(
            offer({ absoluteExpirySeconds: NOW }),
            '1000',
            NOW
        );
        expect(result.cannotPay).toBe(true);
    });

    it('allows an offer whose expiry is still in the future', () => {
        const result = getOfferPayBlockers(
            offer({ absoluteExpirySeconds: NOW + 60 }),
            '1000',
            NOW
        );
        expect(result.isExpired).toBe(false);
        expect(result.cannotPay).toBe(false);
    });

    it('defaults to the current time', () => {
        const past = Math.floor(Date.now() / 1000) - 10;
        expect(
            getOfferPayBlockers(offer({ absoluteExpirySeconds: past }), '1000')
                .cannotPay
        ).toBe(true);
    });

    it('blocks a currency-denominated offer', () => {
        const result = getOfferPayBlockers(
            offer({
                amountType: 'currency',
                iso4217Code: 'USD',
                currencyAmount: 250
            }),
            '1000',
            NOW
        );
        expect(result.isFiatDenominated).toBe(true);
        expect(result.offerAmountSats).toBeUndefined();
        expect(result.cannotPay).toBe(true);
    });

    it('blocks an offer that expects a quantity', () => {
        const result = getOfferPayBlockers(
            offer({ expectsQuantity: true }),
            '1000',
            NOW
        );
        expect(result.expectsQuantity).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('blocks an amount below the offer amount', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            '2999',
            NOW
        );
        expect(result.isUnderpaying).toBe(true);
        expect(result.offerAmountSats).toBe(3000);
        expect(result.cannotPay).toBe(true);
    });

    it('allows an amount equal to the offer amount', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            3000,
            NOW
        );
        expect(result.isUnderpaying).toBe(false);
        expect(result.cannotPay).toBe(false);
    });

    it('rounds a sub-sat offer amount up for display and still blocks underpaying', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_500 }),
            '3000',
            NOW
        );
        expect(result.offerAmountSats).toBe(3001);
        expect(result.isUnderpaying).toBe(true);
        expect(
            getOfferPayBlockers(
                offer({ amountType: 'bitcoin', amountMsats: 3_000_500 }),
                '3001',
                NOW
            ).cannotPay
        ).toBe(false);
    });

    // ldk-node accepts Some(0) for an amountless offer (#4972), so a zero
    // or unparseable amount has to be blocked here
    it.each([
        ['the string zero', '0'],
        ['the number zero', 0],
        ['an empty string', ''],
        ['a negative amount', '-5'],
        ['a non-numeric amount', 'abc'],
        ['Infinity', 'Infinity'],
        ['an overflowing exponent', '1e309'],
        ['an amount overflowing millisats', '1e306']
    ] as const)('blocks an amountless offer with %s', (_label, satAmount) => {
        const result = getOfferPayBlockers(offer(), satAmount, NOW);
        expect(result.isMissingAmount).toBe(true);
        expect(result.isFractionalAmount).toBe(false);
        expect(result.isUnderpaying).toBe(false);
        expect(result.cannotPay).toBe(true);
    });

    it.each([
        ['a half-sat string', '1000.5'],
        ['a fractional number', 1000.5],
        ['a sub-sat string', '0.5'],
        ['one millisat string', '0.001'],
        ['an unsafe integer', '9007199254740992']
    ] as const)(
        'blocks an amountless offer with %s as fractional',
        (_label, satAmount) => {
            const result = getOfferPayBlockers(offer(), satAmount, NOW);
            expect(result.isFractionalAmount).toBe(true);
            expect(result.isMissingAmount).toBe(false);
            expect(result.isUnderpaying).toBe(false);
            expect(result.cannotPay).toBe(true);
        }
    );

    it('allows trailing zero decimals that equal a whole sat amount', () => {
        const result = getOfferPayBlockers(offer(), '1000.000', NOW);
        expect(result.isFractionalAmount).toBe(false);
        expect(result.cannotPay).toBe(false);
    });

    it('blocks a fractional amount on a fixed-amount offer even when at or above the offer amount', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            '3000.5',
            NOW
        );
        expect(result.isUnderpaying).toBe(false);
        expect(result.isFractionalAmount).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('reports both underpaying and fractional when below a fixed offer with a decimal amount', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            '2999.5',
            NOW
        );
        expect(result.isUnderpaying).toBe(true);
        expect(result.isFractionalAmount).toBe(true);
        expect(result.cannotPay).toBe(true);
    });

    it('allows an amountless offer with a positive amount', () => {
        const result = getOfferPayBlockers(offer(), '1', NOW);
        expect(result.isMissingAmount).toBe(false);
        expect(result.cannotPay).toBe(false);
    });

    it('reports a zero amount on a fixed-amount offer as underpaying only', () => {
        const result = getOfferPayBlockers(
            offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
            '0',
            NOW
        );
        expect(result.isUnderpaying).toBe(true);
        expect(result.isMissingAmount).toBe(false);
        expect(result.cannotPay).toBe(true);
    });

    it.each([
        ['non-numeric', 'abc'],
        ['non-finite', 'Infinity']
    ] as const)(
        'blocks a %s amount on a fixed-amount offer',
        (_label, satAmount) => {
            const result = getOfferPayBlockers(
                offer({ amountType: 'bitcoin', amountMsats: 3_000_000 }),
                satAmount,
                NOW
            );
            expect(result.isMissingAmount).toBe(true);
            expect(result.cannotPay).toBe(true);
        }
    );
});
