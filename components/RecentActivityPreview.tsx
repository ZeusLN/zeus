import React from 'react';
import {
    RefreshControl,
    ScrollView,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { inject, observer } from 'mobx-react';

import ActivityListItem from '../views/Activity/ActivityListItem';
import Button from './Button';
import LoadingIndicator from './LoadingIndicator';

import ActivityStore from '../stores/ActivityStore';
import BalanceStore from '../stores/BalanceStore';
import ChannelsStore from '../stores/ChannelsStore';
import NodeInfoStore from '../stores/NodeInfoStore';
import SettingsStore from '../stores/SettingsStore';
import SpliceStore from '../stores/SpliceStore';
import SwapStore from '../stores/SwapStore';

import { navigateToActivityItem } from '../utils/ActivityNavigationUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

import CaretRight from '../assets/images/SVG/Caret Right.svg';

interface RecentActivityPreviewProps {
    navigation: NativeStackNavigationProp<any, any>;
    onRefresh?: () => void;
    ActivityStore?: ActivityStore;
    BalanceStore?: BalanceStore;
    ChannelsStore?: ChannelsStore;
    NodeInfoStore?: NodeInfoStore;
    SettingsStore?: SettingsStore;
    SpliceStore?: SpliceStore;
    SwapStore?: SwapStore;
}

const RecentActivityPreview = inject(
    'ActivityStore',
    'BalanceStore',
    'ChannelsStore',
    'NodeInfoStore',
    'SettingsStore',
    'SpliceStore',
    'SwapStore'
)(
    observer(
        ({
            navigation,
            onRefresh,
            ActivityStore,
            BalanceStore,
            ChannelsStore,
            NodeInfoStore,
            SettingsStore,
            SpliceStore,
            SwapStore
        }: RecentActivityPreviewProps) => {
            const recentActivity = ActivityStore?.recentActivity || [];
            const loading = Boolean(ActivityStore?.recentActivityLoading);
            const error = Boolean(ActivityStore?.recentActivityError);
            const lightningBalance = BalanceStore?.lightningBalance ?? 0;
            const totalBlockchainBalance =
                BalanceStore?.totalBlockchainBalance ?? 0;
            const locale = SettingsStore?.settings?.locale;

            const light = themeColor('generalStyle') === 'light';
            const cardBg = light
                ? '#FFFFFF'
                : themeColor('modalBackground') || themeColor('secondary');
            const cardBorder = light
                ? 'rgba(17, 24, 39, 0.10)'
                : 'rgba(255, 255, 255, 0.10)';
            const dividerColor = light
                ? 'rgba(17, 24, 39, 0.08)'
                : 'rgba(255, 255, 255, 0.08)';
            const textColor = themeColor('text');
            const secondaryTextColor = themeColor('secondaryText');
            const accentColor = themeColor('highlight') || textColor;

            const openActivity = () =>
                navigation.navigate('Activity', {
                    animation: 'slide_from_bottom'
                });

            const handleItemPress = (item: any) => {
                navigateToActivityItem(item, {
                    navigation,
                    channels: ChannelsStore?.enrichedChannels || [],
                    testnet: Boolean(NodeInfoStore?.testnet)
                });
            };

            const handleRefresh = () => {
                if (onRefresh) {
                    onRefresh();
                } else {
                    ActivityStore?.getRecentActivity(locale).catch(() => {});
                }
            };

            return (
                <ScrollView
                    style={styles.scroll}
                    contentContainerStyle={styles.scrollContent}
                    showsVerticalScrollIndicator={false}
                    refreshControl={
                        <RefreshControl
                            refreshing={false}
                            onRefresh={handleRefresh}
                        />
                    }
                >
                    {Number(lightningBalance) === 0 &&
                        Number(totalBlockchainBalance) !== 0 && (
                            <View style={styles.moveFundsWrap}>
                                <Button
                                    title={localeString(
                                        'components.LayerBalances.moveFundsToLn'
                                    )}
                                    onPress={() =>
                                        navigation.navigate('OpenChannel')
                                    }
                                    secondary
                                />
                            </View>
                        )}

                    <View
                        style={[
                            styles.card,
                            {
                                backgroundColor: cardBg,
                                borderColor: cardBorder
                            }
                        ]}
                    >
                        <View
                            style={[
                                styles.header,
                                { borderBottomColor: dividerColor }
                            ]}
                        >
                            <Text style={[styles.title, { color: textColor }]}>
                                {localeString(
                                    'components.RecentActivityPreview.title'
                                )}
                            </Text>
                            <TouchableOpacity
                                style={styles.viewAllButton}
                                onPress={openActivity}
                                activeOpacity={0.7}
                                accessibilityRole="button"
                                accessibilityLabel={localeString(
                                    'components.RecentActivityPreview.viewAll'
                                )}
                            >
                                <Text
                                    style={[
                                        styles.viewAllText,
                                        { color: secondaryTextColor }
                                    ]}
                                >
                                    {localeString(
                                        'components.RecentActivityPreview.viewAll'
                                    )}
                                </Text>
                                <CaretRight
                                    fill={secondaryTextColor}
                                    width={10}
                                    height={10}
                                />
                            </TouchableOpacity>
                        </View>

                        {loading && recentActivity.length === 0 ? (
                            <View style={styles.stateContainer}>
                                <LoadingIndicator size={24} />
                            </View>
                        ) : recentActivity.length > 0 ? (
                            <View>
                                {recentActivity.map((item, index) => (
                                    <View
                                        key={`recent-${index}`}
                                        style={
                                            index > 0
                                                ? {
                                                      borderTopWidth:
                                                          StyleSheet.hairlineWidth,
                                                      borderTopColor:
                                                          dividerColor
                                                  }
                                                : undefined
                                        }
                                    >
                                        <ActivityListItem
                                            item={item}
                                            onItemPress={handleItemPress}
                                            swapStore={SwapStore!}
                                            spliceStore={SpliceStore}
                                        />
                                    </View>
                                ))}
                            </View>
                        ) : error ? (
                            <View style={styles.stateContainer}>
                                <Text
                                    style={[
                                        styles.stateText,
                                        { color: secondaryTextColor }
                                    ]}
                                >
                                    {localeString(
                                        'components.RecentActivityPreview.error'
                                    )}
                                </Text>
                                <TouchableOpacity
                                    style={styles.retryButton}
                                    onPress={() =>
                                        ActivityStore?.getRecentActivity(
                                            locale
                                        ).catch(() => {})
                                    }
                                    accessibilityRole="button"
                                >
                                    <Text
                                        style={[
                                            styles.retryText,
                                            { color: accentColor }
                                        ]}
                                    >
                                        {localeString('general.retry')}
                                    </Text>
                                </TouchableOpacity>
                            </View>
                        ) : (
                            <View style={styles.stateContainer}>
                                <Text
                                    style={[
                                        styles.stateText,
                                        { color: secondaryTextColor }
                                    ]}
                                >
                                    {localeString('views.Activity.noActivity')}
                                </Text>
                            </View>
                        )}
                    </View>
                </ScrollView>
            );
        }
    )
);

export default RecentActivityPreview;

const styles = StyleSheet.create({
    scroll: {
        flex: 1,
        marginBottom: 85
    },
    scrollContent: {
        paddingTop: 8,
        paddingBottom: 16
    },
    moveFundsWrap: {
        marginBottom: 12
    },
    card: {
        marginHorizontal: 16,
        borderRadius: 16,
        borderWidth: 1,
        overflow: 'hidden'
    },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 16,
        paddingVertical: 13,
        borderBottomWidth: StyleSheet.hairlineWidth
    },
    title: {
        fontSize: 14,
        fontFamily: 'Roboto-Medium'
    },
    viewAllButton: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingVertical: 2
    },
    viewAllText: {
        fontSize: 13,
        fontFamily: 'Roboto-Medium',
        marginRight: 5
    },
    stateContainer: {
        paddingVertical: 28,
        paddingHorizontal: 16,
        alignItems: 'center',
        justifyContent: 'center'
    },
    stateText: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular',
        textAlign: 'center'
    },
    retryButton: {
        marginTop: 10,
        paddingVertical: 6,
        paddingHorizontal: 12
    },
    retryText: {
        fontSize: 14,
        fontFamily: 'Roboto-Medium'
    }
});
