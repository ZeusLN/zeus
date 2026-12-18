import React from 'react';
import {
    Text,
    View,
    StyleSheet,
    ScrollView,
    RefreshControl
} from 'react-native';
import { observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';

import Button from '../../../components/Button';
import Header from '../../../components/Header';
import KeyValue from '../../../components/KeyValue';
import LoadingIndicator from '../../../components/LoadingIndicator';
import Screen from '../../../components/Screen';
import { ErrorMessage } from '../../../components/SuccessErrorMessage';

import { confirmAction } from '../../../utils/ActionUtils';
import BackendUtils from '../../../utils/BackendUtils';
import { localeString } from '../../../utils/LocaleUtils';
import { themeColor } from '../../../utils/ThemeUtils';
import Base64Utils from '../../../utils/Base64Utils';
import {
    canDeactivateWatchtower,
    canReactivateWatchtower,
    normalizeWatchtower,
    requireWatchtowerResult,
    watchtowerErrorMessage,
    watchtowerStatusLabel,
    WatchtowerStatus
} from '../../../utils/WatchtowerUtils';
import { Watchtower } from './WatchtowerList';

interface WatchtowerDetailsProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: RouteProp<
        {
            WatchtowerDetails: {
                watchtower: Watchtower;
            };
        },
        'WatchtowerDetails'
    >;
}

interface WatchtowerDetailsState {
    loading: boolean;
    refreshing: boolean;
    // Activate, Deactivate or Delete is running
    actionPending: boolean;
    error: string | null;
    watchtowerInfo: Watchtower | null;
}

const statusColor = (status: WatchtowerStatus) =>
    status === 'active'
        ? themeColor('success')
        : status === 'mixed'
        ? themeColor('bitcoin')
        : themeColor('error');

@observer
export default class WatchtowerDetails extends React.Component<
    WatchtowerDetailsProps,
    WatchtowerDetailsState
> {
    state: WatchtowerDetailsState = {
        loading: false,
        refreshing: false,
        actionPending: false,
        error: null,
        watchtowerInfo: null
    };

    private unmounted = false;
    // Only the most recent load may update the screen
    private requestId = 0;

    componentDidMount() {
        this.loadWatchtowerInfo();
    }

    componentWillUnmount() {
        this.unmounted = true;
    }

    // The fresh getWatchtowerInfo response when available, else the tower
    // passed from the list. Display and actions both read from this.
    getDisplayData = (): Watchtower =>
        this.state.watchtowerInfo || this.props.route.params.watchtower;

    private isCurrent = (requestId: number) =>
        !this.unmounted && requestId === this.requestId;

    loadWatchtowerInfo = async (refreshing = false) => {
        const { watchtower } = this.props.route.params;
        const requestId = ++this.requestId;
        this.setState({
            loading: !refreshing,
            refreshing,
            error: null
        });
        try {
            const info = requireWatchtowerResult(
                await BackendUtils.getWatchtowerInfo(watchtower.pubkey)
            );
            if (!this.isCurrent(requestId)) return;
            this.setState({
                watchtowerInfo: info,
                loading: false,
                refreshing: false
            });
        } catch (error: any) {
            if (!this.isCurrent(requestId)) return;
            this.setState({
                loading: false,
                refreshing: false,
                error: watchtowerErrorMessage(error)
            });
        }
    };

    onRefresh = () => {
        // A refresh would show details from before the action finished
        if (this.state.actionPending) return;
        this.loadWatchtowerInfo(true);
    };

    runAction = async (action: () => Promise<any> | any) => {
        this.setState({ actionPending: true, error: null });
        try {
            requireWatchtowerResult(await action());
            if (this.unmounted) return;
            // The user may have moved on while the request ran
            if (this.props.navigation.isFocused()) {
                this.props.navigation.goBack();
                return;
            }
            this.setState({ actionPending: false });
            this.loadWatchtowerInfo();
        } catch (error: any) {
            if (this.unmounted) return;
            this.setState({
                actionPending: false,
                error: watchtowerErrorMessage(error)
            });
        }
    };

    deactivateWatchtower = () => {
        const { watchtower } = this.props.route.params;

        confirmAction(
            localeString('general.deactivate'),
            localeString('views.Tools.watchtowers.deactivate.confirm'),
            {
                text: localeString('general.deactivate'),
                onPress: () =>
                    this.runAction(() =>
                        BackendUtils.deactivateWatchtower(watchtower.pubkey)
                    )
            },
            {
                text: localeString('general.cancel'),
                onPress: () => void 0,
                isPreferred: true
            }
        );
    };

    activateWatchtower = () => {
        const { watchtower } = this.props.route.params;

        confirmAction(
            localeString('general.activate'),
            localeString('views.Tools.watchtowers.activate.confirm'),
            {
                text: localeString('general.activate'),
                onPress: () => {
                    // Read the address at confirmation time, from the data
                    // currently on screen
                    const [address] = normalizeWatchtower(
                        this.getDisplayData()
                    ).addresses;
                    if (!address) return;
                    return this.runAction(() =>
                        BackendUtils.addWatchtower({
                            pubkey: Base64Utils.base64ToHex(watchtower.pubkey),
                            address
                        })
                    );
                }
            },
            {
                text: localeString('general.cancel'),
                onPress: () => void 0,
                isPreferred: true
            }
        );
    };

    deleteWatchtower = () => {
        const { watchtower } = this.props.route.params;

        confirmAction(
            localeString('general.delete'),
            localeString('views.Tools.watchtowers.delete.confirm'),
            {
                text: localeString('general.delete'),
                style: 'destructive',
                onPress: () =>
                    this.runAction(() =>
                        BackendUtils.removeWatchtower(watchtower.pubkey)
                    )
            },
            {
                text: localeString('general.cancel'),
                onPress: () => void 0,
                isPreferred: true
            }
        );
    };

    render() {
        const { navigation } = this.props;
        const { loading, refreshing, actionPending, error } = this.state;
        const busy = loading || refreshing || actionPending;
        const displayData = this.getDisplayData();
        const { addresses, policies, sessionCount, status } =
            normalizeWatchtower(displayData);

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Tools.watchtowers.details'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        loading || actionPending ? (
                            <LoadingIndicator size={30} />
                        ) : undefined
                    }
                    navigation={navigation}
                />

                <View style={styles.mainContainer}>
                    {error && <ErrorMessage message={error} />}
                    <ScrollView
                        style={styles.scrollContainer}
                        contentContainerStyle={styles.scrollContent}
                        showsVerticalScrollIndicator={false}
                        refreshControl={
                            <RefreshControl
                                refreshing={refreshing}
                                onRefresh={this.onRefresh}
                                enabled={!actionPending}
                                tintColor={themeColor('text')}
                                colors={[themeColor('highlight')]}
                            />
                        }
                    >
                        <View style={styles.infoSection}>
                            <KeyValue
                                keyValue={localeString('general.status')}
                                value={watchtowerStatusLabel(status)}
                                valueIndicatorColor={statusColor(status)}
                                sensitive
                            />
                            <KeyValue
                                keyValue={localeString(
                                    'views.Settings.AddContact.pubkey'
                                )}
                                value={Base64Utils.base64ToHex(
                                    displayData.pubkey
                                )}
                                sensitive
                                showCopyIcon
                            />

                            <KeyValue
                                keyValue={localeString(
                                    'views.Tools.watchtowers.sessions'
                                )}
                                value={`${sessionCount}`}
                                color={
                                    sessionCount > 0
                                        ? themeColor('success')
                                        : themeColor('secondaryText')
                                }
                            />

                            {addresses.length > 0 ? (
                                <KeyValue
                                    keyValue={localeString(
                                        'views.Tools.watchtowers.addresses'
                                    )}
                                    value={addresses.join('\n')}
                                    sensitive
                                    showCopyIcon
                                />
                            ) : (
                                <KeyValue
                                    keyValue={localeString(
                                        'views.Tools.watchtowers.addresses'
                                    )}
                                    value={localeString(
                                        'views.Tools.watchtowers.noAddress'
                                    )}
                                    color={themeColor('secondaryText')}
                                />
                            )}
                        </View>

                        {policies.length > 0 && (
                            <View style={styles.sessionSection}>
                                <Text
                                    style={[
                                        styles.sectionTitle,
                                        { color: themeColor('text') }
                                    ]}
                                >
                                    {localeString(
                                        'views.Tools.watchtowers.sessionInfo'
                                    )}
                                </Text>
                                {policies.map((policy, index) => (
                                    <View
                                        key={`${policy.policyType}-${index}`}
                                        style={{
                                            marginBottom: 10,
                                            backgroundColor:
                                                themeColor('secondary'),
                                            padding: 16,
                                            borderRadius: 8
                                        }}
                                    >
                                        <KeyValue
                                            keyValue={localeString(
                                                'views.Tools.watchtowers.policyType'
                                            )}
                                            value={policy.policyType || 'N/A'}
                                        />
                                        <KeyValue
                                            keyValue={localeString(
                                                'views.Tools.watchtowers.activeCandidate'
                                            )}
                                            value={
                                                policy.activeSessionCandidate
                                                    ? localeString(
                                                          'general.true'
                                                      )
                                                    : localeString(
                                                          'general.false'
                                                      )
                                            }
                                            color={
                                                policy.activeSessionCandidate
                                                    ? themeColor('success')
                                                    : themeColor('error')
                                            }
                                        />
                                        <KeyValue
                                            keyValue={localeString(
                                                'views.Tools.watchtowers.numSessions'
                                            )}
                                            value={`${policy.numSessions}`}
                                        />
                                    </View>
                                ))}
                            </View>
                        )}
                    </ScrollView>

                    <View style={styles.buttonContainer}>
                        {canDeactivateWatchtower(status) && (
                            <Button
                                title={localeString('general.deactivate')}
                                onPress={this.deactivateWatchtower}
                                disabled={busy}
                                secondary
                            />
                        )}
                        {canReactivateWatchtower(status) && (
                            <Button
                                title={localeString('general.activate')}
                                onPress={this.activateWatchtower}
                                disabled={busy || addresses.length === 0}
                                secondary
                            />
                        )}

                        <Button
                            title={localeString('general.delete')}
                            onPress={this.deleteWatchtower}
                            disabled={busy}
                            buttonStyle={{
                                backgroundColor: themeColor('delete')
                            }}
                            warning
                        />
                    </View>
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    mainContainer: {
        flex: 1
    },
    scrollContainer: {
        flex: 1
    },
    scrollContent: {
        paddingLeft: 20,
        paddingRight: 20,
        paddingBottom: 20
    },
    infoSection: {
        marginBottom: 24
    },
    sessionSection: {
        marginBottom: 24
    },
    sectionTitle: {
        fontSize: 16,
        fontWeight: '400',
        marginBottom: 16,
        fontFamily: 'Roboto-Regular'
    },
    buttonContainer: {
        padding: 20,
        paddingTop: 10,
        gap: 12
    }
});
