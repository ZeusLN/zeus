import BigNumber from 'bignumber.js';

/**
 * Sanity bounds for on-chain fee rates, in sat/vB.
 *
 * The ceiling is not a prediction of what fees can legitimately reach.
 * It is the point past which a value is better explained by a broken or
 * hostile fee source than by mempool conditions. It sits well above the
 * highest rates seen in real congestion so that a genuine fee spike is
 * never rejected, while still bounding what an unvalidated API response
 * can hand to a transaction the user does not individually approve.
 */
export const MIN_SAT_PER_VBYTE = 1;
export const MAX_SAT_PER_VBYTE = 2000;

/**
 * Lowest rate on backends that take rates below 1 sat/vB
 * (supportsOnchainSendSubSatFeeRate). It is Bitcoin Core's default
 * minrelaytxfee since v30, so a lower rate would not relay.
 */
export const MIN_SUB_SAT_PER_VBYTE = 0.1;

export const minSatPerVbyte = (subSatFeeRate?: boolean): number =>
    subSatFeeRate ? MIN_SUB_SAT_PER_VBYTE : MIN_SAT_PER_VBYTE;

/**
 * Keys of the mempool `/v1/fees/recommended` response. Every consumer
 * falls back to `fastestFee`, so a response without it is unusable.
 */
export const RECOMMENDED_FEE_KEYS = [
    'fastestFee',
    'halfHourFee',
    'hourFee',
    'economyFee',
    'minimumFee'
] as const;

export const isPlausibleSatPerVbyte = (
    value: unknown,
    minRate: number = MIN_SAT_PER_VBYTE
): boolean => {
    const rate = Number(value);
    return (
        Number.isFinite(rate) && rate >= minRate && rate <= MAX_SAT_PER_VBYTE
    );
};

/**
 * Cleans a typed fee rate. Whole sat/vB backends keep digits only. With
 * subSatFeeRate a single decimal point is kept, and a comma is read as one.
 */
export const sanitizeFeeRateInput = (
    text: string,
    subSatFeeRate?: boolean
): string => {
    if (!subSatFeeRate) return text.replace(/[^0-9]/g, '').replace(/^0+/, '');
    const [whole, ...rest] = text
        .replace(/,/g, '.')
        .replace(/[^0-9.]/g, '')
        .split('.');
    const digits = whole.replace(/^0+(?=\d)/, '');
    if (rest.length === 0) return digits;
    return `${digits || '0'}.${rest.join('')}`;
};

/**
 * Validates a mempool recommended-fees response before any of it can
 * become a fee rate.
 *
 * Returns null, meaning "treat this like a failed fetch", if the
 * payload is malformed, is missing `fastestFee`, or carries any
 * implausible rate. A rate between 0 and 1 sat/vB is raised to 1 rather
 * than rejected: mempool's precise estimates already go below 1, and
 * on-chain sends and swap claims here take whole sat/vB, so 1 is the
 * lowest rate that can be paid. Rejecting the whole response rather than dropping
 * the offending key is deliberate: a source that reports one absurd rate
 * has not shown itself trustworthy for the others, and partial
 * acceptance would still let the bad key through to whichever rate the
 * user has set as their preferred one.
 */
export const sanitizeRecommendedFees = (
    raw: any
): { [key: string]: number } | null => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;

    const sanitized: { [key: string]: number } = {};

    for (const key of RECOMMENDED_FEE_KEYS) {
        const value = raw[key];
        if (value === undefined || value === null) continue;
        const rate = Number(value);
        const raised =
            rate > 0 && rate < MIN_SAT_PER_VBYTE ? MIN_SAT_PER_VBYTE : rate;
        if (!isPlausibleSatPerVbyte(raised)) return null;
        sanitized[key] = raised;
    }

    if (sanitized.fastestFee === undefined) return null;

    return sanitized;
};

/**
 * Size in vB of the largest reverse swap claim: a script-path spend of the
 * taproot lockup (signature, preimage, claim leaf, control block) to a
 * taproot address. To a P2WPKH address it is 140 vB.
 */
export const REVERSE_CLAIM_MAX_VSIZE = 152;

/**
 * The most a reverse swap claim may pay: the fee rate ceiling above, on
 * the largest claim. A larger quote is not a plausible fee.
 */
export const MAX_REVERSE_CLAIM_FEE =
    MAX_SAT_PER_VBYTE * REVERSE_CLAIM_MAX_VSIZE;

/**
 * The fee, in sats, a reverse swap's claim pays.
 *
 * The native claim pays a fixed fee exactly and ignores the rate, so this
 * number alone decides whether the claim relays and confirms before the
 * swap times out. The host's quote is kept when it pays at least the rate
 * for the largest claim, and raised to that otherwise, since a lower fee
 * may not relay or confirm in time. It is decided when the swap is
 * created and stored with it, so the amount shown before paying is the
 * amount the claim pays out.
 *
 * Returns undefined, and the swap must not be started or claimed, when the
 * rate is not a plausible sat/vB or the quote is not a number between 0
 * and MAX_REVERSE_CLAIM_FEE. A missing quote counts as 0, so the claim
 * pays the floor.
 */
export const reverseClaimMinerFee = (
    quote: unknown,
    feeRate: unknown
): number | undefined => {
    if (!isPlausibleSatPerVbyte(feeRate)) return undefined;
    const quoted = quote == null ? 0 : Number(quote);
    if (
        typeof quote === 'boolean' ||
        !Number.isFinite(quoted) ||
        quoted < 0 ||
        quoted > MAX_REVERSE_CLAIM_FEE
    ) {
        return undefined;
    }
    // the native claim takes whole sat/vB
    const floor = Math.ceil(Number(feeRate)) * REVERSE_CLAIM_MAX_VSIZE;
    return Math.max(Math.ceil(quoted), floor);
};

class FeeUtils {
    static DEFAULT_ROUTING_FEE_PERCENT = 0.05;

    calculateDefaultRoutingFee = (amount: number) => {
        if (amount > 1000) {
            return (amount * FeeUtils.DEFAULT_ROUTING_FEE_PERCENT).toFixed(0);
        }

        // LND takes a whole sat fee limit; round a msat amount up
        return Math.ceil(amount).toString();
    };
    roundFee = (text: string) => {
        const split = text.split('.');

        if (Number(split[1]) >= 5) {
            const value = Number(split[0]) + 1;
            return value.toString();
        }

        return split[0];
    };
    toFixed = (x: any, showAllDecimalPlaces?: boolean) => {
        if (showAllDecimalPlaces) return x.toFixed(8);
        return x.toFixed(8).replace(/\.?0+$/, '');
    };
}

const feeUtils = new FeeUtils();
export default feeUtils;

/**
 * The recommended rates offered as presets wherever a fee rate is picked,
 * fastest first. These are also the choices for the preferred rate in
 * settings.
 */
export const FEE_PRESET_KEYS = [
    'fastestFee',
    'halfHourFee',
    'hourFee',
    'minimumFee'
] as const;

export type FeePreset = typeof FEE_PRESET_KEYS[number];

/**
 * Which preset a fee rate matches, or 'custom' when none does. Presets
 * often share a rate (hour and minimum are both 1 sat/vB in a quiet
 * mempool), so the preferred preset wins a tie, then the fastest one.
 */
export const presetForFee = (
    fee: string | undefined,
    recommendedFees: { [key: string]: number | undefined },
    preferred?: string
): FeePreset | 'custom' => {
    if (!fee) return 'custom';
    const rate = Number(fee);
    const matches = FEE_PRESET_KEYS.filter(
        (key) =>
            recommendedFees[key] !== undefined && recommendedFees[key] === rate
    );
    if (matches.length === 0) return 'custom';
    return matches.find((key) => key === preferred) || matches[0];
};

/**
 * Sentinel meaning "no fee rate supplied - let the node pick its own".
 * Matches the -1 convention used for optional numerics in LdkNodeInjection.
 */
export const NO_FEE_RATE = -1;

/** 1 sat/vB is 250 sat per 1000 weight units (4 WU per vB). */
const SAT_PER_KWU_PER_SAT_PER_VBYTE = 250;

/**
 * Converts a user-supplied on-chain fee rate (sat/vB) to the whole sat/kwu
 * the ldk-node bridge takes.
 *
 * ldk-node only accepts whole units. Passing sat/kwu keeps fractional sat/vB
 * rates (0.1 sat/vB is 25 sat/kwu) that a whole sat/vB would drop. A missing,
 * zero, negative, or NaN rate, or one that rounds to 0 sat/kwu, yields
 * NO_FEE_RATE so the node falls back to its own fee estimation.
 *
 * Note this deliberately does NOT impose an upper bound: silently lowering a
 * rate the user explicitly typed would misreport what was broadcast. Bounding
 * absurd fee rates is a separate concern that needs its own confirmation UX.
 *
 * @param satPerVbyte - Fee rate as collected by the UI
 * @returns The rate in whole sat/kwu, or NO_FEE_RATE if none applies
 */
export function satPerVbyteToSatPerKwu(
    satPerVbyte?: string | number | null
): number {
    if (satPerVbyte == null || satPerVbyte === '') return NO_FEE_RATE;
    const rate = Number(satPerVbyte);
    if (!Number.isFinite(rate)) return NO_FEE_RATE;
    const satPerKwu = new BigNumber(rate)
        .times(SAT_PER_KWU_PER_SAT_PER_VBYTE)
        .integerValue(BigNumber.ROUND_HALF_UP)
        .toNumber();
    return satPerKwu >= 1 ? satPerKwu : NO_FEE_RATE;
}

/**
 * Converts a whole sat/kwu rate back to its exact sat/vB string
 * (1 sat/kwu = 0.004 sat/vB), for displaying the rate the ldk-node bridge
 * will actually request after rounding.
 */
export function satPerKwuToSatPerVbyte(satPerKwu: number): string {
    return new BigNumber(satPerKwu)
        .dividedBy(SAT_PER_KWU_PER_SAT_PER_VBYTE)
        .toFixed();
}
