import * as React from 'react';
import {
    Text,
    View,
    FlatList,
    StyleSheet,
    TouchableOpacity,
    RefreshControl
} from 'react-native';
import { observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { SearchBar, Icon, Divider } from '@rneui/themed';

import Button from '../../../components/Button';
import Header from '../../../components/Header';
import LoadingIndicator from '../../../components/LoadingIndicator';
import Screen from '../../../components/Screen';

import BackendUtils from '../../../utils/BackendUtils';

import { localeString } from '../../../utils/LocaleUtils';
import { placeholderColor, themeColor } from '../../../utils/ThemeUtils';
import Base64Utils from '../../../utils/Base64Utils';
import {
    normalizeWatchtower,
    requireWatchtowerResult,
    watchtowerErrorMessage,
    watchtowerStatusLabel,
    WatchtowerStatus
} from '../../../utils/WatchtowerUtils';

import Add from '../../../assets/images/SVG/Add.svg';
interface WatchtowersProps {
    navigation: NativeStackNavigationProp<any, any>;
}

export interface Watchtower {
    pubkey: string;
    addresses?: string[];
    active_session_candidate?: boolean;
    num_sessions?: number;
    session_info?: any[];
}

interface WatchtowerListResponse {
    towers?: Watchtower[];
}

interface WatchtowersState {
    loading: boolean;
    loaded: boolean;
    watchtowers: Watchtower[];
    searchQuery: string;
    refreshing: boolean;
    error: string;
}

export const watchtowerStatusColor = (status: WatchtowerStatus) =>
    status === 'active'
        ? themeColor('highlight')
        : status === 'mixed'
        ? themeColor('bitcoin')
        : themeColor('secondaryText');

@observer
export default class Watchtowers extends React.Component<
    WatchtowersProps,
    WatchtowersState
> {
    state = {
        loading: true,
        loaded: false,
        watchtowers: [] as Watchtower[],
        searchQuery: '',
        refreshing: false,
        error: ''
    };

    private focusListener?: () => void;
    private blurListener?: () => void;
    // Only the most recent request may update the screen
    private requestId = 0;
    private unmounted = false;
    // React Navigation also emits focus on mount, which the mount load
    // already covers. Reload on focus only after the screen was left.
    private hasBlurred = false;

    componentDidMount() {
        // Subscribe before the first load so the listeners exist before
        // any unmount
        this.blurListener = this.props.navigation.addListener('blur', () => {
            this.hasBlurred = true;
        });
        this.focusListener = this.props.navigation.addListener('focus', () => {
            if (this.hasBlurred) this.loadWatchtowers();
        });
        this.loadWatchtowers();
    }

    componentWillUnmount() {
        this.unmounted = true;
        this.requestId++;
        this.focusListener?.();
        this.blurListener?.();
        this.focusListener = undefined;
        this.blurListener = undefined;
    }

    private isCurrent = (requestId: number) =>
        !this.unmounted && requestId === this.requestId;

    loadWatchtowers = async (refreshing = false) => {
        const requestId = ++this.requestId;
        // Keep a previous error until this request settles, so a retry
        // does not flash the empty state
        this.setState({ loading: true, refreshing });

        try {
            const response: WatchtowerListResponse = requireWatchtowerResult(
                await BackendUtils.listWatchtowers()
            );
            if (!this.isCurrent(requestId)) return;
            this.setState({
                watchtowers: Array.isArray(response?.towers)
                    ? response.towers
                    : [],
                loading: false,
                loaded: true,
                refreshing: false,
                error: ''
            });
        } catch (error: any) {
            if (!this.isCurrent(requestId)) return;
            this.setState({
                watchtowers: [],
                loading: false,
                loaded: true,
                refreshing: false,
                error: watchtowerErrorMessage(error)
            });
        }
    };

    onRefresh = () => this.loadWatchtowers(true);

    handleSearch = (text: string) => {
        this.setState({ searchQuery: text });
    };

    getFilteredWatchtowers = () => {
        const { watchtowers, searchQuery } = this.state;
        if (!searchQuery) return watchtowers;

        const query = searchQuery.toLowerCase();
        return watchtowers.filter((watchtower) => {
            const pubkeyHex = Base64Utils.base64ToHex(watchtower.pubkey);
            const pubkeyMatch = pubkeyHex.toLowerCase().includes(query);
            const addressMatch = normalizeWatchtower(watchtower).addresses.some(
                (address) => address.toLowerCase().includes(query)
            );

            return pubkeyMatch || addressMatch;
        });
    };

    renderItem = ({ item }: { item: Watchtower }) => {
        const { addresses, status } = normalizeWatchtower(item);
        return (
            <TouchableOpacity
                style={styles.watchtowerItem}
                onPress={() => {
                    this.props.navigation.navigate('WatchtowerDetails', {
                        watchtower: {
                            pubkey: item.pubkey,
                            addresses: item.addresses,
                            active_session_candidate:
                                item.active_session_candidate,
                            num_sessions: item.num_sessions,
                            session_info: item.session_info
                        }
                    });
                }}
                disabled={this.state.loading}
            >
                <View style={styles.watchtowerContainer}>
                    <Icon
                        name="radio-tower"
                        type="material-design"
                        size={30}
                        color={watchtowerStatusColor(status)}
                        containerStyle={styles.watchtowerIcon}
                    />
                    <View style={styles.watchtowerInfo}>
                        <Text
                            style={[
                                styles.watchtowerPubkey,
                                { color: themeColor('text') }
                            ]}
                            numberOfLines={1}
                            ellipsizeMode="middle"
                        >
                            {Base64Utils.base64ToHex(item.pubkey)}
                        </Text>
                        {addresses.length > 0 && (
                            <Text
                                style={[
                                    styles.watchtowerAddress,
                                    { color: themeColor('secondaryText') }
                                ]}
                                numberOfLines={1}
                                ellipsizeMode="tail"
                            >
                                {addresses[0]}
                            </Text>
                        )}
                        <Text
                            style={[
                                styles.watchtowerStatus,
                                { color: themeColor('secondaryText') }
                            ]}
                            numberOfLines={1}
                        >
                            {watchtowerStatusLabel(status)}
                        </Text>
                    </View>
                </View>
            </TouchableOpacity>
        );
    };

    renderEmptyState = () => {
        const { searchQuery, loaded, error, watchtowers } = this.state;

        // Nothing to say until the first response arrives
        if (!loaded) {
            return (
                <View style={styles.emptyContainer}>
                    <LoadingIndicator />
                </View>
            );
        }

        if (error) {
            return (
                <View style={styles.emptyContainer}>
                    <Icon
                        name="radio-tower"
                        type="material-design"
                        size={50}
                        color={themeColor('error')}
                        containerStyle={styles.emptyIcon}
                    />
                    <Text
                        style={[
                            styles.emptyText,
                            { color: themeColor('error') }
                        ]}
                    >
                        {error}
                    </Text>
                    <View style={styles.retryButton}>
                        <Button
                            title={localeString('general.retry')}
                            onPress={() => this.loadWatchtowers()}
                            disabled={this.state.loading}
                            secondary
                        />
                    </View>
                </View>
            );
        }

        return (
            <View style={styles.emptyContainer}>
                <Icon
                    name="radio-tower"
                    type="material-design"
                    size={50}
                    color={themeColor('secondaryText')}
                    containerStyle={styles.emptyIcon}
                />
                <Text
                    style={[
                        styles.emptyText,
                        { color: themeColor('secondaryText') }
                    ]}
                >
                    {searchQuery.length > 0 && watchtowers.length > 0
                        ? localeString(
                              'views.Tools.watchtowers.noWatchtowersSearch'
                          )
                        : localeString('views.Tools.watchtowers.noWatchtowers')}
                </Text>
            </View>
        );
    };

    renderSearchBar = () => {
        const { searchQuery, watchtowers, error } = this.state;
        if (error || watchtowers.length === 0) return null;

        return (
            <SearchBar
                placeholder={localeString('general.search')}
                // @ts-ignore:next-line
                onChangeText={this.handleSearch}
                value={searchQuery}
                inputStyle={{
                    color: themeColor('text'),
                    fontFamily: 'Roboto-Regular'
                }}
                placeholderTextColor={placeholderColor()}
                containerStyle={{
                    backgroundColor: 'transparent',
                    borderTopWidth: 0,
                    borderBottomWidth: 0,
                    paddingHorizontal: 0,
                    marginBottom: 10
                }}
                inputContainerStyle={{
                    borderRadius: 15,
                    backgroundColor: themeColor('secondary')
                }}
                // @ts-ignore:next-line
                searchIcon={{
                    importantForAccessibility: 'no-hide-descendants',
                    accessibilityElementsHidden: true
                }}
            />
        );
    };

    render() {
        const { navigation } = this.props;
        const { loading, loaded, refreshing, error } = this.state;
        const filteredWatchtowers = this.getFilteredWatchtowers();
        const AddButton = () => (
            <TouchableOpacity
                onPress={() => navigation.navigate('AddWatchtower')}
                accessibilityLabel={localeString('general.add')}
            >
                <Add
                    fill={themeColor('text')}
                    width="30"
                    height="30"
                    style={{
                        alignSelf: 'center',
                        marginLeft: 8
                    }}
                />
            </TouchableOpacity>
        );

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Tools.watchtowers'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        loading && loaded && !refreshing ? (
                            <View style={{ marginRight: 8 }}>
                                <LoadingIndicator size={24} />
                            </View>
                        ) : !loading && loaded && !error ? (
                            <AddButton />
                        ) : undefined
                    }
                    navigation={navigation}
                />
                <View style={styles.container}>
                    {this.renderSearchBar()}
                    {/* Stays mounted in every state so pull-to-refresh
                        is always available */}
                    <FlatList
                        data={filteredWatchtowers}
                        renderItem={this.renderItem}
                        keyExtractor={(item) =>
                            Base64Utils.base64ToHex(item.pubkey)
                        }
                        ListEmptyComponent={this.renderEmptyState()}
                        contentContainerStyle={styles.listContent}
                        showsVerticalScrollIndicator={false}
                        refreshControl={
                            <RefreshControl
                                refreshing={refreshing}
                                onRefresh={this.onRefresh}
                                tintColor={themeColor('text')}
                                colors={[themeColor('highlight')]}
                            />
                        }
                        ItemSeparatorComponent={() => (
                            <Divider
                                style={[
                                    styles.divider,
                                    {
                                        backgroundColor: themeColor('border')
                                    }
                                ]}
                            />
                        )}
                    />
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    container: {
        padding: 10,
        flex: 1
    },
    listContent: {
        flexGrow: 1
    },
    emptyContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        minHeight: 300
    },
    emptyIcon: {
        marginBottom: 16,
        opacity: 0.6
    },
    emptyText: {
        fontSize: 16,
        textAlign: 'center'
    },
    retryButton: {
        marginTop: 20,
        alignSelf: 'stretch'
    },
    watchtowerItem: {
        flexDirection: 'row',
        paddingVertical: 16,
        paddingHorizontal: 5,
        justifyContent: 'space-between',
        alignItems: 'center'
    },
    watchtowerContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        flex: 1,
        height: '100%',
        gap: 4
    },
    watchtowerIcon: {
        marginRight: 8
    },
    watchtowerInfo: {
        flex: 1,
        flexDirection: 'column',
        justifyContent: 'center'
    },
    watchtowerPubkey: {
        fontSize: 16,
        fontWeight: '500'
    },
    watchtowerAddress: {
        fontSize: 14
    },
    watchtowerStatus: {
        fontSize: 13,
        marginTop: 2
    },
    divider: {
        marginHorizontal: 1
    }
});
