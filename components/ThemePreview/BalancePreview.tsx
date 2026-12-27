import * as React from 'react';
import { StyleSheet, Text, View } from 'react-native';

import LinearGradient from '../LinearGradient';
import LightningSvg from '../SVG/LightningSvg';
import OnChainSvg from '../SVG/OnChainSvg';
import { getLayerCardPaletteFor } from '../LayerBalances/layerCardTheme';

import { localeString } from '../../utils/LocaleUtils';
import { isLightTheme } from '../../utils/ThemeUtils';

import Add from '../../assets/images/SVG/Add.svg';
import CaretDown from '../../assets/images/SVG/Caret Down.svg';
import CaretUp from '../../assets/images/SVG/Caret Up.svg';
import Receive from '../../assets/images/SVG/Receive.svg';
import Send from '../../assets/images/SVG/Send.svg';

import {
    PreviewTabBar,
    PreviewWalletHeader,
    SatAmount,
    ThemeColor
} from './parts';

// Mirrors views/Wallet/BalancePane.tsx and components/LayerBalances
export default function BalancePreview({
    theme,
    color
}: {
    theme: string;
    color: ThemeColor;
}) {
    const light = isLightTheme(theme);
    const lightningPalette = getLayerCardPaletteFor(color, light, 'lightning');
    const onchainPalette = getLayerCardPaletteFor(color, light, 'onchain');

    const hasAccentButton = Boolean(
        color('buttonGradient') || color('buttonBackground')
    );
    const hasExplicitHeaderText =
        Boolean(color('buttonText')) || (light && !hasAccentButton);
    const lightningUnitColor = hasExplicitHeaderText
        ? lightningPalette.headerText
        : color('secondaryText');
    const onchainUnitColor = hasExplicitHeaderText
        ? onchainPalette.headerText
        : color('secondaryText');

    const previewChannels = [
        { name: 'Olympus', sats: '520,000' },
        { name: 'ACINQ', sats: '325,210' }
    ];

    return (
        <View style={styles.container}>
            <PreviewWalletHeader color={color} />
            <View style={styles.total}>
                <SatAmount
                    sats="1,250,000"
                    color={color('text')}
                    unitColor={color('secondaryText')}
                    fontSize={40}
                />
            </View>

            {/* Expanded Lightning card */}
            <View
                style={[
                    styles.card,
                    {
                        backgroundColor: lightningPalette.cardSurface,
                        borderColor: lightningPalette.cardBorder
                    }
                ]}
            >
                <LinearGradient
                    colors={lightningPalette.headerColors}
                    style={styles.cardHeader}
                >
                    <View style={styles.cardHeaderLeft}>
                        <LightningSvg theme={theme} width={36} height={36} />
                        <Text
                            style={[
                                styles.cardTitle,
                                { color: lightningPalette.headerText }
                            ]}
                        >
                            {localeString('general.lightning')}
                        </Text>
                    </View>
                    <View style={styles.cardHeaderRight}>
                        <SatAmount
                            sats="845,210"
                            color={lightningPalette.headerText}
                            unitColor={lightningUnitColor}
                        />
                        <View style={styles.chevronUp}>
                            <CaretDown
                                fill={lightningPalette.headerText}
                                width={12}
                                height={12}
                            />
                        </View>
                    </View>
                </LinearGradient>

                <View
                    style={[
                        styles.quickActionsRow,
                        { backgroundColor: lightningPalette.cardSurface }
                    ]}
                >
                    <View
                        style={[
                            styles.quickActionPill,
                            {
                                backgroundColor: lightningPalette.quickActionBg,
                                borderColor: lightningPalette.quickActionBorder
                            }
                        ]}
                    >
                        <Receive
                            fill={lightningPalette.quickActionIcon}
                            width={18}
                            height={18}
                        />
                        <Text
                            style={[
                                styles.quickActionLabel,
                                { color: lightningPalette.quickActionText }
                            ]}
                        >
                            {localeString('general.receive')}
                        </Text>
                    </View>
                    <View
                        style={[
                            styles.quickActionPill,
                            {
                                backgroundColor: lightningPalette.quickActionBg,
                                borderColor: lightningPalette.quickActionBorder
                            }
                        ]}
                    >
                        <Send
                            fill={lightningPalette.quickActionIcon}
                            width={18}
                            height={18}
                        />
                        <Text
                            style={[
                                styles.quickActionLabel,
                                { color: lightningPalette.quickActionText }
                            ]}
                        >
                            {localeString('general.send')}
                        </Text>
                    </View>
                </View>

                <View
                    style={[
                        styles.section,
                        {
                            backgroundColor: lightningPalette.sectionExpandedBg,
                            borderTopColor: lightningPalette.divider
                        }
                    ]}
                >
                    <View style={styles.sectionHeader}>
                        <View style={styles.sectionTitleRow}>
                            <Text
                                style={[
                                    styles.sectionTitle,
                                    {
                                        color: lightningPalette.sectionHeaderText
                                    }
                                ]}
                            >
                                {localeString('views.Wallet.Wallet.channels')}
                            </Text>
                            <Text
                                style={[
                                    styles.sectionMeta,
                                    { color: lightningPalette.sectionMetaText }
                                ]}
                            >
                                {' · 2'}
                            </Text>
                        </View>
                        <View style={styles.chevronUp}>
                            <CaretDown
                                fill={lightningPalette.sectionHeaderText}
                                width={11}
                                height={11}
                            />
                        </View>
                    </View>

                    {previewChannels.map((channel) => (
                        <View key={channel.name} style={styles.channelRow}>
                            <View style={styles.channelLeft}>
                                <View
                                    style={[
                                        styles.statusDot,
                                        {
                                            backgroundColor:
                                                lightningPalette.statusActive
                                        }
                                    ]}
                                />
                                <Text
                                    style={[
                                        styles.channelName,
                                        { color: lightningPalette.rowTitleText }
                                    ]}
                                >
                                    {channel.name}
                                </Text>
                            </View>
                            <SatAmount
                                sats={channel.sats}
                                color={lightningPalette.rowTitleText}
                                unitColor={lightningPalette.rowMetaText}
                                fontSize={13}
                            />
                        </View>
                    ))}
                </View>

                <View
                    style={[
                        styles.footerBar,
                        {
                            backgroundColor: lightningPalette.footerBg,
                            borderTopColor: lightningPalette.divider
                        }
                    ]}
                >
                    <Text
                        style={[
                            styles.footerText,
                            { color: lightningPalette.footerText }
                        ]}
                    >
                        {localeString('views.OpenChannel.openChannel')}
                    </Text>
                    <Add
                        fill={lightningPalette.footerText}
                        width={14}
                        height={14}
                    />
                </View>
            </View>

            {/* Collapsed On-chain card */}
            <View
                style={[
                    styles.card,
                    {
                        backgroundColor: onchainPalette.cardSurface,
                        borderColor: onchainPalette.cardBorder
                    }
                ]}
            >
                <LinearGradient
                    colors={onchainPalette.headerColors}
                    style={styles.cardHeader}
                >
                    <View style={styles.cardHeaderLeft}>
                        <OnChainSvg theme={theme} width={36} height={36} />
                        <Text
                            style={[
                                styles.cardTitle,
                                { color: onchainPalette.headerText }
                            ]}
                        >
                            {localeString('general.onchain')}
                        </Text>
                    </View>
                    <View style={styles.cardHeaderRight}>
                        <SatAmount
                            sats="404,790"
                            color={onchainPalette.headerText}
                            unitColor={onchainUnitColor}
                        />
                        <View style={styles.chevronDown}>
                            <CaretDown
                                fill={onchainPalette.headerText}
                                width={12}
                                height={12}
                            />
                        </View>
                    </View>
                </LinearGradient>
            </View>

            <View style={styles.activity}>
                <CaretUp fill={color('text')} />
                <Text style={[styles.activityText, { color: color('text') }]}>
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
        marginBottom: 34
    },
    card: {
        marginHorizontal: 16,
        marginBottom: 12,
        borderRadius: 16,
        borderWidth: 1,
        overflow: 'hidden'
    },
    cardHeader: {
        minHeight: 62,
        paddingHorizontal: 14,
        paddingVertical: 12,
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center'
    },
    cardHeaderLeft: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    cardHeaderRight: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    cardTitle: {
        marginLeft: 10,
        fontSize: 16,
        fontFamily: 'Roboto-Medium'
    },
    chevronDown: {
        marginLeft: 8,
        opacity: 0.8
    },
    chevronUp: {
        marginLeft: 8,
        opacity: 0.8,
        transform: [{ rotate: '180deg' }]
    },
    quickActionsRow: {
        flexDirection: 'row',
        paddingHorizontal: 12,
        paddingVertical: 10,
        gap: 8
    },
    quickActionPill: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingVertical: 8,
        borderRadius: 10,
        borderWidth: 1
    },
    quickActionLabel: {
        marginTop: 3,
        fontSize: 11,
        fontFamily: 'Roboto-Medium'
    },
    section: {
        borderTopWidth: StyleSheet.hairlineWidth,
        paddingHorizontal: 16,
        paddingTop: 10,
        paddingBottom: 10
    },
    sectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 6
    },
    sectionTitleRow: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    sectionTitle: {
        fontSize: 13,
        fontFamily: 'Roboto-Medium'
    },
    sectionMeta: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular'
    },
    channelRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingVertical: 5
    },
    channelLeft: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    statusDot: {
        width: 7,
        height: 7,
        borderRadius: 4,
        marginRight: 8
    },
    channelName: {
        fontSize: 13,
        fontFamily: 'Roboto-Medium'
    },
    footerBar: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 11,
        borderTopWidth: StyleSheet.hairlineWidth
    },
    footerText: {
        fontSize: 12,
        fontFamily: 'Roboto-Medium'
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
