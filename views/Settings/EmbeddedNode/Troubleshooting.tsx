import * as React from 'react';
import { NativeModules, ScrollView, Text, View } from 'react-native';
import { ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../../components/Button';
import Header from '../../../components/Header';
import LoadingIndicator from '../../../components/LoadingIndicator';
import Screen from '../../../components/Screen';
import Switch from '../../../components/Switch';

import SettingsStore from '../../../stores/SettingsStore';

import { deleteNeutrinoFiles } from '../../../utils/LndMobileUtils';
import { localeString } from '../../../utils/LocaleUtils';
import { restartNeeded } from '../../../utils/RestartUtils';
import { sleep } from '../../../utils/SleepUtils';
import { themeColor } from '../../../utils/ThemeUtils';
import UrlUtils from '../../../utils/UrlUtils';

import { resetMissionControl } from '../../../lndmobile';
import LdkNode from '../../../ldknode/LdkNodeInjection';

interface EmbeddedNodeTroubleshootingProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface EmbeddedNodeTroubleshootingState {
    // LND state
    expressGraphSync: boolean | undefined;
    resetExpressGraphSyncOnStartup: boolean | undefined;
    compactDb: boolean | undefined;
    resetMissionControlLoading: boolean;
    resetMissionControlSuccess: boolean;
    resetMissionControlError: string | null;
    deleteNeutrinoLoading: boolean;
    deleteNeutrinoSuccess: boolean;
    deleteNeutrinoError: string | null;
    // LDK Node state
    syncWalletsLoading: boolean;
    syncWalletsSuccess: boolean;
    syncWalletsError: string | null;
    resetGraphLoading: boolean;
    resetGraphSuccess: boolean;
    resetGraphError: string | null;
    resetGraphResult: string | null;
}

@inject('SettingsStore')
@observer
export default class EmbeddedNodeTroubleshooting extends React.Component<
    EmbeddedNodeTroubleshootingProps,
    EmbeddedNodeTroubleshootingState
> {
    private resetMissionControlTimer?: ReturnType<typeof setTimeout>;

    state = {
        expressGraphSync:
            this.props.SettingsStore.settings.expressGraphSync ?? false,
        resetExpressGraphSyncOnStartup:
            this.props.SettingsStore.settings.resetExpressGraphSyncOnStartup ??
            false,
        compactDb: this.props.SettingsStore.settings.compactDb ?? false,
        resetMissionControlLoading: false,
        resetMissionControlSuccess: false,
        resetMissionControlError: null,
        deleteNeutrinoLoading: false,
        deleteNeutrinoSuccess: false,
        deleteNeutrinoError: null,
        syncWalletsLoading: false,
        syncWalletsSuccess: false,
        syncWalletsError: null,
        resetGraphLoading: false,
        resetGraphSuccess: false,
        resetGraphError: null,
        resetGraphResult: null
    };

    componentWillUnmount() {
        clearTimeout(this.resetMissionControlTimer);
    }

    render() {
        const { navigation, SettingsStore } = this.props;
        const {
            expressGraphSync,
            resetExpressGraphSyncOnStartup,
            compactDb,
            resetMissionControlLoading,
            resetMissionControlSuccess,
            resetMissionControlError,
            deleteNeutrinoLoading,
            deleteNeutrinoSuccess,
            deleteNeutrinoError,
            syncWalletsLoading,
            syncWalletsSuccess,
            syncWalletsError,
            resetGraphLoading,
            resetGraphSuccess,
            resetGraphError,
            resetGraphResult
        } = this.state;
        const {
            updateSettings,
            embeddedLndNetwork,
            lndDir,
            isSqlite,
            implementation
        }: any = SettingsStore;

        const isEmbeddedLnd = implementation === 'embedded-lnd';
        const isLdkNode = implementation === 'ldk-node';

        // Most of what this screen offers is also written up, with the
        // surrounding context, in the FAQ for the wallet in use.
        const faqUrl = UrlUtils.getLocalWalletFaqUrl(implementation);

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: localeString(
                                'views.Settings.EmbeddedNode.Troubleshooting.title'
                            ),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        rightComponent={
                            resetMissionControlLoading ||
                            deleteNeutrinoLoading ||
                            syncWalletsLoading ||
                            resetGraphLoading ? (
                                <View>
                                    <LoadingIndicator size={30} />
                                </View>
                            ) : undefined
                        }
                        navigation={navigation}
                    />
                    <ScrollView>
                        {faqUrl && (
                            <View style={{ marginTop: 20, marginBottom: 5 }}>
                                <Button
                                    title={localeString(
                                        'views.Settings.EmbeddedNode.Troubleshooting.faq'
                                    )}
                                    onPress={() => UrlUtils.goToUrl(faqUrl)}
                                    icon={{
                                        name: 'life-buoy',
                                        type: 'feather',
                                        size: 25
                                    }}
                                    secondary
                                />
                            </View>
                        )}
                        {isEmbeddedLnd && (
                            <>
                                <>
                                    <View style={{ marginTop: 20 }}>
                                        <Button
                                            title={
                                                resetMissionControlLoading
                                                    ? localeString(
                                                          'general.loading'
                                                      )
                                                    : resetMissionControlSuccess
                                                    ? localeString(
                                                          'general.success'
                                                      )
                                                    : localeString(
                                                          'views.Settings.EmbeddedNode.resetMissionControl'
                                                      )
                                            }
                                            disabled={
                                                resetMissionControlLoading
                                            }
                                            onPress={async () => {
                                                clearTimeout(
                                                    this
                                                        .resetMissionControlTimer
                                                );
                                                this.setState({
                                                    resetMissionControlLoading:
                                                        true,
                                                    resetMissionControlSuccess:
                                                        false,
                                                    resetMissionControlError:
                                                        null
                                                });
                                                try {
                                                    await resetMissionControl();
                                                    this.setState({
                                                        resetMissionControlLoading:
                                                            false,
                                                        resetMissionControlSuccess:
                                                            true
                                                    });

                                                    this.resetMissionControlTimer =
                                                        setTimeout(() => {
                                                            this.setState({
                                                                resetMissionControlSuccess:
                                                                    false
                                                            });
                                                        }, 5000);
                                                } catch (e: any) {
                                                    console.log(
                                                        'Error on resetMissionControl:',
                                                        e
                                                    );
                                                    this.setState({
                                                        resetMissionControlLoading:
                                                            false,
                                                        resetMissionControlError:
                                                            e?.message ||
                                                            localeString(
                                                                'general.error'
                                                            )
                                                    });
                                                }
                                            }}
                                        />
                                    </View>
                                    {resetMissionControlError && (
                                        <View
                                            style={{
                                                margin: 10,
                                                marginTop: 10
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor('error')
                                                }}
                                            >
                                                {resetMissionControlError}
                                            </Text>
                                        </View>
                                    )}
                                    <View
                                        style={{
                                            margin: 10,
                                            marginTop: resetMissionControlError
                                                ? 5
                                                : 10
                                        }}
                                    >
                                        <Text
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.EmbeddedNode.resetMissionControl.subtitle'
                                            )}
                                        </Text>
                                    </View>
                                </>
                                <>
                                    <ListItem
                                        containerStyle={{
                                            borderBottomWidth: 0,
                                            backgroundColor: 'transparent'
                                        }}
                                    >
                                        <ListItem.Title
                                            style={{
                                                color: themeColor('text'),
                                                fontFamily: 'Roboto-Regular'
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.EmbeddedNode.resetExpressGraphSyncOnStartup'
                                            )}
                                        </ListItem.Title>
                                        <View
                                            style={{
                                                flex: 1,
                                                flexDirection: 'row',
                                                justifyContent: 'flex-end'
                                            }}
                                        >
                                            <Switch
                                                value={
                                                    resetExpressGraphSyncOnStartup
                                                }
                                                onValueChange={async () => {
                                                    this.setState({
                                                        resetExpressGraphSyncOnStartup:
                                                            !resetExpressGraphSyncOnStartup
                                                    });
                                                    await updateSettings({
                                                        resetExpressGraphSyncOnStartup:
                                                            !resetExpressGraphSyncOnStartup
                                                    });
                                                    restartNeeded();
                                                }}
                                                disabled={!expressGraphSync}
                                            />
                                        </View>
                                    </ListItem>
                                    <View
                                        style={{
                                            margin: 10
                                        }}
                                    >
                                        <Text
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.EmbeddedNode.resetExpressGraphSyncOnStartup.subtitle'
                                            )}
                                        </Text>
                                    </View>
                                </>

                                {!isSqlite && (
                                    <>
                                        <ListItem
                                            containerStyle={{
                                                borderBottomWidth: 0,
                                                backgroundColor: 'transparent'
                                            }}
                                        >
                                            <ListItem.Title
                                                style={{
                                                    color: themeColor('text'),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                            >
                                                {localeString(
                                                    'views.Settings.EmbeddedNode.compactDb'
                                                )}
                                            </ListItem.Title>
                                            <View
                                                style={{
                                                    flex: 1,
                                                    flexDirection: 'row',
                                                    justifyContent: 'flex-end'
                                                }}
                                            >
                                                <Switch
                                                    value={compactDb}
                                                    onValueChange={async () => {
                                                        this.setState({
                                                            compactDb:
                                                                !compactDb
                                                        });
                                                        await updateSettings({
                                                            compactDb:
                                                                !compactDb
                                                        });
                                                        restartNeeded();
                                                    }}
                                                />
                                            </View>
                                        </ListItem>
                                        <View
                                            style={{
                                                margin: 10
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor(
                                                        'secondaryText'
                                                    )
                                                }}
                                            >
                                                {localeString(
                                                    'views.Settings.EmbeddedNode.compactDb.subtitle'
                                                )}
                                            </Text>
                                        </View>
                                    </>
                                )}
                                <>
                                    <View style={{ marginTop: 25 }}>
                                        <Button
                                            title={
                                                deleteNeutrinoLoading
                                                    ? localeString(
                                                          'general.loading'
                                                      )
                                                    : deleteNeutrinoSuccess
                                                    ? localeString(
                                                          'general.success'
                                                      )
                                                    : localeString(
                                                          'views.Settings.EmbeddedNode.stopLndDeleteNeutrino'
                                                      )
                                            }
                                            disabled={deleteNeutrinoLoading}
                                            onPress={async () => {
                                                this.setState({
                                                    deleteNeutrinoLoading: true,
                                                    deleteNeutrinoError: null,
                                                    deleteNeutrinoSuccess: false
                                                });

                                                try {
                                                    await NativeModules.LndMobile.stopLnd();
                                                    await sleep(5000);
                                                } catch (e: any) {
                                                    if (
                                                        e?.message?.includes?.(
                                                            'closed'
                                                        )
                                                    ) {
                                                        console.log(
                                                            'yes closed'
                                                        );
                                                    } else {
                                                        console.error(
                                                            e.message
                                                        );
                                                        this.setState({
                                                            deleteNeutrinoLoading:
                                                                false,
                                                            deleteNeutrinoError:
                                                                e.message ||
                                                                localeString(
                                                                    'general.error'
                                                                )
                                                        });
                                                        return;
                                                    }
                                                }

                                                try {
                                                    await deleteNeutrinoFiles(
                                                        lndDir || 'lnd',
                                                        embeddedLndNetwork ===
                                                            'Mainnet'
                                                            ? 'mainnet'
                                                            : 'testnet',
                                                        isSqlite ?? false
                                                    );
                                                    this.setState({
                                                        deleteNeutrinoLoading:
                                                            false,
                                                        deleteNeutrinoSuccess:
                                                            true
                                                    });

                                                    setTimeout(() => {
                                                        this.setState({
                                                            deleteNeutrinoSuccess:
                                                                false
                                                        });
                                                    }, 5000);

                                                    restartNeeded();
                                                } catch (e: any) {
                                                    console.error(e.message);
                                                    this.setState({
                                                        deleteNeutrinoLoading:
                                                            false,
                                                        deleteNeutrinoError:
                                                            e.message ||
                                                            localeString(
                                                                'general.error'
                                                            )
                                                    });
                                                }
                                            }}
                                        />
                                    </View>
                                    {deleteNeutrinoError && (
                                        <View
                                            style={{
                                                margin: 10,
                                                marginTop: 10
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor('error')
                                                }}
                                            >
                                                {deleteNeutrinoError}
                                            </Text>
                                        </View>
                                    )}
                                    <View
                                        style={{
                                            margin: 10,
                                            marginTop: deleteNeutrinoError
                                                ? 5
                                                : 15
                                        }}
                                    >
                                        <Text
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.EmbeddedNode.stopLndDeleteNeutrino.subtitle'
                                            )}
                                        </Text>
                                    </View>
                                </>
                            </>
                        )}

                        {isLdkNode && (
                            <>
                                <>
                                    <View style={{ marginTop: 20 }}>
                                        <Button
                                            title={
                                                syncWalletsLoading
                                                    ? localeString(
                                                          'general.loading'
                                                      )
                                                    : syncWalletsSuccess
                                                    ? localeString(
                                                          'general.success'
                                                      )
                                                    : localeString(
                                                          'views.Settings.EmbeddedNode.syncWallets'
                                                      )
                                            }
                                            disabled={syncWalletsLoading}
                                            onPress={async () => {
                                                this.setState({
                                                    syncWalletsLoading: true,
                                                    syncWalletsSuccess: false,
                                                    syncWalletsError: null
                                                });
                                                try {
                                                    await LdkNode.node.syncWallets();
                                                    this.setState({
                                                        syncWalletsLoading:
                                                            false,
                                                        syncWalletsSuccess: true
                                                    });
                                                    setTimeout(() => {
                                                        this.setState({
                                                            syncWalletsSuccess:
                                                                false
                                                        });
                                                    }, 5000);
                                                } catch (e: any) {
                                                    console.error(
                                                        'Error on syncWallets:',
                                                        e
                                                    );
                                                    this.setState({
                                                        syncWalletsLoading:
                                                            false,
                                                        syncWalletsError:
                                                            e.message ||
                                                            localeString(
                                                                'general.error'
                                                            )
                                                    });
                                                }
                                            }}
                                        />
                                    </View>
                                    {syncWalletsError && (
                                        <View
                                            style={{
                                                margin: 10,
                                                marginTop: 10
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor('error')
                                                }}
                                            >
                                                {syncWalletsError}
                                            </Text>
                                        </View>
                                    )}
                                    <View
                                        style={{
                                            margin: 10,
                                            marginTop: syncWalletsError ? 5 : 15
                                        }}
                                    >
                                        <Text
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.EmbeddedNode.syncWallets.subtitle'
                                            )}
                                        </Text>
                                    </View>
                                </>
                                <>
                                    <View style={{ marginTop: 25 }}>
                                        <Button
                                            title={
                                                resetGraphLoading
                                                    ? localeString(
                                                          'general.loading'
                                                      )
                                                    : resetGraphSuccess
                                                    ? localeString(
                                                          'general.success'
                                                      )
                                                    : localeString(
                                                          'views.Settings.EmbeddedNode.resetNetworkGraph'
                                                      )
                                            }
                                            disabled={resetGraphLoading}
                                            onPress={async () => {
                                                this.setState({
                                                    resetGraphLoading: true,
                                                    resetGraphSuccess: false,
                                                    resetGraphError: null,
                                                    resetGraphResult: null
                                                });
                                                try {
                                                    await LdkNode.node.resetNetworkGraph();
                                                    await LdkNode.node.updateRgsSnapshot();
                                                    const graphInfo =
                                                        await LdkNode.node.networkGraphInfo();
                                                    this.setState({
                                                        resetGraphLoading:
                                                            false,
                                                        resetGraphSuccess: true,
                                                        resetGraphResult:
                                                            localeString(
                                                                'views.Settings.EmbeddedNode.Troubleshooting.graphInfo',
                                                                {
                                                                    channels:
                                                                        graphInfo.channelCount,
                                                                    nodes: graphInfo.nodeCount
                                                                }
                                                            )
                                                    });
                                                    setTimeout(() => {
                                                        this.setState({
                                                            resetGraphSuccess:
                                                                false,
                                                            resetGraphResult:
                                                                null
                                                        });
                                                    }, 10000);
                                                } catch (e: any) {
                                                    console.error(
                                                        'Error on resetNetworkGraph:',
                                                        e
                                                    );
                                                    this.setState({
                                                        resetGraphLoading:
                                                            false,
                                                        resetGraphError:
                                                            e.message ||
                                                            localeString(
                                                                'general.error'
                                                            )
                                                    });
                                                }
                                            }}
                                        />
                                    </View>
                                    {resetGraphError && (
                                        <View
                                            style={{
                                                margin: 10,
                                                marginTop: 10
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor('error')
                                                }}
                                            >
                                                {resetGraphError}
                                            </Text>
                                        </View>
                                    )}
                                    {resetGraphResult && (
                                        <View
                                            style={{
                                                margin: 10,
                                                marginTop: 10
                                            }}
                                        >
                                            <Text
                                                style={{
                                                    color: themeColor('success')
                                                }}
                                            >
                                                {resetGraphResult}
                                            </Text>
                                        </View>
                                    )}
                                    <View
                                        style={{
                                            margin: 10,
                                            marginTop:
                                                resetGraphError ||
                                                resetGraphResult
                                                    ? 5
                                                    : 15
                                        }}
                                    >
                                        <Text
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                )
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.EmbeddedNode.resetNetworkGraph.subtitle'
                                            )}
                                        </Text>
                                    </View>
                                </>
                            </>
                        )}
                    </ScrollView>
                </View>
            </Screen>
        );
    }
}
