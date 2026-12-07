import * as React from 'react';
import { FlatList, TouchableOpacity, View } from 'react-native';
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

import { getActivityItemKey } from '../../utils/ActivityUtils';
import { localeString } from '../../utils/LocaleUtils';
import BackendUtils from '../../utils/BackendUtils';
import { OnActivityExportLimitReached } from '../../utils/ActivityPagingUtils';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';
import { SATS_PER_BTC } from '../../utils/BitcoinConstants';
import { numberWithCommas, numberWithDecimals } from '../../utils/UnitsUtils';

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
}

const MarkPaymentButton = ({ onPress }: { onPress: () => void }) => (
    <Icon
        name="payments"
        onPress={onPress}
        color={themeColor('highlight')}
        underlayColor="transparent"
    />
);

const FilterButton = ({
    filtersAreDefault,
    onPress
}: {
    filtersAreDefault: boolean;
    onPress: () => void;
}) => (
    <TouchableOpacity
        onPress={onPress}
        accessibilityLabel={localeString('views.ActivityFilter.title')}
    >
        <Filter
            fill={
                filtersAreDefault ? themeColor('text') : themeColor('highlight')
            }
            size={35}
        />
    </TouchableOpacity>
);

const DownloadButton = ({ onPress }: { onPress: () => void }) => (
    <View style={{ marginRight: 15 }}>
        <TouchableOpacity
            onPress={onPress}
            accessibilityLabel={localeString('views.ActivityToCsv.title')}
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

    state = {
        loading: false,
        selectedPaymentForOrder: null,
        isCsvModalVisible: false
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
            if (!this.props.ActivityStore.hasLoadedForFilters?.(refilters)) {
                this.setState({ loading: true });
                try {
                    await getActivityAndFilter(
                        SettingsStore.settings.locale,
                        refilters
                    );
                } finally {
                    this.setState({ loading: false });
                }
            } else {
                await this.props.ActivityStore.refreshActivityHead?.(
                    SettingsStore.settings.locale
                );
            }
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

    handleMarkPayment = () => {
        const { navigation, FiatStore, PosStore, SettingsStore, route } =
            this.props;
        const { selectedPaymentForOrder } = this.state;
        const order = route.params?.order;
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
        const fiatAmount = new BigNumber(orderItem.total_money.amount).div(100);

        const rate = fiatAmount
            .div(orderTotal)
            .multipliedBy(SATS_PER_BTC)
            .toFixed(3);

        const { fiatRates } = FiatStore;
        const { fiat } = SettingsStore.settings;

        const fiatEntry =
            fiatRates &&
            fiatRates.filter((entry: any) => entry.code === fiat)[0];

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
            ? `${formattedRate}${space ? ' ' : ''}${symbol} BTC/${fiat}`
            : `${symbol}${space ? ' ' : ''}${formattedRate} BTC/${fiat}`;

        PosStore.recordPayment({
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
    };

    handleOpenFilter = () => {
        this.props.navigation.navigate('ActivityFilter', {
            animation: 'slide_from_right'
        });
    };

    handleOpenCsvModal = () => {
        this.setState({ isCsvModalVisible: true });
    };

    handleCloseCsvModal = () => {
        this.setState({ isCsvModalVisible: false });
    };

    handleRefresh = () => {
        this.props.ActivityStore.getActivityAndFilter(
            this.props.SettingsStore.settings.locale
        );
    };

    handleLoadMore = () => {
        this.props.ActivityStore.loadMoreActivity?.(
            this.props.SettingsStore.settings.locale
        );
    };

    handleFetchActivityForExport = (
        onLimitReached?: OnActivityExportLimitReached
    ) =>
        this.props.ActivityStore.fetchAllFilteredActivityForExport(undefined, {
            onLimitReached
        });

    renderActivityItem = ({ item }: { item: any }) => (
        <ActivityListItem
            item={item}
            selectedPaymentForOrder={this.state.selectedPaymentForOrder}
            onItemPress={this.handleItemPress}
            order={this.props.route.params?.order}
            swapStore={this.props.SwapStore}
            spliceStore={this.props.SpliceStore}
        />
    );

    render() {
        const { navigation, ActivityStore, route } = this.props;
        const { loading, selectedPaymentForOrder, isCsvModalVisible } =
            this.state;

        const {
            filteredActivity,
            displayedActivity,
            loadingMore,
            hasMore,
            loadMoreError
        } = ActivityStore;

        const order = route.params?.order;

        // Read here, not inside FilterButton: render() is what the observer
        // tracks, so a change to the filters re-renders the icon
        const filtersAreDefault = isEqual(
            ActivityStore.getEffectiveFilters(),
            DEFAULT_FILTERS
        );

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
                                {filteredActivity?.length > 0 && (
                                    <DownloadButton
                                        onPress={this.handleOpenCsvModal}
                                    />
                                )}
                                {order ? (
                                    selectedPaymentForOrder ? (
                                        <MarkPaymentButton
                                            onPress={this.handleMarkPayment}
                                        />
                                    ) : undefined
                                ) : (
                                    <FilterButton
                                        filtersAreDefault={filtersAreDefault}
                                        onPress={this.handleOpenFilter}
                                    />
                                )}
                            </Row>
                        ) : undefined
                    }
                    navigation={navigation}
                />

                <ActivityToCsv
                    filteredActivity={filteredActivity}
                    fetchActivityForExport={this.handleFetchActivityForExport}
                    closeModal={this.handleCloseCsvModal}
                    isVisible={isCsvModalVisible}
                />

                {loading ? (
                    <View style={{ padding: 50 }}>
                        <LoadingIndicator />
                    </View>
                ) : displayedActivity?.length > 0 ? (
                    <FlatList
                        data={displayedActivity}
                        extraData={selectedPaymentForOrder}
                        renderItem={this.renderActivityItem}
                        keyExtractor={getActivityItemKey}
                        ItemSeparatorComponent={this.renderSeparator}
                        onEndReached={this.handleLoadMore}
                        onEndReachedThreshold={0.5}
                        ListFooterComponent={
                            loadingMore ? (
                                <View style={{ paddingVertical: 16 }}>
                                    <LoadingIndicator />
                                </View>
                            ) : hasMore ? (
                                <View style={{ paddingVertical: 12 }}>
                                    <Button
                                        title={
                                            loadMoreError
                                                ? localeString('general.retry')
                                                : localeString(
                                                      'views.Activity.loadMore'
                                                  )
                                        }
                                        onPress={this.handleLoadMore}
                                        buttonStyle={{
                                            backgroundColor: 'transparent',
                                            borderRadius: 30
                                        }}
                                        titleStyle={{
                                            color: themeColor('highlight'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    />
                                </View>
                            ) : null
                        }
                        refreshing={loading}
                        onRefresh={this.handleRefresh}
                        initialNumToRender={10}
                        maxToRenderPerBatch={5}
                        windowSize={10}
                    />
                ) : hasMore ? (
                    loadingMore ? (
                        <View style={{ padding: 50 }}>
                            <LoadingIndicator />
                        </View>
                    ) : (
                        <Button
                            title={
                                loadMoreError
                                    ? localeString('general.retry')
                                    : localeString('views.Activity.loadMore')
                            }
                            icon={{
                                name: 'refresh',
                                size: 25,
                                color: themeColor('text')
                            }}
                            onPress={this.handleLoadMore}
                            buttonStyle={{
                                backgroundColor: 'transparent',
                                borderRadius: 30
                            }}
                            titleStyle={{
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }}
                        />
                    )
                ) : (
                    <Button
                        title={localeString('views.Activity.noActivity')}
                        icon={{
                            name: 'error-outline',
                            size: 25,
                            color: themeColor('text')
                        }}
                        onPress={this.handleRefresh}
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
