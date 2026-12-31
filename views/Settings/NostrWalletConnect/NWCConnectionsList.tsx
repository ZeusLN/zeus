import React from 'react';
import {
    View,
    StyleSheet,
    FlatList,
    TouchableOpacity,
    Text,
    RefreshControl
} from 'react-native';
import { ButtonGroup, Divider, Icon, SearchBar } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Screen from '../../../components/Screen';
import Header from '../../../components/Header';
import Button from '../../../components/Button';
import LoadingIndicator from '../../../components/LoadingIndicator';
import Amount from '../../../components/Amount';
import { ErrorMessage } from '../../../components/SuccessErrorMessage';
import { Tag } from '../../../components/Channels/Tag';

import SettingsStore from '../../../stores/SettingsStore';
import NostrWalletConnectStore from '../../../stores/NostrWalletConnectStore';

import { placeholderColor, themeColor } from '../../../utils/ThemeUtils';
import { localeString } from '../../../utils/LocaleUtils';
import DateTimeUtils from '../../../utils/DateTimeUtils';
import UrlUtils from '../../../utils/UrlUtils';
import NostrConnectUtils from '../../../utils/NostrConnectUtils';
import {
    BUDGET_DANGER_PERCENT,
    boundedPercent,
    budgetHealthColor
} from '../../../utils/NWCBudgetDisplayUtils';

import NWCConnection, {
    ConnectionWarningType
} from '../../../models/NWCConnection';
import { Status, ExpirationStatus } from '../../../models/Status';

import BudgetProgressBar from './BudgetProgressBar';

import Gear from '../../../assets/images/SVG/Gear.svg';
import NWCLogo from '../../../assets/images/SVG/nwc-logo.svg';

interface NWCConnectionsListProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
    NostrWalletConnectStore: NostrWalletConnectStore;
}

enum ConnectionFilter {
    Active = 'active',
    Expired = 'expired',
    All = 'all'
}

interface NWCConnectionsListState {
    searchQuery: string;
    connectionsLoading: boolean;
    error: string;
    filter: ConnectionFilter;
    // Bumped after pending invoices are re-checked: FlatList cells render
    // outside the observer's tracking, so activity changes made in place
    // would otherwise not re-render the rows.
    refreshTick: number;
}

@inject('SettingsStore', 'NostrWalletConnectStore')
@observer
export default class NWCConnectionsList extends React.Component<
    NWCConnectionsListProps,
    NWCConnectionsListState
> {
    constructor(props: NWCConnectionsListProps) {
        super(props);
        this.state = {
            searchQuery: '',
            connectionsLoading: false,
            error: '',
            filter: ConnectionFilter.All,
            refreshTick: 0
        };
    }

    private unmounted = false;

    componentDidMount() {
        const { navigation } = this.props;
        navigation.addListener('focus', this.handleFocus);
    }
    componentWillUnmount() {
        this.unmounted = true;
        const { navigation } = this.props;
        navigation.removeListener('focus', this.handleFocus);
    }
    getConnections = async (force: boolean = false) => {
        try {
            this.setState({
                connectionsLoading: true,
                error: ''
            });
            const { NostrWalletConnectStore, SettingsStore } = this.props;
            if (!SettingsStore.connecting) {
                await NostrWalletConnectStore.loadMaxBudget();
            }
            await NostrWalletConnectStore.loadConnections();
            this.setState({
                connectionsLoading: false
            });
            if (!SettingsStore.connecting) {
                await NostrWalletConnectStore.refreshPendingMakeInvoices({
                    force
                });
                if (!this.unmounted) {
                    this.setState((prev) => ({
                        refreshTick: prev.refreshTick + 1
                    }));
                }
            }
        } catch (error) {
            this.setState({
                connectionsLoading: false,
                error: localeString(
                    'stores.NostrWalletConnectStore.error.failedToLoadConnections'
                )
            });
        }
    };
    handleFocus = async () => {
        await this.getConnections();
    };

    openNWCDocs = () => {
        UrlUtils.goToUrl('https://docs.zeusln.com/nostr-wallet-connect');
    };

    getFilterOptions = () => {
        const { connections } = this.props.NostrWalletConnectStore;
        return [
            {
                key: ConnectionFilter.All,
                label: localeString('general.all'),
                count: connections.length
            },
            {
                key: ConnectionFilter.Active,
                label: localeString('general.active'),
                count: connections.filter((c) => c.isActive).length
            },
            {
                key: ConnectionFilter.Expired,
                label: localeString('channel.expirationStatus.expired'),
                count: connections.filter((c) => c.isExpired).length
            }
        ];
    };

    navigateToConnectionDetails = (connection: NWCConnection) => {
        this.props.navigation.navigate('NWCConnectionDetails', {
            connectionId: connection.id
        });
    };

    handleFilterChange = (selectedIndex: number) => {
        const filters = this.getFilterOptions();
        const selectedFilter = filters[selectedIndex];
        if (selectedFilter) {
            this.setState({ filter: selectedFilter.key });
        }
    };

    getFilteredConnections = () => {
        const { connections } = this.props.NostrWalletConnectStore;
        const { searchQuery, filter } = this.state;

        let filteredConnections = connections;

        // Apply status filter
        if (filter === 'active') {
            filteredConnections = filteredConnections.filter((c) => c.isActive);
        } else if (filter === 'expired') {
            filteredConnections = filteredConnections.filter(
                (c) => c.isExpired
            );
        }

        // Apply search filter
        if (searchQuery.trim()) {
            filteredConnections = filteredConnections.filter((connection) =>
                connection.name
                    .toLowerCase()
                    .includes(searchQuery.toLowerCase())
            );
        }

        return filteredConnections;
    };

    renderConnection = ({ item: connection }: { item: NWCConnection }) => {
        const hasPaymentPermissions = connection.hasPaymentPermissions();
        const hasBudget = connection.hasBudgetLimit;
        // Custom connections that can create invoices but aren't the preset
        // are neither "Read Only" nor "Invoice Only", so they get no tag.
        // Nor does a connection that can sign messages: it can do more than
        // either tag says.
        const restrictedStatus =
            hasPaymentPermissions || connection.hasPermission('sign_message')
                ? undefined
                : connection.isInvoiceOnly()
                ? Status.InvoiceOnly
                : connection.hasPermission('make_invoice')
                ? undefined
                : Status.ReadOnly;
        const usedPercent = connection.budgetUsagePercentage;
        // almost spent, before the limit tag takes over
        const lowBudget =
            hasBudget &&
            !connection.budgetLimitReached &&
            usedPercent >= BUDGET_DANGER_PERCENT;
        const secondaryText = { color: themeColor('secondaryText') };
        const activity =
            connection.isExpired && connection.expiresAt
                ? localeString('views.Settings.NostrWalletConnect.expiredOn', {
                      date: DateTimeUtils.listFormattedDateShort(
                          connection.expiresAt.getTime() / 1000
                      )
                  })
                : connection.lastUsed
                ? `${localeString(
                      'views.Settings.NostrWalletConnect.lastUsed'
                  )} ${DateTimeUtils.listFormattedDateShort(
                      connection.lastUsed.getTime() / 1000
                  )}`
                : localeString('views.Settings.NostrWalletConnect.neverUsed');
        const renewalTitle =
            connection.budgetRenewal && connection.budgetRenewal !== 'never'
                ? NostrConnectUtils.getBudgetRenewalOptions().find(
                      (option) => option.key === connection.budgetRenewal
                  )?.title ?? connection.budgetRenewal
                : undefined;
        // Only worth a badge once ecash is an option, otherwise every
        // connection is Lightning.
        const showPaymentSource =
            connection.paymentSource === 'cashu' ||
            this.props.NostrWalletConnectStore.isCashuAvailable;

        return (
            <TouchableOpacity
                style={styles.connectionCard}
                accessibilityRole="button"
                onPress={() => this.navigateToConnectionDetails(connection)}
            >
                <View style={styles.cardContent}>
                    <View style={styles.connectionHeader}>
                        <Text
                            style={[
                                styles.connectionName,
                                { color: themeColor('text') }
                            ]}
                            numberOfLines={1}
                            ellipsizeMode="tail"
                        >
                            {connection.name}
                        </Text>
                        <View style={styles.tags}>
                            {showPaymentSource && (
                                <Tag
                                    status={
                                        connection.paymentSource === 'cashu'
                                            ? Status.Cashu
                                            : Status.Lightning
                                    }
                                />
                            )}
                            {restrictedStatus && (
                                <Tag status={restrictedStatus} />
                            )}
                            {lowBudget && <Tag status={Status.LowBudget} />}
                            {connection.hasWarnings && (
                                <Tag
                                    status={
                                        connection.primaryWarning?.type ==
                                        ConnectionWarningType.BudgetLimitReached
                                            ? Status.LimitExceed
                                            : ExpirationStatus.LSPDiscretion
                                    }
                                />
                            )}
                            {connection.isExpired && (
                                <Tag status={ExpirationStatus.Expired} />
                            )}
                        </View>
                    </View>

                    {hasBudget && (
                        <View style={styles.budgetSection}>
                            <View style={styles.budgetSummary}>
                                <View style={styles.budgetLeft}>
                                    <Amount
                                        sats={connection.remainingBudget}
                                        toggleable
                                        fontSize={18}
                                        colorOverride={themeColor('text')}
                                    />
                                    <Text
                                        style={[
                                            styles.budgetDetailText,
                                            secondaryText
                                        ]}
                                    >
                                        {localeString(
                                            'views.Settings.NostrWalletConnect.leftInBudget'
                                        ).toLowerCase()}
                                    </Text>
                                </View>
                                <Text
                                    style={[
                                        styles.budgetPercent,
                                        {
                                            color: budgetHealthColor(
                                                usedPercent
                                            )
                                        }
                                    ]}
                                >
                                    {`${boundedPercent(usedPercent)}%`}
                                </Text>
                            </View>

                            <BudgetProgressBar percentage={usedPercent} />
                        </View>
                    )}

                    <View
                        style={[
                            styles.activityRow,
                            hasBudget && styles.activityRowAfterBudget
                        ]}
                    >
                        <Text style={[styles.budgetDetailText, secondaryText]}>
                            {activity}
                        </Text>
                        {/* on the right: what a budget has spent, that
                            spending has no limit, or what it received */}
                        {hasBudget && (
                            <View style={styles.budgetDetails}>
                                <Amount
                                    sats={connection.effectiveSpendSats}
                                    toggleable
                                    fontSize={14}
                                    colorOverride={themeColor('secondaryText')}
                                />
                                <Text
                                    style={[
                                        styles.budgetDetailText,
                                        secondaryText
                                    ]}
                                >
                                    {'/'}
                                </Text>
                                <Amount
                                    sats={connection.maxAmountSats}
                                    toggleable
                                    fontSize={14}
                                    colorOverride={themeColor('secondaryText')}
                                />
                                {renewalTitle && (
                                    <Text
                                        style={[
                                            styles.budgetDetailText,
                                            secondaryText
                                        ]}
                                    >
                                        {`· ${renewalTitle}`}
                                    </Text>
                                )}
                            </View>
                        )}
                        {!hasBudget && hasPaymentPermissions && (
                            <Text
                                style={[styles.budgetDetailText, secondaryText]}
                            >
                                {localeString(
                                    'views.Settings.NostrWalletConnect.noSpendingLimit'
                                )}
                            </Text>
                        )}
                        {!hasPaymentPermissions &&
                            connection.lastReceivedActivitySats > 0 && (
                                <View style={styles.received}>
                                    <Text
                                        style={[
                                            styles.budgetDetailText,
                                            secondaryText
                                        ]}
                                    >
                                        {`${localeString(
                                            'views.Settings.NostrWalletConnect.recentlyReceived'
                                        )}:`}
                                    </Text>
                                    <Text
                                        style={[
                                            styles.budgetDetailText,
                                            { color: themeColor('success') }
                                        ]}
                                    >
                                        +
                                    </Text>
                                    <Amount
                                        sats={
                                            connection.lastReceivedActivitySats
                                        }
                                        credit
                                        toggleable
                                        fontSize={14}
                                    />
                                </View>
                            )}
                    </View>
                </View>
            </TouchableOpacity>
        );
    };

    // the first visit: what connections are for, with one action, Add
    // Connection, at the bottom
    renderEmptyState = () => (
        <View style={styles.emptyState}>
            <NWCLogo
                fill={themeColor('text')}
                width={64}
                height={64}
                style={styles.emptyStateLogo}
            />
            <Text
                style={[styles.emptyStateTitle, { color: themeColor('text') }]}
                accessibilityRole="header"
            >
                {localeString('views.Settings.NostrWalletConnect.emptyTitle')}
            </Text>
            <Text
                style={[
                    styles.emptyStateSubtitle,
                    { color: themeColor('secondaryText') }
                ]}
            >
                {localeString(
                    'views.Settings.NostrWalletConnect.emptySubtitle'
                )}
            </Text>
            <TouchableOpacity
                style={styles.learnMore}
                onPress={this.openNWCDocs}
                accessibilityRole="link"
                accessibilityLabel={localeString(
                    'views.Settings.NostrWalletConnect.learnMore'
                )}
                hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
            >
                <Text
                    style={[
                        styles.learnMoreText,
                        { color: themeColor('highlight') }
                    ]}
                >
                    {localeString('general.learnMore')}
                </Text>
                <Icon
                    name="open-in-new"
                    color={themeColor('highlight')}
                    size={16}
                />
            </TouchableOpacity>
        </View>
    );

    render() {
        const { NostrWalletConnectStore, navigation } = this.props;
        const { connections, loading } = NostrWalletConnectStore;
        const { connectionsLoading, error, filter } = this.state;
        // worked out once for this render: the buttons, the selected one and
        // the list all read them
        const filterOptions = this.getFilterOptions();
        const filteredConnections = this.getFilteredConnections();
        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString(
                            'views.Settings.NostrWalletConnect.title'
                        ),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        connectionsLoading || loading ? (
                            <View style={{ marginRight: 10 }}>
                                <LoadingIndicator size={30} />
                            </View>
                        ) : (
                            <TouchableOpacity
                                onPress={() =>
                                    navigation.navigate('NWCSettings')
                                }
                                accessibilityLabel={localeString(
                                    'views.Settings.NostrWalletConnect.nwcSettings'
                                )}
                            >
                                <Gear
                                    fill={themeColor('text')}
                                    width={30}
                                    height={30}
                                    style={{ alignSelf: 'center' }}
                                />
                            </TouchableOpacity>
                        )
                    }
                    navigation={navigation}
                />

                {error && <ErrorMessage message={error} dismissable />}

                <View style={styles.content}>
                    {connectionsLoading ? (
                        <View style={styles.connectionsLoadingContainer}>
                            <LoadingIndicator />
                        </View>
                    ) : (
                        <View style={styles.list}>
                            {connections.length > 0 && (
                                <>
                                    <SearchBar
                                        placeholder={localeString(
                                            'general.search'
                                        )}
                                        onChangeText={(value?: string) =>
                                            this.setState({
                                                searchQuery: value ?? ''
                                            })
                                        }
                                        value={this.state.searchQuery}
                                        inputStyle={[
                                            styles.searchInput,
                                            { color: themeColor('text') }
                                        ]}
                                        placeholderTextColor={placeholderColor()}
                                        containerStyle={{
                                            backgroundColor: 'transparent',
                                            borderTopWidth: 0,
                                            borderBottomWidth: 0,
                                            paddingHorizontal: 0
                                        }}
                                        inputContainerStyle={{
                                            borderRadius: 15,
                                            backgroundColor:
                                                themeColor('secondary')
                                        }}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        keyboardType="visible-password"
                                        onClear={() =>
                                            this.setState({
                                                searchQuery: ''
                                            })
                                        }
                                        searchIcon={{
                                            name: 'search',
                                            type: 'font-awesome'
                                        }}
                                        clearIcon={{
                                            name: 'close',
                                            type: 'font-awesome'
                                        }}
                                    />

                                    {/* Filter Buttons */}
                                    <ButtonGroup
                                        onPress={this.handleFilterChange}
                                        selectedIndex={filterOptions.findIndex(
                                            (option) => option.key === filter
                                        )}
                                        buttons={filterOptions.map((option) => {
                                            const isSelected =
                                                filter === option.key;
                                            return {
                                                element: () => (
                                                    <Text
                                                        style={[
                                                            styles.filterButtonText,
                                                            {
                                                                color: isSelected
                                                                    ? themeColor(
                                                                          'background'
                                                                      )
                                                                    : themeColor(
                                                                          'text'
                                                                      )
                                                            }
                                                        ]}
                                                    >
                                                        {option.label} (
                                                        {option.count})
                                                    </Text>
                                                )
                                            } as any;
                                        })}
                                        selectedButtonStyle={{
                                            backgroundColor:
                                                themeColor('highlight'),
                                            borderRadius: 8
                                        }}
                                        containerStyle={{
                                            backgroundColor:
                                                themeColor('secondary'),
                                            borderRadius: 12,
                                            borderColor:
                                                themeColor('secondary'),
                                            marginHorizontal: 5,
                                            marginBottom: 10,
                                            height: 40
                                        }}
                                        innerBorderStyle={{
                                            color: themeColor('secondary')
                                        }}
                                    />
                                </>
                            )}

                            {connections.length === 0 ? (
                                this.renderEmptyState()
                            ) : (
                                <FlatList
                                    data={filteredConnections}
                                    extraData={this.state.refreshTick}
                                    renderItem={this.renderConnection}
                                    keyExtractor={(item) => item.id}
                                    showsVerticalScrollIndicator={false}
                                    ItemSeparatorComponent={() => (
                                        <Divider
                                            style={[
                                                {
                                                    marginHorizontal: 10,
                                                    // the separator colour is the
                                                    // card colour in dark themes
                                                    backgroundColor:
                                                        themeColor(
                                                            'secondaryText'
                                                        ),
                                                    opacity: 0.3
                                                }
                                            ]}
                                        />
                                    )}
                                    // no connection matches the search or
                                    // the filter
                                    ListEmptyComponent={
                                        <View style={styles.emptySearch}>
                                            <Text
                                                style={[
                                                    styles.emptySearchText,
                                                    {
                                                        color: themeColor(
                                                            'secondaryText'
                                                        )
                                                    }
                                                ]}
                                            >
                                                {localeString(
                                                    'views.Settings.NostrWalletConnect.noConnectionsFound'
                                                )}
                                            </Text>
                                        </View>
                                    }
                                    contentContainerStyle={
                                        styles.connectionsList
                                    }
                                    refreshControl={
                                        <RefreshControl
                                            refreshing={connectionsLoading}
                                            onRefresh={() =>
                                                this.getConnections(true)
                                            }
                                            tintColor={themeColor('text')}
                                            colors={[themeColor('highlight')]}
                                        />
                                    }
                                />
                            )}
                        </View>
                    )}
                </View>

                <View style={styles.footer}>
                    <Button
                        title={localeString(
                            'views.Settings.NostrWalletConnect.addConnection'
                        )}
                        icon={{ name: 'add', size: 25 }}
                        onPress={() =>
                            navigation.navigate('AddOrEditNWCConnection')
                        }
                        disabled={connectionsLoading}
                        noUppercase
                    />
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    content: {
        flex: 1,
        marginTop: 16,
        paddingHorizontal: 5
    },
    list: {
        flex: 1
    },
    footer: {
        paddingHorizontal: 20,
        paddingVertical: 15
    },
    connectionsLoadingContainer: {
        paddingVertical: 40,
        justifyContent: 'center',
        alignItems: 'center'
    },
    searchInput: {
        fontFamily: 'Roboto-Regular',
        borderRadius: 16
    },
    // grows with the rows, so a long list scrolls; a fixed height kept the
    // content to the screen's height
    connectionsList: {
        paddingBottom: 10,
        flexGrow: 1
    },
    connectionCard: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: 10,
        paddingVertical: 12
    },
    cardContent: {
        flex: 1
    },
    connectionHeader: {
        flexDirection: 'row',
        alignItems: 'center'
    },
    connectionName: {
        fontSize: 16,
        fontFamily: 'Roboto-Regular',
        fontWeight: '600',
        flex: 1
    },
    // wraps, and leaves room for the name; a Tag has its own left margin
    tags: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        maxWidth: '65%',
        rowGap: 4
    },
    filterButtonText: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        textAlign: 'center'
    },
    budgetSection: {
        marginTop: 10,
        gap: 8
    },
    budgetSummary: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center'
    },
    budgetLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6
    },
    budgetPercent: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular',
        fontWeight: '600'
    },
    budgetDetails: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'flex-end',
        alignItems: 'center',
        gap: 4
    },
    budgetDetailText: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular'
    },
    activityRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 8,
        marginTop: 6
    },
    activityRowAfterBudget: {
        marginTop: 8
    },
    received: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4
    },
    // centred in the space above the button, a little high so it reads
    // as the middle of the screen
    emptyState: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: 32,
        paddingBottom: 64
    },
    emptyStateLogo: {
        marginBottom: 24
    },
    emptyStateTitle: {
        textAlign: 'center',
        fontSize: 22,
        lineHeight: 28,
        fontFamily: 'Roboto-Regular',
        fontWeight: '600',
        marginBottom: 12
    },
    emptyStateSubtitle: {
        textAlign: 'center',
        fontSize: 15,
        lineHeight: 22,
        fontFamily: 'Roboto-Regular',
        maxWidth: 320
    },
    learnMore: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        marginTop: 24,
        paddingVertical: 4
    },
    learnMoreText: {
        fontSize: 15,
        lineHeight: 20,
        fontFamily: 'Roboto-Regular'
    },
    emptySearch: {
        justifyContent: 'center',
        alignItems: 'center',
        paddingVertical: 40
    },
    emptySearchText: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular'
    }
});
