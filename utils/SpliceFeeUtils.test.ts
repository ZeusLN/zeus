jest.mock('../stores/Stores', () => ({}));
jest.mock('./LocaleUtils', () => ({ localeString: (key: string) => key }));

import {
    getMaxSpliceInSats,
    getMaxSpliceOutSats,
    getSpliceFeeRatePerKw,
    getSpliceOutFeeSats
} from './SpliceFeeUtils';

describe('SpliceFeeUtils', () => {
    describe('getSpliceFeeRatePerKw', () => {
        it.each([
            ['10', 2500],
            [2.5, 625],
            // never below what was asked for
            ['1.501', 376],
            // ldk-node's floor for 1 sat/vB
            ['1', 253]
        ])('takes %s sat/vB as %d sat/kW', (rate, perKw) => {
            expect(getSpliceFeeRatePerKw(rate)).toBe(perKw);
        });

        it.each(['', '0', '0.9', 'abc', '2001'])(
            'refuses %p, which is no usable rate',
            (rate) => expect(getSpliceFeeRatePerKw(rate)).toBeNull()
        );
    });

    // the figures of ldk-node's own test,
    // splice_out_fee_covers_our_share_of_the_splice_transaction
    it("matches ldk-node's splice-out fee", () => {
        expect(getSpliceOutFeeSats(2500)).toBe(1803);
        expect(getSpliceOutFeeSats(253)).toBe(183);
        // P2WSH
        expect(getSpliceOutFeeSats(2500, 34)).toBe(1923);
    });

    describe('getMaxSpliceOutSats', () => {
        const channel = {
            feeSats: 1803,
            capacity: 1_000_000,
            localBalance: 600_000,
            sendingCapacity: 590_000,
            commitmentFeeRatePerKw: 2500,
            weOpenedChannel: true
        };
        // LDK's check, validate_splice_contributions
        const passes = (max: number, c = channel) => {
            const leaving = max + c.feeSats;
            const commitment = c.weOpenedChannel
                ? Math.floor((c.commitmentFeeRatePerKw * 1296) / 1000)
                : 0;
            const reserve = Math.max(
                Math.floor((c.capacity - leaving) / 100),
                354
            );
            return (
                leaving <= c.sendingCapacity &&
                c.localBalance - commitment - leaving >= reserve
            );
        };

        it('is what the channel can send, less the fee, when a smaller reserve frees enough', () => {
            // reserve falls from 10,000 to 4,100; the commitment fee is 3,240
            const max = getMaxSpliceOutSats(channel);
            expect(max).toBe(590_000 - 1803);
            expect(passes(max)).toBe(true);
        });

        it('keeps a commitment fee when we opened the channel', () => {
            const tight = {
                ...channel,
                localBalance: 100_000,
                sendingCapacity: 90_000
            };
            const max = getMaxSpliceOutSats(tight);
            expect(max).toBeLessThan(90_000 - 1803);
            expect(passes(max, tight)).toBe(true);
            // LDK rounds the reserve down, so it can be up to 2 sats more
            expect(passes(max + 3, tight)).toBe(false);

            const theirs = { ...tight, weOpenedChannel: false };
            expect(getMaxSpliceOutSats(theirs)).toBe(90_000 - 1803);
        });

        it('keeps the smallest reserve LDK allows on a small channel', () => {
            const small = {
                ...channel,
                feeSats: 183,
                capacity: 30_000,
                localBalance: 30_000,
                sendingCapacity: 29_700,
                weOpenedChannel: false
            };
            const max = getMaxSpliceOutSats(small);
            expect(max).toBe(30_000 - 354 - 183);
            expect(passes(max + 1, small)).toBe(false);
        });

        it('is nothing when the rest is below the smallest payout', () => {
            expect(
                getMaxSpliceOutSats({ ...channel, sendingCapacity: 2348 })
            ).toBe(0);
            expect(
                getMaxSpliceOutSats({ ...channel, sendingCapacity: 2349 })
            ).toBe(546);
        });
    });

    describe('getMaxSpliceInSats', () => {
        // ldk-node's splice_in_max_wallet_spend_sats
        it("leaves room for the most ldk-node's check allows for", () => {
            expect(
                getMaxSpliceInSats({
                    feeRatePerKw: 1000,
                    availableSats: 75_000,
                    coins: [60_000, 40_000]
                })
            ).toBe(75_000 - 1141 - 124 - 546);
        });

        it('allows for change that costs more to spend than it holds', () => {
            expect(
                getMaxSpliceInSats({
                    feeRatePerKw: 25_000,
                    availableSats: 100_000,
                    coins: [100_000]
                })
            ).toBe(100_000 - 21_725 - 3100 - 6800);
        });

        // spending a coin costs 6,800 at this rate
        it('leaves out coins that cost more to spend than they hold', () => {
            expect(
                getMaxSpliceInSats({
                    feeRatePerKw: 25_000,
                    availableSats: 106_800,
                    coins: [100_000, 6800]
                })
            ).toBe(100_000 - 21_725 - 3100 - 6800);
        });

        it('never goes below zero', () => {
            expect(
                getMaxSpliceInSats({
                    feeRatePerKw: 25_000,
                    availableSats: 10_000,
                    coins: [10_000]
                })
            ).toBe(0);
        });
    });
});
