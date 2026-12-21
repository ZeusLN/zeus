import * as React from 'react';
import { StyleSheet, TouchableOpacity, View } from 'react-native';

import SecurityStrengthIndicator from '../SecurityStrengthIndicator';
import Text from '../Text';
import {
    PqChannelProtectionTier,
    normalizePqChannelPolicy
} from '../../utils/ChannelCryptoUtils';
import { localeString } from '../../utils/LocaleUtils';
import { getChannelSecurityCue } from '../../utils/QuantumTripwireUtils';
import { themeColor } from '../../utils/ThemeUtils';

export interface ChannelProtectionOptionMeta {
    value: PqChannelProtectionTier;
    titleKey: string;
    shortKey: string;
    descriptionKey: string;
    secondaryDescriptionKey?: string;
    recommended?: boolean;
    discouraged?: boolean;
}

export const CHANNEL_PROTECTION_OPTIONS: ChannelProtectionOptionMeta[] = [
    {
        value: 'hashstone_preferred',
        titleKey: 'views.Channels.protection.doubleProtection.title',
        shortKey: 'views.Channels.protection.doubleProtection.short',
        descriptionKey:
            'views.Channels.protection.doubleProtection.description',
        recommended: true
    },
    {
        value: 'pq_hashcover_tree',
        titleKey: 'views.Channels.protection.lowestFee.title',
        shortKey: 'views.Channels.protection.lowestFee.short',
        descriptionKey: 'views.Channels.protection.lowestFee.description'
    },
    {
        value: 'pq_triple_bagged',
        titleKey: 'views.Channels.protection.alwaysShrincs.title',
        shortKey: 'views.Channels.protection.alwaysShrincs.short',
        descriptionKey: 'views.Channels.protection.alwaysShrincs.description'
    },
    {
        value: 'classical',
        titleKey: 'views.Channels.protection.classical.title',
        shortKey: 'views.Channels.protection.classical.short',
        descriptionKey: 'views.Channels.protection.classical.description',
        secondaryDescriptionKey: 'views.Receive.p2wkhTestPeriodNote',
        discouraged: true
    }
];

export function getChannelProtectionOptionMeta(
    value?: PqChannelProtectionTier | string | null
): ChannelProtectionOptionMeta {
    const normalized = normalizePqChannelPolicy(value);
    return (
        CHANNEL_PROTECTION_OPTIONS.find((opt) => opt.value === normalized) ??
        CHANNEL_PROTECTION_OPTIONS[0]
    );
}

interface ChannelProtectionSelectorProps {
    value: PqChannelProtectionTier;
    onChange: (next: PqChannelProtectionTier) => void;
    isPublic?: boolean;
    showHeader?: boolean;
    inModal?: boolean;
    tripwireActive?: boolean;
}

export default function ChannelProtectionSelector({
    value,
    onChange,
    isPublic = false,
    showHeader = true,
    inModal = false,
    tripwireActive = false
}: ChannelProtectionSelectorProps) {
    const selectedValue = normalizePqChannelPolicy(value);

    return (
        <View>
            {showHeader && (
                <Text
                    style={{
                        ...styles.heading,
                        color: themeColor('text')
                    }}
                >
                    {localeString('views.Channels.protection.title')}
                </Text>
            )}
            <Text
                style={{
                    ...styles.intro,
                    color: themeColor('secondaryText')
                }}
            >
                {localeString('views.Channels.protection.intro')}
            </Text>

            {CHANNEL_PROTECTION_OPTIONS.map((option) => {
                const selected = selectedValue === option.value;
                const isRecommended = tripwireActive
                    ? option.value === 'pq_triple_bagged'
                    : Boolean(option.recommended);
                return (
                    <TouchableOpacity
                        key={option.value}
                        testID={`channel-protection-option-${option.value}`}
                        accessibilityRole="radio"
                        accessibilityState={{ selected }}
                        onPress={() => onChange(option.value)}
                        style={{
                            ...styles.card,
                            backgroundColor: themeColor('secondary'),
                            borderColor: selected
                                ? themeColor('highlight')
                                : inModal
                                ? themeColor('secondaryText')
                                : themeColor('separator'),
                            borderWidth: selected ? 2 : 1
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
                                            ...styles.optionTitle,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString(option.titleKey)}
                                    </Text>
                                    {isRecommended && (
                                        <View
                                            style={{
                                                ...styles.recommendedPill,
                                                borderColor:
                                                    themeColor('success')
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    ...styles.recommendedText,
                                                    color: themeColor('success')
                                                }}
                                            >
                                                {localeString(
                                                    'views.Channels.protection.recommended'
                                                )}
                                            </Text>
                                        </View>
                                    )}
                                    {option.discouraged && (
                                        <View
                                            style={{
                                                ...styles.discouragedPill,
                                                borderColor:
                                                    themeColor('secondaryText')
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    ...styles.recommendedText,
                                                    color: themeColor(
                                                        'secondaryText'
                                                    )
                                                }}
                                            >
                                                {localeString(
                                                    'views.Settings.PostQuantum.discouragedBadge'
                                                )}
                                            </Text>
                                        </View>
                                    )}
                                </View>
                                <SecurityStrengthIndicator
                                    cue={getChannelSecurityCue(
                                        option.value,
                                        tripwireActive
                                    )}
                                    testID={`channel-security-cue-${option.value}`}
                                />
                                <Text
                                    style={{
                                        ...styles.optionDescription,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(option.descriptionKey)}
                                </Text>
                                {option.secondaryDescriptionKey && (
                                    <Text
                                        style={{
                                            ...styles.secondaryDescription,
                                            color: themeColor('secondaryText')
                                        }}
                                    >
                                        {localeString(
                                            option.secondaryDescriptionKey
                                        )}
                                    </Text>
                                )}
                            </View>
                        </View>
                    </TouchableOpacity>
                );
            })}

            {isPublic && selectedValue === 'pq_hashcover_tree' && (
                <View
                    testID="public-lowest-fee-warning"
                    style={{
                        ...styles.warningBox,
                        borderColor: themeColor('warning')
                    }}
                >
                    <Text
                        style={{
                            ...styles.warningText,
                            color: themeColor('warning')
                        }}
                    >
                        {localeString(
                            'views.Channels.protection.publicLowestFeeWarning'
                        )}
                    </Text>
                </View>
            )}
        </View>
    );
}

const styles = StyleSheet.create({
    heading: {
        fontFamily: 'Roboto-Bold',
        fontSize: 18,
        marginBottom: 6
    },
    intro: {
        fontFamily: 'Roboto-Regular',
        fontSize: 14,
        lineHeight: 20,
        marginBottom: 14
    },
    card: {
        borderRadius: 8,
        padding: 14,
        marginBottom: 12
    },
    radioRow: {
        flexDirection: 'row',
        alignItems: 'flex-start'
    },
    radioOuter: {
        width: 20,
        height: 20,
        borderRadius: 10,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
        marginRight: 12,
        marginTop: 2
    },
    radioInner: {
        width: 10,
        height: 10,
        borderRadius: 5
    },
    cardBody: {
        flex: 1
    },
    titleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        marginBottom: 4
    },
    optionTitle: {
        fontFamily: 'Roboto-Bold',
        fontSize: 16,
        marginRight: 8
    },
    recommendedPill: {
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: 8,
        paddingVertical: 2,
        backgroundColor: 'rgba(63, 175, 104, 0.14)'
    },
    discouragedPill: {
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: 8,
        paddingVertical: 2,
        backgroundColor: 'rgba(158, 158, 158, 0.14)'
    },
    recommendedText: {
        fontFamily: 'Roboto-Medium',
        fontSize: 11
    },
    optionDescription: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13,
        lineHeight: 19
    },
    secondaryDescription: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 18,
        marginTop: 8
    },
    warningBox: {
        borderWidth: 1,
        borderRadius: 8,
        padding: 12,
        backgroundColor: 'rgba(245, 166, 35, 0.12)',
        marginTop: 4,
        marginBottom: 8
    },
    warningText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13,
        lineHeight: 18
    }
});
