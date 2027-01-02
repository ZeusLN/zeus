import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { inject, observer } from 'mobx-react';
import React from 'react';
import {
    FlatList,
    View,
    StyleSheet,
    TouchableOpacity,
    Text
} from 'react-native';
import { Button, ListItem } from '@rneui/themed';
import NostrWalletConnectStore from '../../../stores/NostrWalletConnectStore';
import SettingsStore from '../../../stores/SettingsStore';
import ModalStore from '../../../stores/ModalStore';

import type { ConnectionActivity } from '../../../models/NWCConnection';
import { ConnectionActivityStatus } from '../../../models/ConnectionActivityStatus';
import Invoice from '../../../models/Invoice';
import CashuInvoice from '../../../models/CashuInvoice';

import Screen from '../../../components/Screen';
import Header from '../../../components/Header';
import Amount from '../../../components/Amount';
import LoadingIndicator from '../../../components/LoadingIndicator';
import ZapIcon from '../../../components/ZapIcon';

import { localeString } from '../../../utils/LocaleUtils';
import { themeColor } from '../../../utils/ThemeUtils';
import PrivacyUtils from '../../../utils/PrivacyUtils';
import dateTimeUtils from '../../../utils/DateTimeUtils';
import NostrConnectUtils from '../../../utils/NostrConnectUtils';

import Filter from '../../../assets/images/SVG/Filter On.svg';

export interface NWCFilterState {
    sent: boolean;
    received: boolean;
    failed: boolean;
    pending: boolean;
    expired: boolean;
}

export const NWC_DEFAULT_FILTERS: NWCFilterState = {
    sent: true,
    received: true,
    failed: true,
    pending: true,
    expired: true
};

interface ConnectionActivityProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<
        'NWCConnectionActivity',
        { connectionId: string; failedActivityId?: string }
    >;
    NostrWalletConnectStore: NostrWalletConnectStore;
    SettingsStore: SettingsStore;
    ModalStore: ModalStore;
}

interface ConnectionActivityState {
    activity: ConnectionActivity[];
    filteredActivity: ConnectionActivity[];
    connectionName: string | null;
    loading: boolean;
    error: string | null;
    activeFilters: NWCFilterState;
}

@inject('NostrWalletConnectStore', 'SettingsStore', 'ModalStore')
@observer
export default class NWCConnectionActivity extends React.Component<
    ConnectionActivityProps,
    ConnectionActivityState
> {
    private unsubscribeFocus?: () => void;

    constructor(props: ConnectionActivityProps) {
        super(props);
        this.state = {
            activity: [],
            filteredActivity: [],
            connectionName: null,
            loading: false,
            error: null,
            activeFilters: { ...NWC_DEFAULT_FILTERS }
        };
    }

    private activityLoadId = 0;

    componentDidMount() {
        const { navigation, route } = this.props;
        const { connectionId } = route.params;
        this.unsubscribeFocus = navigation.addListener('focus', () => {
            this.loadActivities(connectionId);
        });
    }

    componentWillUnmount() {
        this.activityLoadId++;
        if (this.unsubscribeFocus) {
            this.unsubscribeFocus();
        }
    }

    loadActivities = async (connectionId: string) => {
        // Focus and pull-to-refresh may finish out of order.
        const loadId = ++this.activityLoadId;
        const { NostrWalletConnectStore } = this.props;

        try {
            this.setState({ loading: true, error: null });

            const { name, activity } =
                await NostrWalletConnectStore.getActivities(connectionId);
            if (loadId !== this.activityLoadId) return;
            const filteredActivity = this.applyFilters(
                activity,
                this.state.activeFilters
            );

            this.setState(
                {
                    activity,
                    filteredActivity,
                    connectionName: name,
                    loading: false
                },
                () => this.tryOpenFailedPaymentModalFromRoute()
            );
        } catch (e: any) {
            if (loadId !== this.activityLoadId) return;
            this.setState({
                error:
                    e.message ||
                    localeString(
                        'views.Settings.NostrWalletConnect.error.failedToLoadActivity'
                    ),
                activity: [],
                filteredActivity: [],
                loading: false
            });
        }
    };

    applyFilters = (
        activities: ConnectionActivity[],
        filters: NWCFilterState
    ): ConnectionActivity[] => {
        if (activities.length === 0) {
            return [];
        }
        const allFiltersActive = Object.values(filters).every(
            (value) => value === true
        );
        if (allFiltersActive) return activities;

        const noFiltersActive = Object.values(filters).every(
            (value) => value === false
        );
        if (noFiltersActive) return [];

        return activities.filter((item) => {
            const isSent = item.type === 'pay_invoice';
            const isReceived = item.type === 'make_invoice';

            if (item.status === ConnectionActivityStatus.Success) {
                return (
                    (isSent && filters.sent) || (isReceived && filters.received)
                );
            }

            if (item.status === ConnectionActivityStatus.Failed) {
                return (
                    (isSent && filters.sent && filters.failed) ||
                    (isReceived && filters.received && filters.failed)
                );
            }

            if (item.status === ConnectionActivityStatus.Expired) {
                return (
                    (isSent && filters.sent && filters.expired) ||
                    (isReceived && filters.expired)
                );
            }

            if (item.status === ConnectionActivityStatus.Pending) {
                return (
                    (isSent && filters.sent && filters.pending) ||
                    (isReceived && filters.pending)
                );
            }

            return false;
        });
    };

    handleFilterChange = (newFilters: NWCFilterState) => {
        this.setState((prevState) => {
            const filtered = this.applyFilters(prevState.activity, newFilters);
            return {
                activeFilters: newFilters,
                filteredActivity: filtered
            };
        });
    };

    handleRefresh = () => {
        const connectionId = this.props.route.params?.connectionId;
        if (connectionId) {
            this.loadActivities(connectionId);
        }
    };

    componentDidUpdate(prevProps: ConnectionActivityProps) {
        const prevFailed = prevProps.route.params?.failedActivityId;
        const nextFailed = this.props.route.params?.failedActivityId;
        if (
            nextFailed &&
            nextFailed !== prevFailed &&
            !this.state.loading &&
            this.state.activity.length > 0
        ) {
            this.tryOpenFailedPaymentModalFromRoute();
        }
    }

    openFailedPaymentModal = (item: ConnectionActivity) => {
        const { ModalStore } = this.props;
        ModalStore.toggleInfoModal({
            title: localeString('views.Payment.failedPayment'),
            text: item.error
                ? [localeString(item.error) || item.error]
                : [localeString('error.paymentFailed')]
        });
    };

    tryOpenFailedPaymentModalFromRoute = () => {
        const failedActivityId = this.props.route.params?.failedActivityId;
        if (!failedActivityId) return;

        const item = this.state.activity.find(
            (a) =>
                a.id === failedActivityId &&
                a.status === ConnectionActivityStatus.Failed
        );
        if (item) {
            this.openFailedPaymentModal(item);
        }

        this.props.navigation.setParams({
            failedActivityId: undefined
        });
    };

    getAmountColor = (item: ConnectionActivity) => {
        if (item.status === ConnectionActivityStatus.Success) {
            return item.type === 'make_invoice' ? 'success' : 'warning';
        }
        if (item.status === ConnectionActivityStatus.Failed) return 'warning';
        if (item.status === ConnectionActivityStatus.Expired)
            return 'secondaryText';
        if (item.status === ConnectionActivityStatus.Pending)
            return 'highlight';
        return 'secondaryText';
    };

    getActivityTitle = (item: ConnectionActivity): string => {
        const isSent = item.type === 'pay_invoice';

        if (isSent) {
            if (item.status === ConnectionActivityStatus.Failed)
                return localeString('views.Payment.failedPayment');
            if (item.status === ConnectionActivityStatus.Expired)
                return localeString('views.Activity.expiredRequested');
            if (item.status === ConnectionActivityStatus.Pending)
                return localeString('views.Payment.inTransitPayment');
            return localeString('views.Activity.youSent');
        }

        if (item.status === ConnectionActivityStatus.Expired || item.isExpired)
            return localeString('views.Activity.expiredRequested');
        if (item.status === ConnectionActivityStatus.Success)
            return localeString('views.Activity.youReceived');
        return localeString('views.Activity.requestedPayment');
    };

    getAmount = (item: ConnectionActivity) => {
        if (item.type === 'make_invoice' && item.invoice) {
            return item.invoice.getAmount;
        }

        if (item.type === 'pay_invoice' && item.payment) {
            return item.payment.getAmount;
        }

        return item.satAmount;
    };

    getFee = (item: ConnectionActivity) => {
        if (item.type !== 'pay_invoice') return 0;
        return item.payment?.getFee || item.fees_paid || 0;
    };

    getActivityMemo = (item: ConnectionActivity): string | undefined => {
        const payment: any = item.payment;
        const invoice: any = item.invoice;
        const raw =
            payment?.getKeysendMessageOrMemo ??
            payment?.getMemo ??
            invoice?.getKeysendMessageOrMemo ??
            invoice?.getMemo;
        if (raw == null) return undefined;
        const s = String(raw).trim();
        return s.length > 0 ? s : undefined;
    };

    getActivitySubtitleNode = (item: ConnectionActivity): React.ReactNode => {
        const memo = this.getActivityMemo(item);
        const memoDisplay = memo
            ? PrivacyUtils.sensitiveValue({
                  input: memo,
                  condenseAtLength: 100
              })?.toString()
            : '';

        let baseLabel: string;
        let isZap = false;
        if (item.type === 'make_invoice') {
            if (item.payment_source === 'cashu') {
                baseLabel =
                    item.status === ConnectionActivityStatus.Success
                        ? localeString('general.cashu')
                        : localeString('views.Cashu.CashuInvoice.title');
            } else {
                const invoice: any = item.invoice;
                isZap = !!invoice?.isZap;
                baseLabel = isZap
                    ? localeString('general.zap')
                    : item.status === ConnectionActivityStatus.Success
                    ? localeString('general.lightning')
                    : localeString('views.PaymentRequest.title');
            }
        } else if (item.payment_source === 'cashu') {
            baseLabel = localeString('general.cashu');
        } else {
            baseLabel = localeString('general.lightning');
        }

        return (
            <Text>
                {isZap && (
                    <>
                        <ZapIcon />{' '}
                    </>
                )}
                {baseLabel}
                {memo ? ': ' : ''}
                {memo ? (
                    <Text style={{ fontStyle: 'italic' }}>{memoDisplay}</Text>
                ) : (
                    ''
                )}
            </Text>
        );
    };

    navigateToPaymentDetails = (item: ConnectionActivity) => {
        // The payment screens need a payment. A row has none when the node
        // never listed it (LndHub, paginated history), for example a
        // pending payment whose budget hold was released.
        if (!item.payment) return;
        if (item.payment_source === 'cashu') {
            this.props.navigation.navigate('CashuPayment', {
                payment: item.payment
            });
        } else {
            this.props.navigation.navigate('Payment', {
                payment: item.payment
            });
        }
    };

    navigateToInvoiceDetails = async (item: ConnectionActivity) => {
        const { navigation, NostrWalletConnectStore } = this.props;
        if (!item.invoice) return;

        try {
            const invoice =
                await NostrWalletConnectStore.refreshActivityInvoiceForNavigation(
                    item
                );
            if (!invoice) return;

            const screen =
                item.payment_source === 'cashu' &&
                invoice instanceof CashuInvoice
                    ? 'CashuInvoice'
                    : invoice instanceof Invoice
                    ? 'Invoice'
                    : undefined;
            if (screen) {
                navigation.navigate(screen, { invoice });
            }
        } catch (e) {
            console.error('Navigation to invoice failed:', e);
        }
    };

    openReleaseHoldModal = (item: ConnectionActivity) => {
        const { ModalStore } = this.props;
        ModalStore.toggleInfoModal({
            title: localeString(
                'views.Settings.NostrWalletConnect.releaseHold.title'
            ),
            text: [
                localeString(
                    'views.Settings.NostrWalletConnect.releaseHold.text'
                ),
                localeString(
                    'views.Settings.NostrWalletConnect.releaseHold.warning'
                )
            ],
            buttons: [
                {
                    title: localeString(
                        'views.Settings.NostrWalletConnect.releaseHold.button'
                    ),
                    callback: () => this.releaseHold(item)
                },
                ...(item.payment
                    ? [
                          {
                              title: localeString('views.Payment.title'),
                              callback: () =>
                                  this.navigateToPaymentDetails(item)
                          }
                      ]
                    : [])
            ]
        });
    };

    releaseHold = (item: ConnectionActivity) => {
        const { NostrWalletConnectStore, route } = this.props;
        const released = NostrWalletConnectStore.releasePayInvoiceHold(
            route.params.connectionId,
            item.id,
            item.paymentHash
        );
        if (!released) return;
        // the store changed the row in place, so render the list again
        const activity = [...this.state.activity];
        this.setState({
            activity,
            filteredActivity: this.applyFilters(
                activity,
                this.state.activeFilters
            )
        });
    };

    handleActivityPress = (item: ConnectionActivity) => {
        if (item.status === ConnectionActivityStatus.Failed) {
            this.openFailedPaymentModal(item);
            return;
        }

        if (NostrConnectUtils.canReleasePayInvoiceHold(item)) {
            this.openReleaseHoldModal(item);
            return;
        }

        if (item.type === 'pay_invoice') {
            this.navigateToPaymentDetails(item);
        } else if (item.type === 'make_invoice') {
            void this.navigateToInvoiceDetails(item);
        }
    };

    navigateToFilter = () => {
        this.props.navigation.navigate('NWCConnectionActivityFilter', {
            activeFilters: this.state.activeFilters,
            onApply: this.handleFilterChange
        });
    };

    isDefaultFilter = (filters: NWCFilterState): boolean => {
        return (
            filters.sent === NWC_DEFAULT_FILTERS.sent &&
            filters.received === NWC_DEFAULT_FILTERS.received &&
            filters.failed === NWC_DEFAULT_FILTERS.failed &&
            filters.pending === NWC_DEFAULT_FILTERS.pending &&
            filters.expired === NWC_DEFAULT_FILTERS.expired
        );
    };

    renderActivityListItem = ({ item }: { item: ConnectionActivity }) => {
        const title = this.getActivityTitle(item);
        const subtitleNode = this.getActivitySubtitleNode(item);
        const amountColor = this.getAmountColor(item);
        const fee = this.getFee(item);
        const displayTime =
            item.invoice?.getDisplayTime || item.payment?.getDisplayTime;
        const displayTimeShort =
            item.invoice?.getDisplayTimeShort ||
            item.payment?.getDisplayTimeShort ||
            (item.createdAt
                ? dateTimeUtils.listFormattedDateShort(
                      item.createdAt.getTime() / 1000
                  )
                : '');
        const note = item.payment?.getNote || item.invoice?.getNote;
        const showTimeRow = Boolean(displayTime || item.createdAt);
        const showExpiry =
            item.type === 'make_invoice' &&
            item.status === ConnectionActivityStatus.Pending &&
            !item.isExpired;

        return (
            <ListItem
                onPress={() => this.handleActivityPress(item)}
                containerStyle={{ backgroundColor: 'transparent' }}
            >
                <ListItem.Content>
                    <View style={styles.row}>
                        <ListItem.Title
                            style={[
                                styles.leftCell,
                                { color: themeColor('text') }
                            ]}
                        >
                            {title}
                        </ListItem.Title>
                        <View
                            style={{
                                ...styles.rightCell,
                                flexDirection: 'row',
                                flexWrap: 'wrap',
                                columnGap: 5,
                                rowGap: -5,
                                justifyContent: 'flex-end'
                            }}
                        >
                            <Amount
                                sats={this.getAmount(item)}
                                sensitive
                                color={amountColor}
                            />
                            {!!fee && fee != 0 && (
                                <>
                                    <Text
                                        style={{
                                            color: themeColor('text'),
                                            fontSize: 16
                                        }}
                                    >
                                        +
                                    </Text>
                                    <Amount
                                        sats={fee}
                                        sensitive
                                        color={amountColor}
                                        fee
                                        roundAmount
                                    />
                                </>
                            )}
                        </View>
                    </View>

                    {showTimeRow && (
                        <View style={styles.row}>
                            <ListItem.Subtitle
                                right
                                style={[
                                    styles.leftCellSecondary,
                                    {
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }
                                ]}
                            >
                                {subtitleNode}
                            </ListItem.Subtitle>
                            <ListItem.Subtitle
                                style={[
                                    styles.rightCellSecondary,
                                    {
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }
                                ]}
                            >
                                <Text>{displayTimeShort}</Text>
                            </ListItem.Subtitle>
                        </View>
                    )}

                    {showExpiry && item.invoice?.formattedTimeUntilExpiry && (
                        <View style={styles.row}>
                            <ListItem.Subtitle
                                style={[
                                    styles.leftCellSecondary,
                                    {
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Lato-Regular'
                                    }
                                ]}
                            >
                                {localeString('views.Invoice.expiration')}
                            </ListItem.Subtitle>
                            <ListItem.Subtitle
                                style={[
                                    styles.rightCellSecondary,
                                    {
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Lato-Regular'
                                    }
                                ]}
                            >
                                <Text textBreakStrategy="highQuality">
                                    {item.invoice?.formattedTimeUntilExpiry}
                                </Text>
                            </ListItem.Subtitle>
                        </View>
                    )}

                    {item.isHoldReleased &&
                        item.status === ConnectionActivityStatus.Pending && (
                            <View style={styles.row}>
                                <ListItem.Subtitle
                                    style={[
                                        styles.leftCellSecondary,
                                        {
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Lato-Regular'
                                        }
                                    ]}
                                >
                                    {localeString(
                                        'views.Settings.NostrWalletConnect.releaseHold.released'
                                    )}
                                </ListItem.Subtitle>
                            </View>
                        )}

                    {note && (
                        <View style={styles.row}>
                            <ListItem.Subtitle
                                style={[
                                    styles.noteLabel,
                                    { color: themeColor('text') }
                                ]}
                                numberOfLines={1}
                            >
                                {localeString('general.note')}
                            </ListItem.Subtitle>
                            <ListItem.Subtitle
                                style={[
                                    styles.noteValue,
                                    { color: themeColor('secondaryText') }
                                ]}
                                ellipsizeMode="tail"
                            >
                                {PrivacyUtils.sensitiveValue({
                                    input: note,
                                    condenseAtLength: 100
                                })?.toString()}
                            </ListItem.Subtitle>
                        </View>
                    )}
                </ListItem.Content>
            </ListItem>
        );
    };

    renderSeparator = () => (
        <View
            style={{
                ...styles.separator,
                backgroundColor: themeColor('background')
            }}
        />
    );

    renderEmptyState = () => (
        <Button
            title={localeString('views.Activity.noActivity')}
            icon={{ name: 'error-outline', color: themeColor('text') }}
            onPress={this.handleRefresh}
            buttonStyle={{ backgroundColor: 'transparent' }}
            titleStyle={{ color: themeColor('text') }}
        />
    );

    renderError = () => (
        <Button
            title={this.state.error || ''}
            icon={{ name: 'error-outline', color: themeColor('warning') }}
            onPress={this.handleRefresh}
            buttonStyle={{ backgroundColor: 'transparent' }}
            titleStyle={{ color: themeColor('warning') }}
        />
    );

    getSafeFilteredActivity = (): ConnectionActivity[] => {
        const { filteredActivity } = this.state;
        if (filteredActivity.length === 0) return [];
        try {
            return filteredActivity.slice().reverse();
        } catch (e) {
            console.error('Error processing filteredActivity:', e);
            return [];
        }
    };

    renderContent = () => {
        const { loading, error } = this.state;

        if (loading) {
            return (
                <View style={styles.loadingContainer}>
                    <LoadingIndicator />
                </View>
            );
        }

        if (error) {
            return this.renderError();
        }

        const safeFilteredActivity = this.getSafeFilteredActivity();

        if (!safeFilteredActivity || safeFilteredActivity.length === 0) {
            return this.renderEmptyState();
        }

        return (
            <FlatList
                data={safeFilteredActivity}
                renderItem={this.renderActivityListItem}
                keyExtractor={(item, index) =>
                    `${item.type}-${
                        item.id || item.createdAt || index
                    }-${index}`
                }
                ItemSeparatorComponent={this.renderSeparator}
                refreshing={loading}
                onRefresh={this.handleRefresh}
            />
        );
    };

    render() {
        const { connectionName, activeFilters } = this.state;
        const { navigation } = this.props;
        const isDefaultFilter = this.isDefaultFilter(activeFilters);

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: connectionName || '',
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        <TouchableOpacity onPress={this.navigateToFilter}>
                            <Filter
                                fill={
                                    isDefaultFilter
                                        ? themeColor('text')
                                        : themeColor('highlight')
                                }
                                width={35}
                                height={35}
                            />
                        </TouchableOpacity>
                    }
                    navigation={navigation}
                />
                {this.renderContent()}
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    row: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        width: '100%'
    },
    leftCell: {
        fontWeight: '600',
        fontFamily: 'Roboto-Regular',
        flexShrink: 1
    },
    rightCell: {
        fontFamily: 'Roboto-Regular',
        textAlign: 'right',
        flexShrink: 0
    },
    leftCellSecondary: {
        fontFamily: 'Roboto-Regular',
        flexShrink: 1
    },
    rightCellSecondary: {
        fontFamily: 'Roboto-Regular',
        textAlign: 'right'
    },
    noteLabel: {
        fontFamily: 'Lato-Regular',
        flexShrink: 0,
        flex: 0,
        width: 'auto'
    },
    noteValue: {
        fontFamily: 'Lato-Regular',
        flexWrap: 'wrap',
        flexShrink: 1
    },
    separator: {
        height: 0.4
    },
    loadingContainer: {
        padding: 50
    }
});
