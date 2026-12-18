import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { CircularProgressBase } from 'react-native-circular-progress-indicator';
import { Icon } from '@rneui/themed';

import Amount from '../../../components/Amount';

import { themeColor } from '../../../utils/ThemeUtils';
import { localeString } from '../../../utils/LocaleUtils';
import { nextBudgetRenewal } from '../../../utils/NWCConnectionFormUtils';

import { BudgetRenewalType } from '../../../models/NWCConnection';

import { BUDGET_CAUTION_PERCENT, budgetHealthColor } from './BudgetProgressBar';
import { useReduceMotion } from './form/AnimatedEntry';

const SIZE = 168;
const STROKE = 14;
const DRAW_MS = 700;
const DAY_MS = 24 * 60 * 60 * 1000;

const TITLE_KEYS: Record<BudgetRenewalType, string> = {
    [BudgetRenewalType.Never]: 'views.Settings.NostrWalletConnect.budget',
    [BudgetRenewalType.Daily]:
        'views.Settings.NostrWalletConnect.budgetTitle.daily',
    [BudgetRenewalType.Weekly]:
        'views.Settings.NostrWalletConnect.budgetTitle.weekly',
    [BudgetRenewalType.Monthly]:
        'views.Settings.NostrWalletConnect.budgetTitle.monthly',
    [BudgetRenewalType.Yearly]:
        'views.Settings.NostrWalletConnect.budgetTitle.yearly'
};

type SegmentKey = 'remaining' | 'spent' | 'pending';

export interface BudgetSegment {
    key: SegmentKey;
    sats: number;
    // the share of the ring, 0 to 1
    fraction: number;
}

/**
 * The ring's parts, in the order they are drawn. A budget spent past its
 * limit fills the ring with what was spent and is pending.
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
    const parts: [SegmentKey, number][] = [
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

/**
 * The share of the budget left, as a whole percent. Something left never
 * shows as 0%, and something spent never as 100%.
 */
export const remainingPercent = (remainingSats: number, limitSats: number) => {
    if (limitSats <= 0 || remainingSats <= 0) return 0;
    if (remainingSats >= limitSats) return 100;
    const percent = Math.round((remainingSats / limitSats) * 100);
    return Math.max(1, Math.min(99, percent));
};

/** When the budget starts over, in whole days from now. */
export const renewalText = (
    renewal: BudgetRenewalType,
    periodStart?: Date,
    now: number = Date.now()
): string => {
    const next = nextBudgetRenewal(renewal, periodStart, now);
    if (!next) {
        return localeString(
            'views.Settings.NostrWalletConnect.budgetDoesNotRenew'
        );
    }
    const days = Math.floor((next.getTime() - now) / DAY_MS);
    if (days < 1) {
        return localeString(
            'views.Settings.NostrWalletConnect.budgetRenewsWithinDay'
        );
    }
    if (days === 1) {
        return localeString(
            'views.Settings.NostrWalletConnect.budgetRenewsInOneDay'
        );
    }
    return localeString('views.Settings.NostrWalletConnect.budgetRenewsIn', {
        count: days
    });
};

// pending is the spending colour, lighter: held, not yet spent
const PENDING_OPACITY = 0.45;

/** One ring of the chart: its value from 0 to 100, starting at the top. */
function Ring({
    value,
    color,
    trackColor,
    duration
}: {
    value: number;
    color: string;
    // the empty part's colour; with none it is left clear, for a ring
    // drawn over another
    trackColor?: string;
    duration: number;
}) {
    return (
        <CircularProgressBase
            value={value}
            maxValue={100}
            radius={SIZE / 2}
            duration={duration}
            activeStrokeColor={color}
            activeStrokeWidth={STROKE}
            inActiveStrokeColor={trackColor || 'transparent'}
            inActiveStrokeOpacity={trackColor ? 1 : 0}
            inActiveStrokeWidth={STROKE}
            strokeLinecap="butt"
        />
    );
}

function LegendRow({
    color,
    opacity = 1,
    outlined,
    label,
    sats,
    bold
}: {
    color?: string;
    opacity?: number;
    // a dot in the track's colour, outlined so it shows on any background
    outlined?: boolean;
    label: string;
    sats: number;
    bold?: boolean;
}) {
    return (
        <View style={styles.legendRow}>
            <View style={styles.legendLabel}>
                {color && (
                    <View
                        style={[
                            styles.dot,
                            { backgroundColor: color, opacity },
                            outlined && {
                                borderWidth: 1,
                                borderColor: themeColor('secondaryText')
                            }
                        ]}
                    />
                )}
                <Text
                    style={[
                        styles.text,
                        bold && styles.bold,
                        {
                            color: bold
                                ? themeColor('text')
                                : themeColor('secondaryText')
                        }
                    ]}
                >
                    {label}
                </Text>
            </View>
            <Amount sats={sats} toggleable />
        </View>
    );
}

/**
 * A connection's budget as a ring: what is spent, and pending a lighter
 * shade of it, over a track for what is left. The spending is green below
 * 60% of the budget, orange from 60% and red from 80%. The share left is in
 * the middle, with a legend of the amounts and when the budget starts over.
 */
export default function BudgetDonut({
    limitSats,
    spentSats,
    pendingSats,
    remainingSats,
    renewal,
    periodStart
}: {
    limitSats: number;
    spentSats: number;
    pendingSats: number;
    remainingSats: number;
    renewal: BudgetRenewalType;
    // when the current budget period began
    periodStart?: Date;
}) {
    const segments = budgetSegments({ limitSats, spentSats, pendingSats });
    const percent = remainingPercent(remainingSats, limitSats);
    // spending takes its colour from how much of the budget it uses; what
    // is left is the plain track, so only the spending stands out
    const usedPercent =
        limitSats > 0 ? ((spentSats + pendingSats) / limitSats) * 100 : 0;
    const healthColor = budgetHealthColor(usedPercent);
    const percentColor =
        usedPercent >= BUDGET_CAUTION_PERCENT
            ? healthColor
            : themeColor('text');
    const [, spent, pending] = segments;
    // the ring is drawn from empty when it first shows, unless the system
    // asks for less motion
    const duration = useReduceMotion() ? 0 : DRAW_MS;

    const remainingLabel = localeString(
        'views.Settings.NostrWalletConnect.budgetRemainingLabel'
    );

    return (
        <View style={styles.container}>
            <Text style={[styles.title, { color: themeColor('text') }]}>
                {localeString(TITLE_KEYS[renewal] || TITLE_KEYS.never)}
            </Text>
            <View
                style={styles.chart}
                accessible
                accessibilityRole="progressbar"
                accessibilityLabel={`${percent}% ${remainingLabel}`}
                accessibilityValue={{ min: 0, max: 100, now: percent }}
            >
                {/* three rings on top of each other: the track, spent and
                    pending together in a lighter shade, and spent */}
                <Ring
                    value={0}
                    color={healthColor}
                    trackColor={themeColor('secondary')}
                    duration={duration}
                />
                {pending.sats > 0 && (
                    <View
                        style={[styles.layer, { opacity: PENDING_OPACITY }]}
                        testID="budget-pending-ring"
                    >
                        <Ring
                            value={(spent.fraction + pending.fraction) * 100}
                            color={healthColor}
                            duration={duration}
                        />
                    </View>
                )}
                <View style={styles.layer}>
                    <Ring
                        value={spent.fraction * 100}
                        color={healthColor}
                        duration={duration}
                    />
                </View>
                <View style={styles.center} pointerEvents="none">
                    <Text style={[styles.percent, { color: percentColor }]}>
                        {`${percent}%`}
                    </Text>
                    <Text
                        style={[
                            styles.text,
                            { color: themeColor('secondaryText') }
                        ]}
                    >
                        {remainingLabel}
                    </Text>
                </View>
            </View>

            <View style={styles.legend}>
                {segments
                    .filter(
                        (segment) =>
                            segment.key !== 'pending' || segment.sats > 0
                    )
                    .map((segment) => (
                        <LegendRow
                            key={segment.key}
                            color={
                                segment.key === 'remaining'
                                    ? themeColor('secondary')
                                    : healthColor
                            }
                            opacity={
                                segment.key === 'pending' ? PENDING_OPACITY : 1
                            }
                            outlined={segment.key === 'remaining'}
                            label={localeString(
                                segment.key === 'remaining'
                                    ? 'views.Settings.NostrWalletConnect.budgetRemainingLabel'
                                    : segment.key === 'spent'
                                    ? 'views.Settings.NostrWalletConnect.budgetSpent'
                                    : 'views.Settings.NostrWalletConnect.budgetPending'
                            )}
                            sats={
                                segment.key === 'remaining'
                                    ? remainingSats
                                    : segment.sats
                            }
                        />
                    ))}
                <View
                    style={[
                        styles.divider,
                        { backgroundColor: themeColor('secondary') }
                    ]}
                />
                <LegendRow
                    label={localeString(
                        'views.Settings.NostrWalletConnect.budgetTotal'
                    )}
                    sats={limitSats}
                    bold
                />
            </View>

            <View style={styles.renewal}>
                <Icon
                    name="autorenew"
                    size={16}
                    color={themeColor('secondaryText')}
                />
                <Text
                    style={[
                        styles.text,
                        { color: themeColor('secondaryText') }
                    ]}
                >
                    {renewalText(renewal, periodStart)}
                </Text>
            </View>
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        alignItems: 'center',
        marginBottom: 24,
        gap: 16
    },
    title: {
        fontSize: 16,
        fontFamily: 'Roboto-Regular',
        fontWeight: '600'
    },
    chart: {
        width: SIZE,
        height: SIZE
    },
    layer: {
        position: 'absolute',
        top: 0,
        left: 0
    },
    center: {
        position: 'absolute',
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        alignItems: 'center',
        justifyContent: 'center'
    },
    percent: {
        fontSize: 30,
        fontFamily: 'Roboto-Regular',
        fontWeight: '600'
    },
    legend: {
        alignSelf: 'stretch',
        gap: 10
    },
    legendRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center'
    },
    legendLabel: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10
    },
    dot: {
        width: 10,
        height: 10,
        borderRadius: 5
    },
    divider: {
        height: StyleSheet.hairlineWidth,
        marginVertical: 2
    },
    renewal: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6
    },
    text: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular'
    },
    bold: {
        fontWeight: '600'
    }
});
