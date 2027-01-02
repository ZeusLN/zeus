import * as React from 'react';
import {
    Alert,
    FlatList,
    ScrollView,
    TouchableOpacity,
    View
} from 'react-native';
import { ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../../../components/Button';
import Header from '../../../../components/Header';
import Text from '../../../../components/Text';
import TextInput from '../../../../components/TextInput';
import Screen from '../../../../components/Screen';
import Switch from '../../../../components/Switch';
import { Row } from '../../../../components/layout/Row';
import {
    SuccessMessage,
    WarningMessage,
    ErrorMessage
} from '../../../../components/SuccessErrorMessage';
import LoadingIndicator from '../../../../components/LoadingIndicator';
import ValidationUtils from '../../../../utils/ValidationUtils';

import SettingsStore, {
    DEFAULT_NEUTRINO_PEERS_MAINNET,
    DEFAULT_NEUTRINO_PEERS_TESTNET
} from '../../../../stores/SettingsStore';
import {
    dontAllowOtherPeersKey,
    getDontAllowOtherPeers
} from '../../../../utils/NeutrinoPeerModeUtils';

import {
    bitcoinP2pPort,
    optimizeNeutrinoPeers,
    pingPeer,
    NEUTRINO_PING_THRESHOLD_MS
} from '../../../../utils/NeutrinoPeersUtils';
import { localeString } from '../../../../utils/LocaleUtils';
import { restartNeeded } from '../../../../utils/RestartUtils';
import { themeColor } from '../../../../utils/ThemeUtils';

import Stopwatch from '../../../../assets/images/SVG/Stopwatch.svg';

interface NeutrinoPeersProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface NeutrinoPeersState {
    dontAllowOtherPeers: boolean | undefined;
    neutrinoPeers: Array<string>;
    addPeer: string;
    pingTime: number;
    pingTimeout: boolean;
    pingUnreachable: boolean;
    pingHost: string;
    loading: boolean;
}

@inject('SettingsStore')
@observer
export default class NeutrinoPeers extends React.Component<
    NeutrinoPeersProps,
    NeutrinoPeersState
> {
    constructor(props: NeutrinoPeersProps) {
        super(props);

        const { SettingsStore } = this.props;
        const { settings, embeddedLndNetwork } = SettingsStore;

        this.state = {
            dontAllowOtherPeers: getDontAllowOtherPeers(
                settings,
                embeddedLndNetwork === 'Testnet'
            ),
            neutrinoPeers:
                embeddedLndNetwork === 'Testnet'
                    ? settings.neutrinoPeersTestnet
                    : settings.neutrinoPeersMainnet,
            addPeer: '',
            pingTime: 0,
            pingTimeout: false,
            pingUnreachable: false,
            pingHost: '',
            loading: false
        };
    }

    // Set synchronously, so a second tap before the re-render that disables
    // the button cannot start another run
    private optimizing = false;

    remove = (arrOriginal: Array<string>, elementToRemove: any) => {
        return arrOriginal.filter(function (el) {
            return el !== elementToRemove;
        });
    };

    render() {
        const { navigation, SettingsStore } = this.props;
        const {
            dontAllowOtherPeers,
            neutrinoPeers,
            addPeer,
            pingTime,
            pingTimeout,
            pingUnreachable,
            pingHost,
            loading
        } = this.state;
        const { updateSettings, embeddedLndNetwork }: any = SettingsStore;
        const isTestnetNetwork = embeddedLndNetwork === 'Testnet';

        const p2pPort = bitcoinP2pPort(embeddedLndNetwork === 'Testnet');

        const mainnetPeersChanged =
            embeddedLndNetwork === 'Mainnet' &&
            JSON.stringify(neutrinoPeers) !==
                JSON.stringify(DEFAULT_NEUTRINO_PEERS_MAINNET);

        const testnetPeersChanged =
            embeddedLndNetwork === 'Testnet' &&
            JSON.stringify(neutrinoPeers) !==
                JSON.stringify(DEFAULT_NEUTRINO_PEERS_TESTNET);

        const pingTimeMsg = `${pingHost}: ${pingTime}ms`;

        const newPeer = addPeer.trim();
        const isPeerValid = ValidationUtils.validateNeutrinoPeer(newPeer);
        const peerError = !newPeer
            ? ''
            : !isPeerValid
            ? localeString(
                  'views.Settings.EmbeddedNode.NeutrinoPeers.invalidPeer'
              )
            : (neutrinoPeers || []).some(
                  (peer) => peer.toLowerCase() === newPeer.toLowerCase()
              )
            ? localeString(
                  'views.Settings.EmbeddedNode.NeutrinoPeers.peerExists'
              )
            : '';
        const canAddPeer = !!newPeer && !peerError;

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: localeString(
                                'views.Settings.EmbeddedNode.NeutrinoPeers.title'
                            ),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        rightComponent={
                            loading ? (
                                <View>
                                    <LoadingIndicator size={30} />
                                </View>
                            ) : undefined
                        }
                        navigation={navigation}
                    />
                    <View style={{ flex: 1 }}>
                        {!pingTimeout &&
                            !pingUnreachable &&
                            !loading &&
                            pingHost &&
                            pingTime <= 200 && (
                                <SuccessMessage
                                    message={pingTimeMsg}
                                    dismissable
                                />
                            )}
                        {!pingTimeout &&
                            !pingUnreachable &&
                            !loading &&
                            pingHost &&
                            pingTime < NEUTRINO_PING_THRESHOLD_MS &&
                            pingTime > 200 && (
                                <WarningMessage
                                    message={pingTimeMsg}
                                    dismissable
                                />
                            )}
                        {!pingTimeout &&
                            !pingUnreachable &&
                            !loading &&
                            pingHost &&
                            pingTime >= NEUTRINO_PING_THRESHOLD_MS && (
                                <ErrorMessage
                                    message={pingTimeMsg}
                                    dismissable
                                />
                            )}
                        {!loading && pingHost && !!pingTimeout && (
                            <ErrorMessage
                                message={`${pingHost}: ${localeString(
                                    'views.Settings.EmbeddedNode.NeutrinoPeers.timedOut'
                                )}`}
                                dismissable
                            />
                        )}
                        {!loading && pingHost && !!pingUnreachable && (
                            <ErrorMessage
                                message={`${pingHost}: ${localeString(
                                    'views.Settings.EmbeddedNode.NeutrinoPeers.unreachable'
                                )}`}
                                dismissable
                            />
                        )}
                        <ScrollView style={{ margin: 5 }}>
                            <>
                                <View
                                    style={{
                                        margin: 10
                                    }}
                                >
                                    <Text
                                        style={{
                                            color: themeColor('secondaryText')
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.NeutrinoPeers.noteRestartHint'
                                        )}
                                    </Text>
                                </View>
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
                                            'views.Settings.EmbeddedNode.NeutrinoPeers.dontAllowOtherPeers'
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
                                            disabled={loading}
                                            value={dontAllowOtherPeers ?? false}
                                            onValueChange={async () => {
                                                this.setState({
                                                    dontAllowOtherPeers:
                                                        !dontAllowOtherPeers
                                                });
                                                await updateSettings({
                                                    [dontAllowOtherPeersKey(
                                                        isTestnetNetwork
                                                    )]: !dontAllowOtherPeers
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
                                            color: themeColor('secondaryText')
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.NeutrinoPeers.dontAllowOtherPeers.subtitle'
                                        )}
                                    </Text>
                                </View>
                            </>
                            <View style={{ margin: 5 }}>
                                <Text>
                                    {localeString(
                                        'views.Settings.EmbeddedNode.Peers.addPeer'
                                    )}
                                </Text>
                                <Row align="flex-end">
                                    <TextInput
                                        placeholder="btcd.lnolymp.us"
                                        error={!!peerError}
                                        textColor={
                                            peerError
                                                ? themeColor('error')
                                                : themeColor('text')
                                        }
                                        onChangeText={(text: string) =>
                                            this.setState({ addPeer: text })
                                        }
                                        value={addPeer}
                                        style={{ flex: 1 }}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        keyboardType="url"
                                    />
                                    <Row>
                                        <View
                                            style={{
                                                left: 10,
                                                width: 50,
                                                height: 60
                                            }}
                                        >
                                            <TouchableOpacity
                                                disabled={
                                                    loading || !isPeerValid
                                                }
                                                onPress={async () => {
                                                    // A peer already in the list
                                                    // can still be pinged
                                                    if (!isPeerValid) return;
                                                    try {
                                                        this.setState({
                                                            pingTime: 0,
                                                            pingTimeout: false,
                                                            pingUnreachable:
                                                                false,
                                                            pingHost: newPeer,
                                                            loading: true
                                                        });

                                                        const result =
                                                            await pingPeer(
                                                                newPeer,
                                                                undefined,
                                                                p2pPort
                                                            );
                                                        if (result.reachable) {
                                                            this.setState({
                                                                pingTime:
                                                                    result.ms,
                                                                loading: false
                                                            });
                                                        } else {
                                                            this.setState({
                                                                pingUnreachable:
                                                                    true,
                                                                loading: false
                                                            });
                                                        }
                                                    } catch (e) {
                                                        this.setState({
                                                            pingTimeout: true,
                                                            loading: false
                                                        });
                                                    }
                                                }}
                                            >
                                                <Stopwatch
                                                    fill={
                                                        isPeerValid
                                                            ? themeColor('text')
                                                            : themeColor(
                                                                  'secondaryText'
                                                              )
                                                    }
                                                    width="35"
                                                    height="35"
                                                />
                                            </TouchableOpacity>
                                        </View>

                                        <View style={{ width: 60, height: 60 }}>
                                            <Button
                                                icon={{
                                                    name: 'plus',
                                                    type: 'font-awesome',
                                                    size: 25,
                                                    color: !canAddPeer
                                                        ? themeColor(
                                                              'secondaryText'
                                                          )
                                                        : themeColor('text')
                                                }}
                                                iconOnly
                                                disabled={
                                                    loading || !canAddPeer
                                                }
                                                onPress={async () => {
                                                    if (!canAddPeer) return;
                                                    const newNeutrinoPeers = [
                                                        ...neutrinoPeers,
                                                        newPeer
                                                    ];
                                                    this.setState({
                                                        neutrinoPeers:
                                                            newNeutrinoPeers,
                                                        addPeer: ''
                                                    });
                                                    if (
                                                        embeddedLndNetwork ===
                                                        'Mainnet'
                                                    ) {
                                                        await updateSettings({
                                                            neutrinoPeersMainnet:
                                                                newNeutrinoPeers
                                                        });
                                                    } else if (
                                                        embeddedLndNetwork ===
                                                        'Testnet'
                                                    ) {
                                                        await updateSettings({
                                                            neutrinoPeersTestnet:
                                                                newNeutrinoPeers
                                                        });
                                                    }

                                                    restartNeeded();
                                                }}
                                            />
                                        </View>
                                    </Row>
                                </Row>
                                {!!peerError && (
                                    <View
                                        accessibilityRole="alert"
                                        accessibilityLiveRegion="polite"
                                        style={{
                                            marginTop: 8,
                                            marginBottom: 20
                                        }}
                                    >
                                        <Text
                                            style={{
                                                color: themeColor('error'),
                                                fontSize: 14
                                            }}
                                        >
                                            {peerError}
                                        </Text>
                                    </View>
                                )}
                                <Text>
                                    {localeString(
                                        'views.Settings.EmbeddedNode.Peers.peersList'
                                    )}
                                </Text>
                                {neutrinoPeers && neutrinoPeers.length > 0 ? (
                                    <FlatList
                                        data={neutrinoPeers}
                                        renderItem={({ item }: any) => (
                                            <Row align="flex-end">
                                                <TextInput
                                                    value={item}
                                                    style={{ flex: 1 }}
                                                    autoCapitalize="none"
                                                    locked
                                                />

                                                <Row>
                                                    <View
                                                        style={{
                                                            left: 10,
                                                            width: 50,
                                                            height: 60
                                                        }}
                                                    >
                                                        <TouchableOpacity
                                                            disabled={loading}
                                                            onPress={async () => {
                                                                try {
                                                                    this.setState(
                                                                        {
                                                                            pingTime: 0,
                                                                            pingTimeout:
                                                                                false,
                                                                            pingUnreachable:
                                                                                false,
                                                                            pingHost:
                                                                                item,
                                                                            loading:
                                                                                true
                                                                        }
                                                                    );

                                                                    const result =
                                                                        await pingPeer(
                                                                            item,
                                                                            undefined,
                                                                            p2pPort
                                                                        );
                                                                    if (
                                                                        result.reachable
                                                                    ) {
                                                                        this.setState(
                                                                            {
                                                                                pingTime:
                                                                                    result.ms,
                                                                                loading:
                                                                                    false
                                                                            }
                                                                        );
                                                                    } else {
                                                                        this.setState(
                                                                            {
                                                                                pingUnreachable:
                                                                                    true,
                                                                                loading:
                                                                                    false
                                                                            }
                                                                        );
                                                                    }
                                                                } catch (e) {
                                                                    this.setState(
                                                                        {
                                                                            pingTimeout:
                                                                                true,
                                                                            loading:
                                                                                false
                                                                        }
                                                                    );
                                                                }
                                                            }}
                                                        >
                                                            <Stopwatch
                                                                fill={themeColor(
                                                                    'text'
                                                                )}
                                                                width="35"
                                                                height="35"
                                                            />
                                                        </TouchableOpacity>
                                                    </View>
                                                    <View
                                                        style={{
                                                            alignSelf:
                                                                'flex-end',
                                                            width: 60,
                                                            height: 60
                                                        }}
                                                    >
                                                        <Button
                                                            icon={{
                                                                name: 'minus',
                                                                type: 'font-awesome',
                                                                size: 25,
                                                                color: themeColor(
                                                                    'text'
                                                                )
                                                            }}
                                                            iconOnly
                                                            disabled={loading}
                                                            onPress={async () => {
                                                                const newNeutrinoPeers =
                                                                    this.remove(
                                                                        neutrinoPeers,
                                                                        item
                                                                    );
                                                                this.setState({
                                                                    neutrinoPeers:
                                                                        newNeutrinoPeers
                                                                });
                                                                if (
                                                                    embeddedLndNetwork ===
                                                                    'Mainnet'
                                                                ) {
                                                                    await updateSettings(
                                                                        {
                                                                            neutrinoPeersMainnet:
                                                                                newNeutrinoPeers
                                                                        }
                                                                    );
                                                                } else if (
                                                                    embeddedLndNetwork ===
                                                                    'Testnet'
                                                                ) {
                                                                    await updateSettings(
                                                                        {
                                                                            neutrinoPeersTestnet:
                                                                                newNeutrinoPeers
                                                                        }
                                                                    );
                                                                }

                                                                restartNeeded();
                                                            }}
                                                        />
                                                    </View>
                                                </Row>
                                            </Row>
                                        )}
                                        keyExtractor={(
                                            item: any,
                                            index: number
                                        ) => `${item.txid}-${index}`}
                                        onEndReachedThreshold={50}
                                        scrollEnabled={false}
                                    />
                                ) : (
                                    <Text
                                        style={{
                                            color: themeColor('secondaryText'),
                                            marginTop: 15
                                        }}
                                    >{`${localeString(
                                        'general.noneSelected'
                                    )}. ${localeString(
                                        'general.zeusDefaults'
                                    ).replace('Zeus', 'ZEUS')}.`}</Text>
                                )}
                            </View>
                        </ScrollView>
                    </View>
                    <View style={{ marginBottom: 10, marginTop: 10 }}>
                        <Button
                            title={localeString(
                                'views.Settings.EmbeddedNode.NeutrinoPeers.optimize'
                            )}
                            disabled={loading}
                            onPress={async () => {
                                if (this.optimizing) return;
                                // Optimizing tests the peers over clearnet,
                                // outside embedded Tor
                                if (SettingsStore.settings?.embeddedTor) {
                                    Alert.alert(
                                        localeString(
                                            'views.Settings.EmbeddedNode.NeutrinoPeers.optimize'
                                        ),
                                        localeString(
                                            'views.Settings.EmbeddedNode.NeutrinoPeers.optimizeTor'
                                        )
                                    );
                                    return;
                                }
                                this.optimizing = true;
                                const isTestnet =
                                    embeddedLndNetwork === 'Testnet';
                                const peersOf = (settings: any) =>
                                    (isTestnet
                                        ? settings?.neutrinoPeersTestnet
                                        : settings?.neutrinoPeersMainnet) || [];
                                // lnd.conf depends on the set of peers and
                                // on the flag, not on the peers' order
                                const configOf = (settings: any) =>
                                    JSON.stringify([
                                        [...peersOf(settings)].sort(),
                                        getDontAllowOtherPeers(
                                            settings,
                                            isTestnet
                                        )
                                    ]);
                                this.setState({
                                    loading: true
                                });
                                let changed = false;
                                try {
                                    const { getSettings } = SettingsStore;
                                    const before = configOf(
                                        await getSettings()
                                    );
                                    await optimizeNeutrinoPeers(
                                        isTestnet,
                                        undefined,
                                        true
                                    );
                                    const settings = await getSettings();
                                    const after = peersOf(settings);
                                    changed = before !== configOf(settings);
                                    // Optimize also sets dontAllowOtherPeers
                                    this.setState({
                                        neutrinoPeers: after,
                                        dontAllowOtherPeers:
                                            getDontAllowOtherPeers(
                                                settings,
                                                isTestnet
                                            )
                                    });
                                } catch (e) {
                                    console.log(
                                        'Neutrino peer optimize failed',
                                        e
                                    );
                                } finally {
                                    this.optimizing = false;
                                    this.setState({ loading: false });
                                }

                                // LND only reads its peers at startup
                                if (changed) restartNeeded();
                            }}
                            tertiary
                        />
                    </View>
                    {(dontAllowOtherPeers ||
                        mainnetPeersChanged ||
                        testnetPeersChanged) && (
                        <View style={{ marginBottom: 10, marginTop: 10 }}>
                            <Button
                                title={localeString('general.reset')}
                                disabled={loading}
                                onPress={async () => {
                                    if (embeddedLndNetwork === 'Mainnet') {
                                        this.setState({
                                            neutrinoPeers:
                                                DEFAULT_NEUTRINO_PEERS_MAINNET,
                                            dontAllowOtherPeers: false
                                        });
                                        await updateSettings({
                                            neutrinoPeersMainnet:
                                                DEFAULT_NEUTRINO_PEERS_MAINNET,
                                            [dontAllowOtherPeersKey(false)]:
                                                false
                                        });
                                    }

                                    if (embeddedLndNetwork === 'Testnet') {
                                        this.setState({
                                            neutrinoPeers:
                                                DEFAULT_NEUTRINO_PEERS_TESTNET,
                                            dontAllowOtherPeers: false
                                        });
                                        await updateSettings({
                                            neutrinoPeersTestnet:
                                                DEFAULT_NEUTRINO_PEERS_TESTNET,
                                            [dontAllowOtherPeersKey(true)]:
                                                false
                                        });
                                    }

                                    restartNeeded();
                                }}
                            />
                        </View>
                    )}
                </View>
            </Screen>
        );
    }
}
