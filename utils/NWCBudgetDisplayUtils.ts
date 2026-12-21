import { themeColor } from './ThemeUtils';

/**
 * How a connection's budget is shown, shared by its bar and its ring. The
 * amounts themselves (spent, pending, left, the share used) come from
 * NWCConnection; these only turn them into colours, percents and parts.
 */

// how much of a budget is used when its spending turns orange, then red
export const BUDGET_CAUTION_PERCENT = 60;
export const BUDGET_DANGER_PERCENT = 80;

/**
 * The colour of a budget's spending for how much of it is used: green below
 * 60%, orange (the highlight colour) from 60%, and red from 80%. The red
 * is the theme's warning colour, as its error colour is too dark to read on
 * a dark background.
 */
export const budgetHealthColor = (usedPercent: number): string =>
    usedPercent >= BUDGET_DANGER_PERCENT
        ? themeColor('warning')
        : usedPercent >= BUDGET_CAUTION_PERCENT
        ? themeColor('highlight')
        : themeColor('success');

/**
 * A share of a budget as a whole percent, keeping 0% for nothing and 100%
 * for all of it: 0.4% shows as 1%, and 99.6% as 99%.
 */
export const boundedPercent = (percent: number): number => {
    if (!(percent > 0)) return 0;
    if (percent >= 100) return 100;
    return Math.max(1, Math.min(99, Math.round(percent)));
};

/**
 * The share of the budget left, as a whole percent. Something left never
 * shows as 0%, and something spent never as 100%.
 */
export const remainingPercent = (remainingSats: number, limitSats: number) =>
    limitSats > 0 ? boundedPercent((remainingSats / limitSats) * 100) : 0;

export type BudgetSegmentKey = 'remaining' | 'spent' | 'pending';

export interface BudgetSegment {
    key: BudgetSegmentKey;
    sats: number;
    // the share of the whole, 0 to 1
    fraction: number;
}

/**
 * A budget's parts, in the order they are drawn. A budget spent past its
 * limit is filled with what was spent and is pending.
 */
export const budgetSegments = ({
    limitSats,
    spentSats,
    pendingSats
}: {
    limitSats: number;
    spentSats: number;
    pendingSats: number;
}): BudgetSegment[] => {
    const spent = Math.max(0, spentSats);
    const pending = Math.max(0, pendingSats);
    const remaining = Math.max(0, limitSats - spent - pending);
    const whole = Math.max(limitSats, spent + pending);
    const parts: [BudgetSegmentKey, number][] = [
        ['remaining', remaining],
        ['spent', spent],
        ['pending', pending]
    ];
    return parts.map(([key, sats]) => ({
        key,
        sats,
        fraction: whole > 0 ? sats / whole : 0
    }));
};
