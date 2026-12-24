jest.mock('./ThemeUtils', () => ({
    themeColor: jest.fn((name: string) => name)
}));

import {
    boundedPercent,
    budgetHealthColor,
    budgetSegments,
    remainingPercent
} from './NWCBudgetDisplayUtils';

describe('budgetHealthColor', () => {
    it('is green below 60%, orange from 60% and red from 80%', () => {
        expect(budgetHealthColor(0)).toBe('success');
        expect(budgetHealthColor(59.9)).toBe('success');
        expect(budgetHealthColor(60)).toBe('highlight');
        expect(budgetHealthColor(79.9)).toBe('highlight');
        expect(budgetHealthColor(80)).toBe('warning');
        expect(budgetHealthColor(120)).toBe('warning');
    });
});

describe('boundedPercent', () => {
    it('keeps 0% and 100% for an empty and a full budget', () => {
        expect(boundedPercent(0)).toBe(0);
        expect(boundedPercent(0.4)).toBe(1);
        expect(boundedPercent(50.4)).toBe(50);
        expect(boundedPercent(99.6)).toBe(99);
        expect(boundedPercent(100)).toBe(100);
        expect(boundedPercent(120)).toBe(100);
        expect(boundedPercent(NaN)).toBe(0);
    });
});

describe('remainingPercent', () => {
    it('rounds, and stays within 0 to 100', () => {
        expect(remainingPercent(65_000, 100_000)).toBe(65);
        expect(remainingPercent(0, 100_000)).toBe(0);
        expect(remainingPercent(10, 0)).toBe(0);
    });

    it('never shows 0% with sats left, or 100% with sats spent', () => {
        expect(remainingPercent(4, 1_000)).toBe(1);
        expect(remainingPercent(996, 1_000)).toBe(99);
        expect(remainingPercent(1_000, 1_000)).toBe(100);
    });
});

describe('budgetSegments', () => {
    it('splits the budget into what is left, spent and pending', () => {
        expect(
            budgetSegments({
                limitSats: 100_000,
                spentSats: 30_000,
                pendingSats: 5_000
            })
        ).toEqual([
            { key: 'remaining', sats: 65_000, fraction: 0.65 },
            { key: 'spent', sats: 30_000, fraction: 0.3 },
            { key: 'pending', sats: 5_000, fraction: 0.05 }
        ]);
    });

    it('fills the whole with spending past the limit', () => {
        const [remaining, spent, pending] = budgetSegments({
            limitSats: 1_000,
            spentSats: 1_500,
            pendingSats: 500
        });
        expect(remaining.fraction).toBe(0);
        expect(spent.fraction).toBe(0.75);
        expect(pending.fraction).toBe(0.25);
    });
});
