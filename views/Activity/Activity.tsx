import * as React from 'react';
import { FlatList, Text, TouchableOpacity, View } from 'react-native';
import { Button, Icon } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import BigNumber from 'bignumber.js';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import isEqual from 'lodash/isEqual';

import Header from '../../components/Header';
import LoadingIndicator from '../../components/LoadingIndicator';
import Screen from '../../components/Screen';
import { Row } from '../../components/layout/Row';
import ActivityListItem from './ActivityListItem';
import ActivityToCsv from './ActivityToCsv';
import ActivitySummaryListItem from './ActivitySummaryListItem';
import ActivitySummaryModal, {
    ActivitySummaryGenerationResult
} from './ActivitySummaryModal';

import { localeString } from '../../utils/LocaleUtils';
import BackendUtils from '../../utils/BackendUtils';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';
import { SATS_PER_BTC } from '../../utils/BitcoinConstants';
import { numberWithCommas, numberWithDecimals } from '../../utils/UnitsUtils';
import {
    ActivityListRow,
    ActivitySummaryConfig,
    ActivitySummaryIncompleteReason,
    isActivitySummaryItem,
    mergeSummariesWithActivity
} from '../../utils/ActivitySummaryUtils';

import ActivityStore, { DEFAULT_FILTERS } from '../../stores/ActivityStore';
import ChannelsStore from '../../stores/ChannelsStore';
import FiatStore from '../../stores/FiatStore';
import PosStore from '../../stores/PosStore';
import SettingsStore from '../../stores/SettingsStore';
import NodeInfoStore from '../../stores/NodeInfoStore';
import SpliceStore from '../../stores/SpliceStore';
import SwapStore from '../../stores/SwapStore';

import Filter from '../../assets/images/SVG/Filter On.svg';

import { LSPOrderState } from '../../models/LSP';
import Splice from '../../models/Splice';

interface ActivityProps {
    navigation: NativeStackNavigationProp<any, any>;
    ActivityStore: ActivityStore;
    ChannelsStore: ChannelsStore;
    FiatStore: FiatStore;
    NodeInfoStore: NodeInfoStore;
    PosStore: PosStore;
    SettingsStore: SettingsStore;
    SwapStore: SwapStore;
    SpliceStore: SpliceStore;
    route: Route<'Activity', { order: any }>;
}

interface ActivityState {
    loading: boolean;
    selectedPaymentForOrder: any;
    isCsvModalVisible: boolean;
    isSummaryModalVisible: boolean;
    summaryReport: ActivitySummaryGenerationResult | null;
    expandedSummaryIds: Record<string, boolean>;
}

@inject(
    'ActivityStore',
    'ChannelsStore',
    'FiatStore',
    'NodeInfoStore',
    'PosStore',
    'SettingsStore',
    'InvoicesStore',
    'SwapStore',
    'SpliceStore'
)
@observer
export default class Activity extends React.PureComponent<
    ActivityProps,
    ActivityState
> {
    private unsubscribeActivityUpdates?: () => void;
    private focusListener?: () => void;

    state: ActivityState = {
        loading: false,
        selectedPaymentForOrder: null,
        isCsvModalVisible: false,
        isSummaryModalVisible: false,
        summaryReport: null,
        expandedSummaryIds: {}
    };

    async componentDidMount() {
        const {
            ActivityStore: { getActivityAndFilter, getFilters },
            SettingsStore,
            navigation
        } = this.props;
        this.setState({ loading: true });

        const filters = await getFilters();
        await getActivityAndFilter(SettingsStore.settings.locale, filters);

        if (SettingsStore.implementation === 'lightning-node-connect') {
            this.subscribeEvents();
        }

        this.focusListener = navigation.addListener('focus', async () => {
            const refilters = await getFilters();
            await getActivityAndFilter(
                SettingsStore.settings.locale,
                refilters
            );
        });

        this.setState({ loading: false });
    }

    async componentDidUpdate(prevProps: any) {
        const { ActivityStore, SettingsStore } = this.props;
        const { getActivityAndFilter } = ActivityStore;

        if (
            SettingsStore.settings.locale !==
            prevProps.SettingsStore.settings.locale
        ) {
            const filters = await ActivityStore.getFilters();
            await getActivityAndFilter(SettingsStore.settings.locale, filters);
        }
    }

    componentWillUnmount() {
        if (this.unsubscribeActivityUpdates) this.unsubscribeActivityUpdates();
        if (this.focusListener) this.focusListener();
    }

    subscribeEvents = () => {
        const { ActivityStore, SettingsStore } = this.props;
        const locale = SettingsStore.settings.locale;
        this.unsubscribeActivityUpdates = BackendUtils.watchActivityUpdates(
            () => ActivityStore.updateTransactions(locale),
            () => ActivityStore.updateInvoices(locale)
        );
    };

    renderSeparator = () => (
        <View
            style={{
                height: 0.4,
                backgroundColor: themeColor('separator')
            }}
        />
    );

    handleItemPress = (item: any) => {
        const { navigation, route } = this.props;
        const order = route.params?.order;

        if (order) {
            if (this.state.selectedPaymentForOrder === item) {
                this.setState({ selectedPaymentForOrder: null });
            } else {
                this.setState({ selectedPaymentForOrder: item });
            }
            return;
        }
        if (item.model === localeString('views.Swaps.title')) {
            navigation.navigate('SwapDetails', {
                swapData: item,
                keys: item.keys,
                endpoint: item.endpoint,
                invoice: item.invoice
            });
        }

        if (item instanceof Splice) {
            // LDK names the channel by user_channel_id, Core Lightning by
            // its channel id
            const channel = this.props.ChannelsStore.enrichedChannels.find(
                (c) =>
                    item.userChannelId
                        ? c.user_channel_id === item.userChannelId
                        : c.chan_id === item.channelId
            );
            if (channel) {
                navigation.navigate('Channel', { channel });
            } else {
                UrlUtils.goToBlockExplorerTXID(
                    item.txid,
                    this.props.NodeInfoStore.testnet
                );
            }
            return;
        }

        if (item.model === 'LSPS1Order') {
            const orderShouldUpdate =
                item.state === LSPOrderState.FAILED ||
                item.state === LSPOrderState.COMPLETED;
            navigation.navigate('LSPS1Order', {
                orderId: item.id,
                orderShouldUpdate
            });
            return;
        }

        if (item.model === 'LSPS7Order') {
            const orderShouldUpdate =
                item.state === LSPOrderState.FAILED ||
                item.state === LSPOrderState.COMPLETED;
            navigation.navigate('LSPS7Order', {
                orderId: item.id,
                orderShouldUpdate
            });
            return;
        }

        if (item.model === localeString('views.Invoice.title')) {
            navigation.navigate('Invoice', { invoice: item });
        }
        if (item.model === localeString('views.Cashu.CashuInvoice.title')) {
            navigation.navigate('CashuInvoice', { invoice: item });
        }
        if (item.model === localeString('views.Cashu.CashuPayment.title')) {
            navigation.navigate('CashuPayment', { payment: item });
        }
        if (item.model === localeString('cashu.token')) {
            navigation.navigate('CashuToken', { decoded: item });
        }
        if (item.model === localeString('general.transaction')) {
            navigation.navigate('Transaction', { transaction: item });
        }
        if (item.model === localeString('views.Payment.title')) {
            navigation.navigate('Payment', { payment: item });
        }
    };

    handleApplySummary = (report: ActivitySummaryGenerationResult) => {
        this.setState({
            summaryReport: report,
            expandedSummaryIds: {}
        });
    };

    handleClearSummary = () => {
        this.setState({
            summaryReport: null,
            expandedSummaryIds: {}
        });
    };

    handleToggleSummaryExpand = (id: string) => {
        this.setState((prev) => ({
            expandedSummaryIds: {
                ...prev.expandedSummaryIds,
                [id]: !prev.expandedSummaryIds[id]
            }
        }));
    };

    getIncompleteReasonLabel = (
        reason?: ActivitySummaryIncompleteReason
    ): string | null => {
        if (reason === 'cancelled') {
            return localeString('views.ActivitySummary.incompleteCancelled');
        }
        if (reason === 'page_limit') {
            return localeString('views.ActivitySummary.incompletePageLimit');
        }
        if (reason === 'partial_backend') {
            return localeString(
                'views.ActivitySummary.incompletePartialBackend'
            );
        }
        if (reason === 'error') {
            return localeString('views.ActivitySummary.incompleteError');
        }
        return null;
    };

    render() {
        const {
            navigation,
            ActivityStore,
            ChannelsStore,
            FiatStore,
            PosStore,
            SettingsStore,
            SwapStore,
            SpliceStore,
            route
        } = this.props;
        const {
            loading,
            selectedPaymentForOrder,
            isCsvModalVisible,
            isSummaryModalVisible,
            summaryReport,
            expandedSummaryIds
        } = this.state;

        const { filteredActivity, displayedActivity, getActivityAndFilter } =
            ActivityStore;
        const { recordPayment } = PosStore;
        const { settings } = SettingsStore;
        const { fiat } = settings;

        const order = route.params?.order;

        const MarkPaymentButton = () => (
            <Icon
                name="payments"
                onPress={() => {
                    if (!order || !selectedPaymentForOrder) return;
                    const payment: any = selectedPaymentForOrder;
                    /*
                    missing fields for recovered payment
                        orderTip,
                    */

                    const orderTotal = payment.payment_request
                        ? payment.amt_paid_sat.toString()
                        : payment.amount;

                    const orderItem = order.item;
                    const fiatAmount = new BigNumber(
                        orderItem.total_money.amount
                    ).div(100);

                    const rate = fiatAmount
                        .div(orderTotal)
                        .multipliedBy(SATS_PER_BTC)
                        .toFixed(3);

                    const { fiatRates } = FiatStore;

                    const fiatEntry =
                        fiatRates &&
                        fiatRates.filter(
                            (entry: any) => entry.code === fiat
                        )[0];

                    const { symbol, space, rtl, separatorSwap } = fiatEntry
                        ? FiatStore.symbolLookup(fiatEntry.code)
                        : {
                              symbol: 'N/A',
                              space: true,
                              rtl: false,
                              separatorSwap: false
                          };

                    const formattedRate = separatorSwap
                        ? numberWithDecimals(rate)
                        : numberWithCommas(rate);

                    const exchangeRate = rtl
                        ? `${formattedRate}${
                              space ? ' ' : ''
                          }${symbol} BTC/${fiat}`
                        : `${symbol}${
                              space ? ' ' : ''
                          }${formattedRate} BTC/${fiat}`;

                    recordPayment({
                        orderId: order.item.id,
                        type: payment.payment_request ? 'ln' : 'onchain',
                        tx: payment.tx_hash || payment.payment_request,
                        orderTotal,
                        orderTip: '0',
                        exchangeRate,
                        rate: Number(rate)
                    }).then(() => {
                        navigation.goBack();
                    });
                }}
                color={themeColor('highlight')}
                underlayColor="transparent"
            />
        );

        // Read here, not inside FilterButton: render() is what the observer
        // tracks, so a change to the filters re-renders the icon
        const filtersAreDefault = isEqual(
            ActivityStore.getEffectiveFilters(),
            DEFAULT_FILTERS
        );

        const FilterButton = () => (
            <TouchableOpacity
                onPress={() =>
                    navigation.navigate('ActivityFilter', {
                        animation: 'slide_from_right'
                    })
                }
                accessibilityLabel={localeString('views.ActivityFilter.title')}
            >
                <Filter
                    fill={
                        filtersAreDefault
                            ? themeColor('text')
                            : themeColor('highlight')
                    }
                    size={35}
                />
            </TouchableOpacity>
        );

        const DownloadButton = () => (
            <View style={{ marginRight: 15 }}>
                <TouchableOpacity
                    onPress={() =>
                        this.setState({
                            isCsvModalVisible: true
                        })
                    }
                    accessibilityLabel={localeString(
                        'views.ActivityToCsv.title'
                    )}
                >
                    <Icon
                        name="upload"
                        type="feather"
                        color={themeColor('text')}
                        underlayColor="transparent"
                        size={35}
                    />
                </TouchableOpacity>
            </View>
        );

        const SummaryButton = () => (
            <View style={{ marginRight: 15 }}>
                <TouchableOpacity
                    onPress={() =>
                        this.setState({
                            isSummaryModalVisible: true
                        })
                    }
                    accessibilityLabel={localeString(
                        'views.ActivitySummary.title'
                    )}
                >
                    <Icon
                        name="layers"
                        type="feather"
                        color={
                            summaryReport
                                ? themeColor('highlight')
                                : themeColor('text')
                        }
                        underlayColor="transparent"
                        size={30}
                    />
                </TouchableOpacity>
            </View>
        );

        const activeFilters = ActivityStore.getEffectiveFilters();
        const initialSummaryConfig: ActivitySummaryConfig =
            summaryReport?.config ?? {
                interval: 'day',
                groupBy: 'memo',
                minimumAmount:
                    activeFilters.minimumAmount > 0
                        ? activeFilters.minimumAmount
                        : undefined,
                maximumAmount: activeFilters.maximumAmount,
                showAlongsideNormal: true
            };

        const mergedSummary = summaryReport
            ? mergeSummariesWithActivity(
                  summaryReport.items,
                  summaryReport.config
              )
            : null;
        const listData: ActivityListRow[] = mergedSummary
            ? mergedSummary.rows
            : displayedActivity;
        const incompleteBannerText = summaryReport?.isIncomplete
            ? this.getIncompleteReasonLabel(summaryReport.incompleteReason)
            : null;

        return (
            <Screen>
                <Header
                    leftComponent="Close"
                    centerComponent={{
                        text: localeString('general.activity'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        !loading ? (
                            <Row>
                                {!order && <SummaryButton />}
                                {filteredActivity?.length > 0 && (
                                    <DownloadButton />
                                )}
                                {order ? (
                                    selectedPaymentForOrder ? (
                                        <MarkPaymentButton />
                                    ) : undefined
                                ) : (
                                    <FilterButton />
                                )}
                            </Row>
                        ) : undefined
                    }
                    navigation={navigation}
                />

                <ActivityToCsv
                    filteredActivity={filteredActivity}
                    closeModal={() =>
                        this.setState({ isCsvModalVisible: false })
                    }
                    isVisible={isCsvModalVisible}
                />

                <ActivitySummaryModal
                    isVisible={isSummaryModalVisible}
                    closeModal={() =>
                        this.setState({ isSummaryModalVisible: false })
                    }
                    activityStore={ActivityStore}
                    channelsStore={ChannelsStore}
                    initialConfig={initialSummaryConfig}
                    hasActiveSummary={!!summaryReport}
                    onApplySummary={this.handleApplySummary}
                    onClearSummary={this.handleClearSummary}
                />

                {mergedSummary && !loading && (
                    <View
                        style={{
                            paddingHorizontal: 16,
                            paddingVertical: 10,
                            borderBottomWidth: 0.4,
                            borderBottomColor: themeColor('separator'),
                            backgroundColor: themeColor('modalBackground')
                        }}
                    >
                        <View
                            style={{
                                flexDirection: 'row',
                                alignItems: 'center',
                                justifyContent: 'space-between'
                            }}
                        >
                            <Text
                                style={{
                                    color: themeColor('text'),
                                    fontFamily: 'Roboto-Regular',
                                    fontSize: 13,
                                    flex: 1
                                }}
                            >
                                {localeString('views.ActivitySummary.banner', {
                                    summaries: mergedSummary.summaries.length,
                                    payments: mergedSummary.summarizedCount
                                })}
                            </Text>
                            <View style={{ flexDirection: 'row', gap: 12 }}>
                                <TouchableOpacity
                                    onPress={() =>
                                        this.setState({
                                            isSummaryModalVisible: true
                                        })
                                    }
                                >
                                    <Text
                                        style={{
                                            color: themeColor('highlight'),
                                            fontFamily: 'Roboto-Regular',
                                            fontSize: 13
                                        }}
                                    >
                                        {localeString(
                                            'views.ActivitySummary.edit'
                                        )}
                                    </Text>
                                </TouchableOpacity>
                                <TouchableOpacity
                                    onPress={this.handleClearSummary}
                                >
                                    <Text
                                        style={{
                                            color: themeColor('warning'),
                                            fontFamily: 'Roboto-Regular',
                                            fontSize: 13
                                        }}
                                    >
                                        {localeString(
                                            'views.ActivitySummary.clear'
                                        )}
                                    </Text>
                                </TouchableOpacity>
                            </View>
                        </View>
                        {incompleteBannerText && (
                            <Text
                                style={{
                                    color: themeColor('warning'),
                                    fontFamily: 'Roboto-Regular',
                                    fontSize: 12,
                                    marginTop: 4
                                }}
                            >
                                {incompleteBannerText}
                            </Text>
                        )}
                    </View>
                )}

                {loading ? (
                    <View style={{ padding: 50 }}>
                        <LoadingIndicator />
                    </View>
                ) : listData?.length > 0 ? (
                    <FlatList
                        data={listData}
                        renderItem={({ item }: { item: ActivityListRow }) =>
                            isActivitySummaryItem(item) ? (
                                <ActivitySummaryListItem
                                    item={item}
                                    expanded={!!expandedSummaryIds[item.id]}
                                    onToggleExpand={
                                        this.handleToggleSummaryExpand
                                    }
                                    onItemPress={this.handleItemPress}
                                    selectedPaymentForOrder={
                                        selectedPaymentForOrder
                                    }
                                    order={route.params?.order}
                                    swapStore={SwapStore}
                                    spliceStore={SpliceStore}
                                />
                            ) : (
                                <ActivityListItem
                                    item={item}
                                    selectedPaymentForOrder={
                                        selectedPaymentForOrder
                                    }
                                    onItemPress={this.handleItemPress}
                                    order={route.params?.order}
                                    swapStore={SwapStore}
                                    spliceStore={SpliceStore}
                                />
                            )
                        }
                        keyExtractor={(item, index) =>
                            isActivitySummaryItem(item)
                                ? item.id
                                : `${item.model}-${index}`
                        }
                        ItemSeparatorComponent={this.renderSeparator}
                        onEndReachedThreshold={50}
                        refreshing={loading}
                        onRefresh={() =>
                            getActivityAndFilter(SettingsStore.settings.locale)
                        }
                        initialNumToRender={10}
                        maxToRenderPerBatch={5}
                        windowSize={10}
                    />
                ) : (
                    <Button
                        title={localeString('views.Activity.noActivity')}
                        icon={{
                            name: 'error-outline',
                            size: 25,
                            color: themeColor('text')
                        }}
                        onPress={() =>
                            getActivityAndFilter(SettingsStore.settings.locale)
                        }
                        buttonStyle={{
                            backgroundColor: 'transparent',
                            borderRadius: 30
                        }}
                        titleStyle={{
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }}
                    />
                )}
            </Screen>
        );
    }
}
