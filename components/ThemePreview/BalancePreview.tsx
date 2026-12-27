import * as React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import LightningSvg from '../SVG/LightningSvg';
import OnChainSvg from '../SVG/OnChainSvg';

import { localeString } from '../../utils/LocaleUtils';

import CaretRight from '../../assets/images/SVG/Caret Right.svg';
import CaretUp from '../../assets/images/SVG/Caret Up.svg';

import {
    PreviewTabBar,
    PreviewWalletHeader,
    SatAmount,
    ThemeColor
} from './parts';

// Mirrors views/Wallet/BalancePane.tsx, components/BalanceLayerPill.tsx,
// and components/RecentActivityPreview.tsx
export default function BalancePreview({
    theme,
    color
}: {
    theme: string;
    color: ThemeColor;
}) {
    const light = color('generalStyle') === 'light';
    const pillBg = light ? '#F3F4F6' : color('secondary');
    const pillBorder = light
        ? 'rgba(17, 24, 39, 0.10)'
        : 'rgba(255, 255, 255, 0.12)';
    const cardBg = light
        ? '#FFFFFF'
        : color('modalBackground') || color('secondary');
    const cardBorder = light
        ? 'rgba(17, 24, 39, 0.10)'
        : 'rgba(255, 255, 255, 0.10)';
    const divider = light
        ? 'rgba(17, 24, 39, 0.08)'
        : 'rgba(255, 255, 255, 0.08)';
    const textColor = color('text');
    const secondaryText = color('secondaryText');

    const previewItems = [
        {
            key: 'rx-ln',
            title: localeString('views.Activity.youReceived'),
            subtitle: localeString('general.lightning'),
            amount: '50,000',
            time: '2m',
            amountColor: color('success')
        },
        {
            key: 'tx-ln',
            title: localeString('views.Activity.youSent'),
            subtitle: localeString('general.lightning'),
            amount: '12,500',
            time: '1h',
            amountColor: color('warning')
        },
        {
            key: 'rx-chain',
            title: localeString('views.Activity.youReceived'),
            subtitle: localeString('general.onchain'),
            amount: '404,790',
            time: '1d',
            amountColor: color('success')
        }
    ];

    return (
        <View style={styles.container}>
            <PreviewWalletHeader color={color} />
            <View style={styles.total}>
                <SatAmount
                    sats="1,250,000"
                    color={textColor}
                    unitColor={secondaryText}
                    fontSize={40}
                />
                <View
                    style={[
                        styles.layerPill,
                        {
                            backgroundColor: pillBg,
                            borderColor: pillBorder
                        }
                    ]}
                >
                    <View style={styles.layerIconsRow}>
                        <View
                            style={[
                                styles.layerIconWrap,
                                { borderColor: pillBg, zIndex: 2 }
                            ]}
                        >
                            <LightningSvg
                                theme={theme}
                                width={42}
                                height={42}
                            />
                        </View>
                        <View
                            style={[
                                styles.layerIconWrap,
                                {
                                    borderColor: pillBg,
                                    // eslint-disable-next-line zeus/no-negative-layout-offset -- intentional: overlapping layer badges
                                    marginLeft: -9,
                                    zIndex: 1
                                }
                            ]}
                        >
                            <OnChainSvg theme={theme} width={42} height={42} />
                        </View>
                    </View>
                    <Text style={[styles.layerPillLabel, { color: textColor }]}>
                        {localeString('general.balances')}
                    </Text>
                    <CaretRight fill={secondaryText} width={9} height={9} />
                </View>
            </View>

            <View
                style={[
                    styles.activityCard,
                    {
                        backgroundColor: cardBg,
                        borderColor: cardBorder
                    }
                ]}
            >
                <View
                    style={[
                        styles.activityCardHeader,
                        { borderBottomColor: divider }
                    ]}
                >
                    <Text
                        style={[styles.activityCardTitle, { color: textColor }]}
                    >
                        {localeString('components.RecentActivityPreview.title')}
                    </Text>
                    <View style={styles.viewAllRow}>
                        <Text
                            style={[
                                styles.viewAllText,
                                { color: secondaryText }
                            ]}
                        >
                            {localeString(
                                'components.RecentActivityPreview.viewAll'
                            )}
                        </Text>
                        <CaretRight fill={secondaryText} width={9} height={9} />
                    </View>
                </View>

                {previewItems.map((item, index) => (
                    <View
                        key={item.key}
                        style={[
                            styles.activityRow,
                            index > 0 && {
                                borderTopWidth: StyleSheet.hairlineWidth,
                                borderTopColor: divider
                            }
                        ]}
                    >
                        <View style={styles.activityRowTop}>
                            <Text
                                style={[
                                    styles.activityTitle,
                                    { color: textColor }
                                ]}
                            >
                                {item.title}
                            </Text>
                            <SatAmount
                                sats={item.amount}
                                color={item.amountColor}
                                unitColor={item.amountColor}
                                fontSize={14}
                            />
                        </View>
                        <View style={styles.activityRowBottom}>
                            <Text
                                style={[
                                    styles.activitySubtitle,
                                    { color: secondaryText }
                                ]}
                            >
                                {item.subtitle}
                            </Text>
                            <Text
                                style={[
                                    styles.activitySubtitle,
                                    { color: secondaryText }
                                ]}
                            >
                                {item.time}
                            </Text>
                        </View>
                    </View>
                ))}
            </View>

            <View style={styles.activity}>
                <CaretUp fill={textColor} />
                <Text style={[styles.activityText, { color: textColor }]}>
                    {localeString('general.activity')}
                </Text>
            </View>
            <PreviewTabBar color={color} active="balance" />
        </View>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1
    },
    total: {
        alignItems: 'center',
        marginTop: 40,
        marginBottom: 28
    },
    layerPill: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 14,
        borderRadius: 999,
        borderWidth: 1,
        paddingVertical: 2,
        paddingLeft: 4,
        paddingRight: 14
    },
    layerIconsRow: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    layerIconWrap: {
        width: 36,
        height: 36,
        borderRadius: 18,
        borderWidth: 2,
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden'
    },
    layerPillLabel: {
        marginLeft: 10,
        marginRight: 6,
        fontSize: 14,
        fontFamily: 'Roboto-Medium'
    },
    activityCard: {
        marginHorizontal: 16,
        borderRadius: 16,
        borderWidth: 1,
        overflow: 'hidden'
    },
    activityCardHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 12,
        borderBottomWidth: StyleSheet.hairlineWidth
    },
    activityCardTitle: {
        fontSize: 14,
        fontFamily: 'Roboto-Medium'
    },
    viewAllRow: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    viewAllText: {
        fontSize: 12,
        fontFamily: 'Roboto-Medium',
        marginRight: 4
    },
    activityRow: {
        paddingHorizontal: 16,
        paddingVertical: 11
    },
    activityRowTop: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between'
    },
    activityRowBottom: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginTop: 3
    },
    activityTitle: {
        fontSize: 14,
        fontFamily: 'Roboto-Medium'
    },
    activitySubtitle: {
        fontSize: 12,
        fontFamily: 'Roboto-Regular'
    },
    activity: {
        position: 'absolute',
        bottom: 75,
        left: 0,
        right: 0,
        alignItems: 'center'
    },
    activityText: {
        marginTop: 7,
        fontFamily: 'Roboto-Regular'
    }
});
