import React from 'react';
import { StyleSheet, View } from 'react-native';

import { themeColor } from '../../../utils/ThemeUtils';

// a spend this small still shows as a sliver, not an empty track
const MIN_VISIBLE_PERCENT = 2;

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

/** How much of a connection's budget is spent, as a thin bar. */
export default function BudgetProgressBar({
    percentage
}: {
    percentage: number;
}) {
    const percent = Math.max(0, Math.min(100, percentage || 0));
    const color = budgetHealthColor(percent);
    return (
        <View
            accessible
            accessibilityRole="progressbar"
            accessibilityValue={{ min: 0, max: 100, now: Math.round(percent) }}
            style={[styles.track, { backgroundColor: themeColor('secondary') }]}
        >
            {percent > 0 && (
                <View
                    testID="budget-progress-fill"
                    style={[
                        styles.fill,
                        {
                            width: `${Math.max(percent, MIN_VISIBLE_PERCENT)}%`,
                            backgroundColor: color
                        }
                    ]}
                />
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    track: {
        height: 6,
        borderRadius: 3,
        overflow: 'hidden'
    },
    fill: {
        height: '100%',
        borderRadius: 3
    }
});
