import React from 'react';
import {
    View,
    StyleSheet,
    FlatList,
    TouchableOpacity,
    Text,
    RefreshControl
} from 'react-native';
import { Divider, SearchBar, ButtonGroup } from '@rneui/themed';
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

import NWCConnection, {
    ConnectionWarningType
} from '../../../models/NWCConnection';
import { Status, ExpirationStatus } from '../../../models/Status';

import Add from '../../../assets/images/SVG/Add.svg';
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

    renderLearnMoreButton = () => (
        <View style={{ marginTop: 20, width: '100%' }}>
            <Button
                title={localeString(
                    'views.Settings.NostrWalletConnect.learnMore'
                )}
                onPress={this.openNWCDocs}
            />
        </View>
    );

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

    getFilterButtonIndex = () => {
        const filters = this.getFilterOptions();
        return filters.findIndex((f) => f.key === this.state.filter);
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

    renderConnection = ({
        item: connection,
        index
    }: {
        item: NWCConnection;
        index: number;
    }) => {
        const hasPaymentPermissions = connection.hasPaymentPermissions();
        // Custom connections that can create invoices but aren't the preset
        // are neither "Read Only" nor "Invoice Only", so they get no tag.
        const restrictedStatus = hasPaymentPermissions
            ? undefined
            : connection.isInvoiceOnly()
            ? Status.InvoiceOnly
            : connection.hasPermission('make_invoice')
            ? undefined
            : Status.ReadOnly;
        // Only worth a badge once ecash is an option, otherwise every
        // connection is Lightning.
        const showPaymentSource =
            connection.paymentSource === 'cashu' ||
            this.props.NostrWalletConnectStore.isCashuAvailable;
        return (
            <View style={{ paddingTop: index === 0 ? 10 : 0 }}>
                <TouchableOpacity
                    style={styles.connectionCard}
                    onPress={() => this.navigateToConnectionDetails(connection)}
                >
                    <View style={styles.connectionHeader}>
                        <View
                            style={[
                                styles.connectionInfo,
                                {
                                    paddingBottom: !hasPaymentPermissions
                                        ? 15
                                        : 0
                                }
                            ]}
                        >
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
                            <View style={{ flexDirection: 'row', gap: 4 }}>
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
                                <Tag
                                    status={
                                        connection.isExpired
                                            ? ExpirationStatus.Expired
                                            : Status.Active
                                    }
                                />
                            </View>
                        </View>
                    </View>
                    {connection.maxAmountSats && (
                        <View style={styles.budgetSection}>
                            <View
                                style={{
                                    flexDirection: 'row',
                                    gap: 10,
                                    alignItems: 'center',
                                    marginBottom: 8
                                }}
                            >
                                <Amount
                                    sats={connection.remainingBudget}
                                    toggleable
                                    fontSize={20}
                                    colorOverride={themeColor('text')}
                                />
                                <Text
                                    style={[
                                        styles.budgetLabel,
                                        {
                                            color: themeColor('secondaryText'),
                                            marginBottom: 0
                                        }
                                    ]}
                                >
                                    {localeString(
                                        'views.Settings.NostrWalletConnect.leftInBudget'
                                    ).toLowerCase()}
                                </Text>
                            </View>

                            <View style={styles.budgetBarContainer}>
                                <View
                                    style={[
                                        styles.budgetBarBackground,
                                        {
                                            backgroundColor:
                                                themeColor('secondary')
                                        }
                                    ]}
                                />
                                <View
                                    style={[
                                        styles.budgetBarProgress,
                                        {
                                            width: `${Math.min(
                                                100,
                                                connection.budgetUsagePercentage
                                            )}%`,
                                            backgroundColor:
                                                connection.budgetUsagePercentage >=
                                                80
                                                    ? themeColor('delete')
                                                    : themeColor('success')
                                        }
                                    ]}
                                />
                            </View>
                            <View style={styles.budgetDetails}>
                                <Text
                                    style={[
                                        styles.budgetDetailText,
                                        { color: themeColor('secondaryText') }
                                    ]}
                                >
                                    {connection.lastUsed
                                        ? `${localeString(
                                              'views.Settings.NostrWalletConnect.lastUsed'
                                          )} ${DateTimeUtils.listFormattedDateShort(
                                              connection.lastUsed.getTime() /
                                                  1000
                                          )}`
                                        : localeString(
                                              'views.Settings.NostrWalletConnect.neverUsed'
                                          )}
                                </Text>
                                <View
                                    style={{
                                        flex: 1,
                                        flexDirection: 'row',
                                        flexWrap: 'wrap',
                                        justifyContent: 'flex-end',
                                        alignItems: 'center',
                                        gap: 4,
                                        marginLeft: 8
                                    }}
                                >
                                    <Amount
                                        sats={connection.totalSpendSats}
                                        toggleable
                                        fontSize={14}
                                        colorOverride={themeColor(
                                            'secondaryText'
                                        )}
                                    />
                                    <Text
                                        style={[
                                            styles.budgetDetailText,
                                            {
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }
                                        ]}
                                    >
                                        {'/'}
                                    </Text>
                                    <Amount
                                        sats={connection.maxAmountSats}
                                        toggleable
                                        fontSize={14}
                                        colorOverride={themeColor(
                                            'secondaryText'
                                        )}
                                    />
                                    {connection.budgetRenewal !== 'never' && (
                                        <Text
                                            style={[
                                                styles.budgetDetailText,
                                                {
                                                    color: themeColor(
                                                        'secondaryText'
                                                    )
                                                }
                                            ]}
                                        >
                                            {`(${connection.budgetRenewal})`}
                                        </Text>
                                    )}
                                </View>
                            </View>
                        </View>
                    )}
                    {!hasPaymentPermissions && (
                        <View
                            style={{
                                flexDirection: 'row',
                                justifyContent: 'space-between',
                                alignItems: 'center'
                            }}
                        >
                            <Text
                                style={[
                                    styles.budgetDetailText,
                                    { color: themeColor('secondaryText') }
                                ]}
                            >
                                {connection.lastUsed
                                    ? `${localeString(
                                          'views.Settings.NostrWalletConnect.lastUsed'
                                      )} ${DateTimeUtils.listFormattedDateShort(
                                          connection.lastUsed.getTime() / 1000
                                      )}`
                                    : localeString(
                                          'views.Settings.NostrWalletConnect.neverUsed'
                                      )}
                            </Text>
                            {connection.lastReceivedActivitySats > 0 && (
                                <View
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4
                                    }}
                                >
                                    <Text
                                        style={[
                                            styles.budgetDetailText,
                                            {
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }
                                        ]}
                                    >
                                        {`${localeString(
                                            'views.Settings.NostrWalletConnect.recentlyReceived'
                                        )}:`}
                                    </Text>
                                    <Text
                                        style={[
                                            styles.budgetDetailText,
                                            {
                                                color: themeColor('success')
                                            }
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
                    )}
                </TouchableOpacity>
            </View>
        );
    };

    renderEmptyState = () => (
        <View style={styles.emptyState}>
            <NWCLogo
                fill={themeColor('text')}
                width={60}
                height={60}
                style={{ alignSelf: 'center', marginBottom: 16 }}
            />
            <Text
                style={[
                    styles.emptyStateSubtitle,
                    { color: themeColor('secondaryText') }
                ]}
            >
                {localeString('views.Settings.NostrWalletConnect.description')}
            </Text>
            {this.renderLearnMoreButton()}
            <Text
                style={[
                    styles.emptyStateHint,
                    { color: themeColor('secondaryText') }
                ]}
            >
                {localeString(
                    'views.Settings.NostrWalletConnect.createFirstConnection'
                )}
            </Text>
        </View>
    );

    render() {
        const { NostrWalletConnectStore, navigation } = this.props;
        const { connections, loading } = NostrWalletConnectStore;
        const { connectionsLoading, error } = this.state;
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
                            <View
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center'
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('NWCSettings')
                                    }
                                    accessibilityLabel={localeString(
                                        'views.Settings.NostrWalletConnect.nwcSettings'
                                    )}
                                    style={{ marginRight: 8 }}
                                >
                                    <Gear
                                        fill={themeColor('text')}
                                        width={30}
                                        height={30}
                                        style={{ alignSelf: 'center' }}
                                    />
                                </TouchableOpacity>
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate(
                                            'AddOrEditNWCConnection'
                                        )
                                    }
                                    accessibilityLabel={localeString(
                                        'views.Settings.NostrWalletConnect.addConnection'
                                    )}
                                >
                                    <Add
                                        fill={themeColor('text')}
                                        width={30}
                                        height={30}
                                        style={{ alignSelf: 'center' }}
                                    />
                                </TouchableOpacity>
                            </View>
                        )
                    }
                    navigation={navigation}
                />

                {error && <ErrorMessage message={error} dismissable />}

                <View style={{ marginTop: 16, paddingHorizontal: 5 }}>
                    {connectionsLoading ? (
                        <View style={styles.connectionsLoadingContainer}>
                            <LoadingIndicator />
                        </View>
                    ) : (
                        <View>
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
                                        selectedIndex={this.getFilterButtonIndex()}
                                        buttons={this.getFilterOptions().map(
                                            (option) => {
                                                const isSelected =
                                                    this.state.filter ===
                                                    option.key;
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
                                            }
                                        )}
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

                            {this.getFilteredConnections().length > 0 ? (
                                <FlatList
                                    data={this.getFilteredConnections()}
                                    extraData={this.state.refreshTick}
                                    renderItem={this.renderConnection}
                                    keyExtractor={(item) => item.id}
                                    showsVerticalScrollIndicator={false}
                                    ItemSeparatorComponent={() => (
                                        <Divider
                                            style={[
                                                {
                                                    marginBottom: 10,
                                                    backgroundColor:
                                                        themeColor('separator')
                                                }
                                            ]}
                                        />
                                    )}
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
                            ) : connections.length > 0 ? (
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
                            ) : (
                                this.renderEmptyState()
                            )}
                        </View>
                    )}
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    connectionsLoadingContainer: {
        paddingVertical: 40,
        justifyContent: 'center',
        alignItems: 'center'
    },
    searchInput: {
        fontFamily: 'Roboto-Regular',
        borderRadius: 16
    },
    connectionsList: {
        paddingBottom: 10,
        height: '100%'
    },
    connectionCard: {
        borderRadius: 12,
        paddingHorizontal: 5,
        paddingVertical: 5,
        marginBottom: 4
    },
    connectionHeader: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'flex-start'
    },
    connectionInfo: {
        flex: 1,
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12
    },
    filterButtonText: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        textAlign: 'center'
    },
    connectionName: {
        fontSize: 16,
        fontFamily: 'Roboto-Regular',
        fontWeight: '600',
        flex: 1,
        marginRight: 8
    },
    budgetSection: {
        marginTop: 8
    },
    budgetLabel: {
        fontSize: 13,
        fontFamily: 'Roboto-Regular',
        marginBottom: 6
    },
    budgetBarContainer: {
        position: 'relative',
        marginBottom: 8,
        height: 8
    },
    budgetBarBackground: {
        position: 'absolute',
        top: 0,
        left: 0,
        height: 8,
        borderRadius: 4,
        width: '100%'
    },
    budgetBarProgress: {
        position: 'absolute',
        top: 0,
        left: 0,
        height: 8
    },
    budgetDetails: {
        flexDirection: 'row',
        justifyContent: 'space-between'
    },
    budgetDetailText: {
        fontSize: 14,
        fontFamily: 'Roboto-Regular'
    },
    emptyState: {
        justifyContent: 'center',
        alignItems: 'center',
        paddingHorizontal: 30,
        paddingVertical: 48
    },
    emptyStateSubtitle: {
        textAlign: 'center',
        fontSize: 14,
        fontFamily: 'Roboto-Regular',
        lineHeight: 20
    },
    emptyStateHint: {
        textAlign: 'center',
        fontSize: 14,
        fontFamily: 'Roboto-Regular',
        lineHeight: 20,
        marginTop: 24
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
