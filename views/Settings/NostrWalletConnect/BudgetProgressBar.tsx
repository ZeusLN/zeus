import React from 'react';
import { StyleSheet, View } from 'react-native';

import { themeColor } from '../../../utils/ThemeUtils';
import { localeString } from '../../../utils/LocaleUtils';
import {
    boundedPercent,
    budgetHealthColor
} from '../../../utils/NWCBudgetDisplayUtils';

// a spend this small still shows as a sliver, not an empty track
const MIN_VISIBLE_PERCENT = 2;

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
            accessibilityLabel={localeString(
                'views.Settings.NostrWalletConnect.budgetUsedBar'
            )}
            accessibilityValue={{
                min: 0,
                max: 100,
                now: boundedPercent(percent)
            }}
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
