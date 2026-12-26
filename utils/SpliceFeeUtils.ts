import BigNumber from 'bignumber.js';

import { isPlausibleSatPerVbyte } from './FeeUtils';
import { SPLICE_OUT_MIN_SATS } from './SpliceUtils';

// Fees and limits of a splice we start on LDK Node, as ldk-node
// (fee_estimator.rs) and LDK (channel.rs, validate_splice_contributions)
// work them out. Rates are in sat/kW, as LDK takes them.

// ldk-node raises a rate from 1 sat/vB (250 sat/kW) to this floor
const FEE_RATE_FLOOR_PER_KW = 253;

// What the side starting a splice pays for besides its own coins and outputs:
// the transaction's common fields, the old channel output and the new one
const SPLICE_BASE_WEIGHT = 597;
const P2WPKH_INPUT_WEIGHT = 272;
const P2WPKH_SCRIPT_LENGTH = 22;

// A commitment transaction with anchors and one HTLC. Channels without
// anchors have a smaller one
const COMMITMENT_WEIGHT = 1124 + 172;
const CHANNEL_DUST_LIMIT_SATS = 354;

export const getSpliceFeeRatePerKw = (
    satPerVbyte: string | number
): number | null =>
    isPlausibleSatPerVbyte(satPerVbyte)
        ? Math.max(
              FEE_RATE_FLOOR_PER_KW,
              new BigNumber(Number(satPerVbyte))
                  .times(250)
                  .integerValue(BigNumber.ROUND_CEIL)
                  .toNumber()
          )
        : null;

const feeForWeight = (feeRatePerKw: number, weight: number): number =>
    Math.ceil((feeRatePerKw * weight) / 1000);

// value, script length and script
const outputWeight = (scriptLength: number): number =>
    (8 + 1 + scriptLength) * 4;

// Exact: a splice-out spends nothing but the channel
export const getSpliceOutFeeSats = (
    feeRatePerKw: number,
    scriptLength: number = P2WPKH_SCRIPT_LENGTH
): number =>
    feeForWeight(feeRatePerKw, SPLICE_BASE_WEIGHT + outputWeight(scriptLength));

// A splice-out has to leave us the new channel's reserve, 1% of its capacity,
// and one commitment fee if we opened the channel. localBalance has the
// anchors taken out already, as LDK's outbound capacity does
export const getMaxSpliceOutSats = ({
    feeSats,
    capacity,
    localBalance,
    sendingCapacity,
    commitmentFeeRatePerKw,
    weOpenedChannel
}: {
    feeSats: number;
    capacity: number;
    localBalance: number;
    sendingCapacity: number;
    commitmentFeeRatePerKw: number;
    weOpenedChannel: boolean;
}): number => {
    const commitmentFeeSats = weOpenedChannel
        ? Math.floor((commitmentFeeRatePerKw * COMMITMENT_WEIGHT) / 1000)
        : 0;
    const keptBalance = Math.floor(localBalance) - commitmentFeeSats;
    // the most that can leave the channel, fee included: solves
    // keptBalance - leaving >= (capacity - leaving) / 100
    const leaving = Math.min(
        Math.floor(sendingCapacity),
        Math.floor((keptBalance * 100 - capacity) / 99),
        keptBalance - CHANNEL_DUST_LIMIT_SATS
    );
    const max = leaving - feeSats;
    return max >= SPLICE_OUT_MIN_SATS ? max : 0;
};

// ldk-node picks the coins at random and LDK works out the change only once
// the splice starts, so this takes the most they can come to, as ldk-node's
// own check does: every coin spent, plus change that is dropped or not worth
// spending. It is that check's limit when every coin is needed; more fits only
// when the node happens to need fewer. Coins that cost more to spend than they
// hold don't count at all
export const getMaxSpliceInSats = ({
    feeRatePerKw,
    availableSats,
    coins
}: {
    feeRatePerKw: number;
    availableSats: number;
    coins: number[];
}): number => {
    const coinCostSats = feeForWeight(feeRatePerKw, P2WPKH_INPUT_WEIGHT);
    const usable = coins.filter((sats) => sats > coinCostSats);
    const notWorthSpending = coins
        .filter((sats) => sats <= coinCostSats)
        .reduce((sum, sats) => sum + sats, 0);
    return Math.max(
        0,
        availableSats -
            notWorthSpending -
            feeForWeight(
                feeRatePerKw,
                SPLICE_BASE_WEIGHT + P2WPKH_INPUT_WEIGHT * usable.length
            ) -
            feeForWeight(feeRatePerKw, outputWeight(P2WPKH_SCRIPT_LENGTH)) -
            Math.max(SPLICE_OUT_MIN_SATS, coinCostSats)
    );
};
