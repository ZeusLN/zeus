import FeeUtils, {
    isPlausibleSatPerVbyte,
    minSatPerVbyte,
    presetForFee,
    reverseClaimMinerFee,
    sanitizeFeeRateInput,
    sanitizeRecommendedFees,
    satPerKwuToSatPerVbyte,
    satPerVbyteToSatPerKwu,
    MAX_REVERSE_CLAIM_FEE,
    MAX_SAT_PER_VBYTE,
    MIN_SAT_PER_VBYTE,
    MIN_SUB_SAT_PER_VBYTE,
    NO_FEE_RATE,
    REVERSE_CLAIM_MAX_VSIZE
} from './FeeUtils';

const satoshisPerBTC = 100_000_000;

// shape of a real mempool /v1/fees/recommended response
const VALID_FEES = {
    fastestFee: 12,
    halfHourFee: 10,
    hourFee: 8,
    economyFee: 3,
    minimumFee: 1
};

describe('FeeUtils', () => {
    describe('calculateDefaultRoutingFee', () => {
        it('Calculates a fee based on the amount', () => {
            expect(FeeUtils.calculateDefaultRoutingFee(0)).toEqual('0');
            expect(FeeUtils.calculateDefaultRoutingFee(999)).toEqual('999');
            expect(FeeUtils.calculateDefaultRoutingFee(1000)).toEqual('1000');
            expect(FeeUtils.calculateDefaultRoutingFee(1001)).toEqual('50');
            expect(FeeUtils.calculateDefaultRoutingFee(1003)).toEqual('50');
            expect(FeeUtils.calculateDefaultRoutingFee(1010)).toEqual('51');
            expect(FeeUtils.calculateDefaultRoutingFee(1011)).toEqual('51');
            expect(FeeUtils.calculateDefaultRoutingFee(10000)).toEqual('500');
        });

        it('Rounds a sub-sat amount up to whole sats', () => {
            expect(FeeUtils.calculateDefaultRoutingFee(0.5)).toEqual('1');
            expect(FeeUtils.calculateDefaultRoutingFee(1.5)).toEqual('2');
            expect(FeeUtils.calculateDefaultRoutingFee(999.001)).toEqual(
                '1000'
            );
        });
    });

    describe('roundFee', () => {
        it('Rounds fees', () => {
            expect(FeeUtils.roundFee('11.5')).toEqual('12');
            expect(FeeUtils.roundFee('34.1')).toEqual('34');
        });
    });

    describe('toFixed', () => {
        it('Properly handles decimals in Bitcoin unit format', () => {
            expect(FeeUtils.toFixed(100 / satoshisPerBTC)).toEqual('0.000001');
            expect(FeeUtils.toFixed(1000 / satoshisPerBTC)).toEqual('0.00001');
            expect(FeeUtils.toFixed(10000 / satoshisPerBTC)).toEqual('0.0001');
            // was returning "0.00000009999999999999999" in original version
            expect(
                FeeUtils.toFixed(Number('10') / satoshisPerBTC).toString()
            ).toBe('0.0000001');
            expect(FeeUtils.toFixed(1 / satoshisPerBTC)).toEqual('0.00000001');
            expect(FeeUtils.toFixed(283190 / satoshisPerBTC)).toEqual(
                '0.0028319'
            );
            expect(FeeUtils.toFixed(500000 / satoshisPerBTC)).toEqual('0.005');
            expect(FeeUtils.toFixed(-500000 / satoshisPerBTC)).toEqual(
                '-0.005'
            );
        });

        it('Properly handles decimals in Bitcoin unit format - with showAllDecimalPlaces enabled', () => {
            expect(FeeUtils.toFixed(100 / satoshisPerBTC, true)).toEqual(
                '0.00000100'
            );
            expect(FeeUtils.toFixed(1000 / satoshisPerBTC, true)).toEqual(
                '0.00001000'
            );
            expect(FeeUtils.toFixed(10000 / satoshisPerBTC, true)).toEqual(
                '0.00010000'
            );
            // was returning "0.00000009999999999999999" in original version
            expect(
                FeeUtils.toFixed(Number('10') / satoshisPerBTC, true).toString()
            ).toBe('0.00000010');
            expect(FeeUtils.toFixed(1 / satoshisPerBTC, true)).toEqual(
                '0.00000001'
            );
            expect(FeeUtils.toFixed(283190 / satoshisPerBTC, true)).toEqual(
                '0.00283190'
            );
            expect(FeeUtils.toFixed(500000 / satoshisPerBTC, true)).toEqual(
                '0.00500000'
            );
            expect(FeeUtils.toFixed(-500000 / satoshisPerBTC, true)).toEqual(
                '-0.00500000'
            );
        });
    });

    describe('isPlausibleSatPerVbyte', () => {
        it('accepts ordinary and genuinely high rates', () => {
            expect(isPlausibleSatPerVbyte(1)).toBe(true);
            expect(isPlausibleSatPerVbyte(12)).toBe(true);
            expect(isPlausibleSatPerVbyte(700)).toBe(true);
            expect(isPlausibleSatPerVbyte(MAX_SAT_PER_VBYTE)).toBe(true);
            // strings, as typed into the fee inputs
            expect(isPlausibleSatPerVbyte('25')).toBe(true);
        });

        it('rejects rates above the sanity ceiling', () => {
            expect(isPlausibleSatPerVbyte(MAX_SAT_PER_VBYTE + 1)).toBe(false);
            expect(isPlausibleSatPerVbyte(50_000)).toBe(false);
            expect(isPlausibleSatPerVbyte(100_000)).toBe(false);
            expect(isPlausibleSatPerVbyte('99999')).toBe(false);
        });

        it('rejects zero, negative, and non-numeric input', () => {
            expect(isPlausibleSatPerVbyte(0)).toBe(false);
            expect(isPlausibleSatPerVbyte(0.5)).toBe(false);
            expect(isPlausibleSatPerVbyte(-10)).toBe(false);
            expect(isPlausibleSatPerVbyte(Infinity)).toBe(false);
            expect(isPlausibleSatPerVbyte(NaN)).toBe(false);
            expect(isPlausibleSatPerVbyte('')).toBe(false);
            expect(isPlausibleSatPerVbyte('abc')).toBe(false);
            expect(isPlausibleSatPerVbyte(null)).toBe(false);
            expect(isPlausibleSatPerVbyte(undefined)).toBe(false);
            expect(isPlausibleSatPerVbyte({})).toBe(false);
        });
    });

    describe('sanitizeRecommendedFees', () => {
        it('passes a well-formed response through as numbers', () => {
            expect(sanitizeRecommendedFees(VALID_FEES)).toEqual(VALID_FEES);
        });

        it('coerces numeric strings', () => {
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, fastestFee: '12' })
            ).toEqual(VALID_FEES);
        });

        it('rejects the whole response when any rate is implausible', () => {
            // the audit scenario: a compromised or broken fee source
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, fastestFee: 50_000 })
            ).toBeNull();
            // an absurd value on a key the user may have set as preferred
            // must not survive just because fastestFee looks sane
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, economyFee: 100_000 })
            ).toBeNull();
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, minimumFee: 0 })
            ).toBeNull();
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, hourFee: -1 })
            ).toBeNull();
        });

        it('raises rates between 0 and 1 sat/vB to 1', () => {
            // the shape of mempool's /v1/fees/precise response, which a
            // custom mempool instance could serve as recommended fees
            expect(
                sanitizeRecommendedFees({
                    fastestFee: 1,
                    halfHourFee: 0.621,
                    hourFee: 0.319,
                    economyFee: 0.2,
                    minimumFee: 0.1
                })
            ).toEqual({
                fastestFee: 1,
                halfHourFee: 1,
                hourFee: 1,
                economyFee: 1,
                minimumFee: 1
            });
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, minimumFee: 0.999 })
            ).toEqual(VALID_FEES);
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, minimumFee: '0.5' })
            ).toEqual(VALID_FEES);
            // a fastestFee below 1 is still a usable rate once raised
            expect(sanitizeRecommendedFees({ fastestFee: 0.5 })).toEqual({
                fastestFee: 1
            });
        });

        it('still rejects zero and negative rates', () => {
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, minimumFee: 0 })
            ).toBeNull();
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, minimumFee: -0.5 })
            ).toBeNull();
            expect(
                sanitizeRecommendedFees({ ...VALID_FEES, minimumFee: 'abc' })
            ).toBeNull();
        });

        it('rejects a response with no fastestFee to fall back to', () => {
            const { fastestFee, ...withoutFastest } = VALID_FEES;
            expect(fastestFee).toBe(12);
            expect(sanitizeRecommendedFees(withoutFastest)).toBeNull();
        });

        it('tolerates a response missing optional keys', () => {
            expect(sanitizeRecommendedFees({ fastestFee: 12 })).toEqual({
                fastestFee: 12
            });
            expect(
                sanitizeRecommendedFees({ fastestFee: 12, hourFee: null })
            ).toEqual({ fastestFee: 12 });
        });

        it('rejects malformed payloads', () => {
            expect(sanitizeRecommendedFees(null)).toBeNull();
            expect(sanitizeRecommendedFees(undefined)).toBeNull();
            expect(sanitizeRecommendedFees('nope')).toBeNull();
            expect(sanitizeRecommendedFees([])).toBeNull();
            expect(sanitizeRecommendedFees({})).toBeNull();
        });
    });

    describe('reverseClaimMinerFee', () => {
        it('raises a quote too low to relay to the rate on the largest claim', () => {
            // 1 sat for a 140 to 152 vB claim is under 0.01 sat/vB
            expect(reverseClaimMinerFee(1, '25')).toBe(25 * 152);
            expect(reverseClaimMinerFee(0, '25')).toBe(25 * 152);
            expect(REVERSE_CLAIM_MAX_VSIZE).toBe(152);
        });

        it('keeps a quote at or above the floor', () => {
            expect(reverseClaimMinerFee(4000, '25')).toBe(4000);
            expect(reverseClaimMinerFee(3800, '25')).toBe(3800);
            expect(reverseClaimMinerFee(300, 1)).toBe(300);
        });

        it('rounds a fractional rate and quote up', () => {
            expect(reverseClaimMinerFee(0, '12.5')).toBe(13 * 152);
            expect(reverseClaimMinerFee(4000.2, '12.5')).toBe(4001);
        });

        it('pays the rate when there is no quote', () => {
            // legacy and rescued swaps carry no claim fee
            expect(reverseClaimMinerFee(undefined, 2)).toBe(304);
            expect(reverseClaimMinerFee(null, '10')).toBe(1520);
        });

        it('needs a plausible rate', () => {
            // without one there is no floor to check the quote against
            expect(reverseClaimMinerFee(462, '')).toBeUndefined();
            expect(reverseClaimMinerFee(462, undefined)).toBeUndefined();
            expect(reverseClaimMinerFee(462, '0')).toBeUndefined();
            expect(reverseClaimMinerFee(462, 'abc')).toBeUndefined();
            expect(
                reverseClaimMinerFee(462, String(MAX_SAT_PER_VBYTE + 1))
            ).toBeUndefined();
        });

        it('refuses a quote above the plausible maximum', () => {
            expect(MAX_REVERSE_CLAIM_FEE).toBe(MAX_SAT_PER_VBYTE * 152);
            expect(reverseClaimMinerFee(MAX_REVERSE_CLAIM_FEE, '25')).toBe(
                MAX_REVERSE_CLAIM_FEE
            );
            expect(
                reverseClaimMinerFee(MAX_REVERSE_CLAIM_FEE + 1, '25')
            ).toBeUndefined();
            expect(reverseClaimMinerFee(98800, '25')).toBe(98800);
        });

        it('refuses a quote that is not a fee', () => {
            expect(reverseClaimMinerFee(-1, '25')).toBeUndefined();
            expect(reverseClaimMinerFee('abc', '25')).toBeUndefined();
            expect(reverseClaimMinerFee(NaN, '25')).toBeUndefined();
            expect(reverseClaimMinerFee(Infinity, '25')).toBeUndefined();
            expect(reverseClaimMinerFee(true, '25')).toBeUndefined();
        });
    });

    describe('satPerVbyteToSatPerKwu', () => {
        it('converts sat/vB to sat/kwu', () => {
            expect(satPerVbyteToSatPerKwu('5')).toEqual(1250);
            expect(satPerVbyteToSatPerKwu(5)).toEqual(1250);
            expect(satPerVbyteToSatPerKwu('1')).toEqual(250);
        });

        it('keeps fractional rates below one sat/vB', () => {
            expect(satPerVbyteToSatPerKwu('0.5')).toEqual(125);
            expect(satPerVbyteToSatPerKwu('0.1')).toEqual(25);
        });

        it('keeps the fractional part of larger rates', () => {
            expect(satPerVbyteToSatPerKwu('2.9')).toEqual(725);
            expect(satPerVbyteToSatPerKwu('2.01')).toEqual(503);
            expect(satPerVbyteToSatPerKwu(2.01)).toEqual(503);
            expect(satPerVbyteToSatPerKwu(10.01)).toEqual(2503);
        });

        it('returns the sentinel when no rate is supplied', () => {
            expect(satPerVbyteToSatPerKwu(undefined)).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu(null)).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu('')).toEqual(NO_FEE_RATE);
        });

        it('returns the sentinel for zero and negative rates', () => {
            expect(satPerVbyteToSatPerKwu(0)).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu('0')).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu(-1)).toEqual(NO_FEE_RATE);
        });

        it('returns the sentinel for a rate that rounds to 0 sat/kwu', () => {
            expect(satPerVbyteToSatPerKwu('0.001')).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu('0.0019')).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu('0.004')).toEqual(1);
        });

        it('rejects values that are not finite numbers', () => {
            expect(satPerVbyteToSatPerKwu('abc')).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu(NaN)).toEqual(NO_FEE_RATE);
            expect(satPerVbyteToSatPerKwu(Infinity)).toEqual(NO_FEE_RATE);
        });

        it('does not impose an upper bound on an explicit rate', () => {
            expect(satPerVbyteToSatPerKwu('5000')).toEqual(1250000);
        });
    });

    describe('satPerKwuToSatPerVbyte', () => {
        it('formats whole and fractional sat/vB rates cleanly', () => {
            expect(satPerKwuToSatPerVbyte(26)).toEqual('0.104');
            expect(satPerKwuToSatPerVbyte(25)).toEqual('0.1');
            expect(satPerKwuToSatPerVbyte(125)).toEqual('0.5');
            expect(satPerKwuToSatPerVbyte(503)).toEqual('2.012');
            expect(satPerKwuToSatPerVbyte(1250)).toEqual('5');
        });
    });

    describe('sub-sat fee rates', () => {
        it('uses a 1 sat/vB floor unless the backend takes sub-sat rates', () => {
            expect(minSatPerVbyte()).toEqual(MIN_SAT_PER_VBYTE);
            expect(minSatPerVbyte(false)).toEqual(1);
            expect(minSatPerVbyte(true)).toEqual(MIN_SUB_SAT_PER_VBYTE);
            expect(minSatPerVbyte(true)).toEqual(0.1);
        });

        it('checks plausibility against the given floor', () => {
            expect(isPlausibleSatPerVbyte('0.5')).toBe(false);
            expect(isPlausibleSatPerVbyte('0.5', 0.1)).toBe(true);
            expect(isPlausibleSatPerVbyte('0.1', 0.1)).toBe(true);
            expect(isPlausibleSatPerVbyte('0.05', 0.1)).toBe(false);
            expect(isPlausibleSatPerVbyte(MAX_SAT_PER_VBYTE + 1, 0.1)).toBe(
                false
            );
        });
    });

    describe('sanitizeFeeRateInput', () => {
        it('keeps digits only for whole sat/vB backends', () => {
            expect(sanitizeFeeRateInput('12')).toEqual('12');
            expect(sanitizeFeeRateInput('007')).toEqual('7');
            expect(sanitizeFeeRateInput('0')).toEqual('');
            expect(sanitizeFeeRateInput('1.5')).toEqual('15');
            expect(sanitizeFeeRateInput('abc')).toEqual('');
        });

        it('keeps one decimal point for sub-sat backends', () => {
            expect(sanitizeFeeRateInput('0.5', true)).toEqual('0.5');
            expect(sanitizeFeeRateInput('12.25', true)).toEqual('12.25');
            expect(sanitizeFeeRateInput('1.2.3', true)).toEqual('1.23');
        });

        it('reads a comma as the decimal point', () => {
            expect(sanitizeFeeRateInput('0,5', true)).toEqual('0.5');
        });

        it('adds a leading zero and drops extra ones', () => {
            expect(sanitizeFeeRateInput('.5', true)).toEqual('0.5');
            expect(sanitizeFeeRateInput('00.25', true)).toEqual('0.25');
            expect(sanitizeFeeRateInput('007', true)).toEqual('7');
        });

        it('keeps a trailing point while the user is typing', () => {
            expect(sanitizeFeeRateInput('5.', true)).toEqual('5.');
            expect(sanitizeFeeRateInput('0', true)).toEqual('0');
            expect(sanitizeFeeRateInput('', true)).toEqual('');
        });
    });
});

describe('presetForFee', () => {
    const fees = { fastestFee: 5, halfHourFee: 4, hourFee: 1, minimumFee: 1 };

    it.each([
        ['5', 'fastestFee'],
        ['4', 'halfHourFee'],
        ['1', 'hourFee']
    ])('matches a rate of %p to %p', (fee, preset) => {
        expect(presetForFee(fee, fees)).toBe(preset);
    });

    it('lets the preferred preset win a tie', () => {
        expect(presetForFee('1', fees, 'minimumFee')).toBe('minimumFee');
    });

    it('ignores a preferred preset with another rate', () => {
        expect(presetForFee('1', fees, 'fastestFee')).toBe('hourFee');
    });

    it.each([['3'], ['1.5'], [''], [undefined]])(
        'calls a rate of %p custom',
        (fee) => {
            expect(presetForFee(fee, fees)).toBe('custom');
        }
    );

    it('calls everything custom before the rates load', () => {
        expect(presetForFee('5', {})).toBe('custom');
    });

    it('does not match economyFee, which is not a preset', () => {
        expect(presetForFee('2', { fastestFee: 5, economyFee: 2 })).toBe(
            'custom'
        );
    });
});
