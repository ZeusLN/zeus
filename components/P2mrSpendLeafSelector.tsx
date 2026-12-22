import * as React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';

import SecurityStrengthIndicator from './SecurityStrengthIndicator';
import Text from './Text';
import type { P2mrSpendPath, ShrincsKeyState } from '../ldknode/LdkNode.d';
import { localeString } from '../utils/LocaleUtils';
import { getSpendModeSecurityCue } from '../utils/QuantumTripwireUtils';
import { themeColor } from '../utils/ThemeUtils';

export type MultiLeafSpendPath = 'ecc' | 'p521' | 'shrincs';

export function isMultiLeafSpendPath(
    path?: P2mrSpendPath | null
): path is 'ecc' | 'p521' | 'shrincs' {
    return path === 'ecc' || path === 'p521' || path === 'shrincs';
}

export function normalizeMultiLeafSpendPath(
    path?: P2mrSpendPath | null
): MultiLeafSpendPath {
    if (path === 'shrincs') return 'shrincs';
    if (path === 'p521') return 'p521';
    return 'ecc';
}

interface LeafOption {
    value: MultiLeafSpendPath;
    titleKey: string;
    descKey: string;
    badgeKey?: string;
    badgeTone?: 'highlight' | 'success';
}

interface P2mrSpendLeafSelectorProps {
    value: 'ecc' | 'p521' | 'shrincs';
    onChange: (next: MultiLeafSpendPath) => void;
    shrincsKeyState?: ShrincsKeyState | null;
    disabled?: boolean;
    showHeader?: boolean;
    tripwireActive?: boolean;
}

export default function P2mrSpendLeafSelector({
    value,
    onChange,
    shrincsKeyState,
    disabled = false,
    showHeader = true,
    tripwireActive = false
}: P2mrSpendLeafSelectorProps) {
    const normalizedValue = normalizeMultiLeafSpendPath(value);

    const options: LeafOption[] = [
        {
            value: 'ecc',
            titleKey: 'views.Send.p2mrSpendLeaf.normalTitle',
            descKey: 'views.Send.p2mrSpendLeaf.normalDesc',
            badgeKey: !tripwireActive
                ? 'views.Send.p2mrSpendLeaf.defaultBadge'
                : undefined,
            badgeTone: 'highlight'
        },
        {
            value: 'p521',
            titleKey: 'views.Send.p2mrSpendLeaf.p521Title',
            descKey: 'views.Send.p2mrSpendLeaf.p521Desc'
        },
        {
            value: 'shrincs',
            titleKey: 'views.Send.p2mrSpendLeaf.shrincsTitle',
            descKey: 'views.Send.p2mrSpendLeaf.shrincsDesc',
            badgeKey: tripwireActive
                ? 'views.Channels.protection.recommended'
                : undefined,
            badgeTone: 'success'
        }
    ];

    const shrincsMeta =
        shrincsKeyState?.state === 'stateful'
            ? localeString('views.Send.p2mrSpendLeaf.shrincsRemaining', {
                  count: shrincsKeyState.remaining
              })
            : shrincsKeyState?.state === 'stateless'
            ? localeString('views.Send.p2mrSpendLeaf.shrincsStateless')
            : null;

    return (
        <View>
            {showHeader && (
                <Text
                    style={{
                        ...styles.heading,
                        color: themeColor('text')
                    }}
                >
                    {localeString('views.Send.p2mrSpendLeaf.title')}
                </Text>
            )}
            {options.map((opt) => {
                const selected = normalizedValue === opt.value;
                return (
                    <TouchableOpacity
                        key={opt.value}
                        testID={`p2mr-spend-leaf-${opt.value}`}
                        accessibilityRole="radio"
                        accessibilityState={{ selected, disabled }}
                        disabled={disabled}
                        onPress={() => onChange(opt.value)}
                        style={{
                            ...styles.card,
                            backgroundColor: themeColor('secondary'),
                            borderColor: selected
                                ? themeColor('highlight')
                                : themeColor('separator'),
                            borderWidth: selected ? 2 : 1,
                            opacity: disabled ? 0.6 : 1
                        }}
                    >
                        <View style={styles.radioRow}>
                            <View
                                style={{
                                    ...styles.radioOuter,
                                    borderColor: selected
                                        ? themeColor('highlight')
                                        : themeColor('secondaryText')
                                }}
                            >
                                {selected && (
                                    <View
                                        style={{
                                            ...styles.radioInner,
                                            backgroundColor:
                                                themeColor('highlight')
                                        }}
                                    />
                                )}
                            </View>
                            <View style={styles.cardBody}>
                                <View style={styles.titleRow}>
                                    <Text
                                        style={{
                                            ...styles.title,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString(opt.titleKey)}
                                    </Text>
                                    {opt.badgeKey && (
                                        <View
                                            style={{
                                                ...styles.badge,
                                                borderColor: themeColor(
                                                    opt.badgeTone || 'highlight'
                                                ),
                                                backgroundColor:
                                                    opt.badgeTone === 'success'
                                                        ? 'rgba(63, 175, 104, 0.14)'
                                                        : 'rgba(255, 169, 0, 0.14)'
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    ...styles.badgeText,
                                                    color: themeColor(
                                                        opt.badgeTone ||
                                                            'highlight'
                                                    )
                                                }}
                                            >
                                                {localeString(opt.badgeKey)}
                                            </Text>
                                        </View>
                                    )}
                                </View>
                                <SecurityStrengthIndicator
                                    cue={getSpendModeSecurityCue(
                                        opt.value,
                                        tripwireActive
                                    )}
                                    testID={`spend-mode-security-cue-${opt.value}`}
                                />
                                <Text
                                    style={{
                                        ...styles.description,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(opt.descKey)}
                                </Text>
                                {opt.value === 'shrincs' && shrincsMeta && (
                                    <Text
                                        style={{
                                            ...styles.meta,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {shrincsMeta}
                                    </Text>
                                )}
                            </View>
                        </View>
                    </TouchableOpacity>
                );
            })}
            <Text
                style={{
                    ...styles.note,
                    color: themeColor('secondaryText')
                }}
            >
                {localeString('views.Send.p2mrSpendLeaf.singleLeafNote')}
            </Text>
        </View>
    );
}

const styles = StyleSheet.create({
    heading: {
        fontFamily: 'Roboto-Bold',
        fontSize: 16,
        marginBottom: 8
    },
    card: {
        borderRadius: 8,
        padding: 12,
        marginBottom: 8
    },
    radioRow: {
        flexDirection: 'row',
        alignItems: 'flex-start'
    },
    radioOuter: {
        width: 18,
        height: 18,
        borderRadius: 9,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 10,
        marginTop: 2
    },
    radioInner: {
        width: 8,
        height: 8,
        borderRadius: 4
    },
    cardBody: {
        flex: 1
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        marginBottom: 3
    },
    title: {
        fontFamily: 'Roboto-Bold',
        fontSize: 14,
        marginRight: 8
    },
    badge: {
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: 7,
        paddingVertical: 1,
        backgroundColor: 'rgba(255, 169, 0, 0.14)'
    },
    badgeText: {
        fontFamily: 'Roboto-Medium',
        fontSize: 11
    },
    description: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 17
    },
    meta: {
        fontFamily: 'Roboto-Medium',
        fontSize: 12,
        marginTop: 6
    },
    note: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 17,
        marginTop: 4
    }
});
