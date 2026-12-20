import * as React from 'react';
import { Platform, ScrollView, Text, View } from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import Clipboard from '@react-native-clipboard/clipboard';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Header from '../../../components/Header';
import Screen from '../../../components/Screen';
import Switch from '../../../components/Switch';

import SettingsStore from '../../../stores/SettingsStore';

import { localeString } from '../../../utils/LocaleUtils';
import {
    formatPqOnionMode,
    formatPqTransportMode
} from '../../../utils/ChannelCryptoUtils';
import { themeColor } from '../../../utils/ThemeUtils';

import LdkNode from '../../../ldknode/LdkNodeInjection';
import type {
    P2mrSpendPath,
    PqP2pConfig,
    ShrincsKeyState
} from '../../../ldknode/LdkNode.d';

const PERSISTENT_LDK_KEY = 'persistentLdkNodeServicesEnabled';

interface EmbeddedNodeProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface EmbeddedNodeState {
    persistentMode: boolean;
    p2mrSpendPath: P2mrSpendPath | null;
    shrincsPublicKey: string | null;
    shrincsKeyState: ShrincsKeyState | null;
    shrincsKeyCopied: boolean;
    pqP2pConfig: PqP2pConfig | null;
    pqMlkemPubkey: string | null;
    pqMlkemKeyCopied: boolean;
    pqGossipPubkey: string | null;
    pqGossipKeyCopied: boolean;
}

@inject('SettingsStore')
@observer
export default class EmbeddedNode extends React.Component<
    EmbeddedNodeProps,
    EmbeddedNodeState
> {
    state: EmbeddedNodeState = {
        persistentMode: false,
        p2mrSpendPath: null,
        shrincsPublicKey: null,
        shrincsKeyState: null,
        shrincsKeyCopied: false,
        pqP2pConfig: null,
        pqMlkemPubkey: null,
        pqMlkemKeyCopied: false,
        pqGossipPubkey: null,
        pqGossipKeyCopied: false
    };

    private copyTimeouts: Array<ReturnType<typeof setTimeout>> = [];

    componentWillUnmount() {
        this.copyTimeouts.forEach(clearTimeout);
        this.copyTimeouts = [];
    }

    private scheduleCopiedReset = (
        field: 'shrincsKeyCopied' | 'pqMlkemKeyCopied' | 'pqGossipKeyCopied'
    ) => {
        const timer = setTimeout(() => {
            this.setState({ [field]: false } as any);
        }, 2000);
        this.copyTimeouts.push(timer);
    };

    async componentDidMount() {
        const stored = await AsyncStorage.getItem(PERSISTENT_LDK_KEY);
        if (stored === 'true') {
            this.setState({ persistentMode: true });
        }
        await this.refreshP2mrState();
    }

    refreshP2mrState = async () => {
        if (this.props.SettingsStore.implementation !== 'ldk-node') return;
        try {
            const [
                p2mrSpendPath,
                shrincsPublicKey,
                shrincsKeyState,
                pqP2pConfig,
                pqMlkemPubkey,
                pqGossipPubkey
            ] = await Promise.all([
                LdkNode.onchain.p2mrSpendPath(),
                LdkNode.onchain.shrincsPublicKey(),
                LdkNode.onchain.shrincsKeyState(),
                LdkNode.node.pqP2pConfig().catch(() => null),
                LdkNode.node.pqMlkemPubkey().catch(() => null),
                LdkNode.node.pqGossipPubkey().catch(() => null)
            ]);
            this.setState({
                p2mrSpendPath,
                shrincsPublicKey,
                shrincsKeyState,
                pqP2pConfig,
                pqMlkemPubkey,
                pqGossipPubkey
            });
        } catch (e) {
            console.warn('LDK Node: failed to load P2MR / SHRINCS state:', e);
        }
    };

    formatShrincsKeyState = (state: ShrincsKeyState | null): string => {
        if (!state) return '';
        if (state.state === 'stateful') {
            return localeString(
                'views.Settings.EmbeddedNode.p2mr.stateStateful',
                {
                    remaining: state.remaining,
                    nextCounter: state.nextCounter
                }
            );
        }
        if (state.state === 'exhausted') {
            return localeString(
                'views.Settings.EmbeddedNode.p2mr.stateExhausted'
            );
        }
        return localeString('views.Settings.EmbeddedNode.p2mr.stateStateless');
    };

    render() {
        const { navigation, SettingsStore } = this.props;
        const { embeddedLndNetwork, implementation, settings }: any =
            SettingsStore;
        const { automaticDisasterRecoveryBackup, expressGraphSync } = settings;

        const isEmbeddedLnd = implementation === 'embedded-lnd';
        const isLdkNode = implementation === 'ldk-node';

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: localeString(
                                'views.Settings.EmbeddedNode.title'
                            ),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        navigation={navigation}
                    />
                    <ScrollView>
                        {/* LDK Node: Post-Quantum (P2MR / SHRINCS) */}
                        {isLdkNode && this.state.p2mrSpendPath !== null && (
                            <>
                                <ListItem
                                    containerStyle={{
                                        borderBottomWidth: 0,
                                        backgroundColor: 'transparent'
                                    }}
                                >
                                    <ListItem.Content>
                                        <ListItem.Title
                                            style={{
                                                color: themeColor('text'),
                                                fontFamily: 'Roboto-Regular'
                                            }}
                                        >
                                            {this.state.p2mrSpendPath ===
                                                'hybrid' ||
                                            this.state.p2mrSpendPath ===
                                                'triple_bagged'
                                                ? localeString(
                                                      'views.Settings.EmbeddedNode.p2mr.hybridMode'
                                                  )
                                                : localeString(
                                                      'views.Settings.EmbeddedNode.p2mr.useShrincsSpend'
                                                  )}
                                        </ListItem.Title>
                                        <ListItem.Subtitle
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                ),
                                                fontFamily: 'Roboto-Regular'
                                            }}
                                        >
                                            {this.state.p2mrSpendPath ===
                                            'hybrid'
                                                ? localeString(
                                                      'views.Settings.EmbeddedNode.p2mr.spendPathHybrid'
                                                  )
                                                : this.state.p2mrSpendPath ===
                                                  'triple_bagged'
                                                ? localeString(
                                                      'views.Settings.EmbeddedNode.p2mr.spendPathTripleBagged'
                                                  )
                                                : this.state.p2mrSpendPath ===
                                                  'shrincs'
                                                ? localeString(
                                                      'views.Settings.EmbeddedNode.p2mr.spendPathShrincs'
                                                  )
                                                : this.state.p2mrSpendPath ===
                                                  'p521'
                                                ? localeString(
                                                      'views.Settings.EmbeddedNode.p2mr.spendPathP521'
                                                  )
                                                : localeString(
                                                      'views.Settings.EmbeddedNode.p2mr.spendPathEcc'
                                                  )}
                                        </ListItem.Subtitle>
                                    </ListItem.Content>
                                    {(this.state.p2mrSpendPath === 'shrincs' ||
                                        this.state.p2mrSpendPath === 'ecc') && (
                                        <Switch
                                            value={
                                                this.state.p2mrSpendPath ===
                                                'shrincs'
                                            }
                                            onValueChange={async (
                                                useShrincs: boolean
                                            ) => {
                                                const previous =
                                                    this.state.p2mrSpendPath;
                                                const nextPath: P2mrSpendPath =
                                                    useShrincs
                                                        ? 'shrincs'
                                                        : 'ecc';
                                                this.setState({
                                                    p2mrSpendPath: nextPath
                                                });
                                                try {
                                                    await LdkNode.onchain.setP2mrSpendPath(
                                                        nextPath
                                                    );
                                                    await this.refreshP2mrState();
                                                } catch (e) {
                                                    console.error(
                                                        'Failed to switch P2MR spend path:',
                                                        e
                                                    );
                                                    this.setState({
                                                        p2mrSpendPath: previous
                                                    });
                                                }
                                            }}
                                        />
                                    )}
                                </ListItem>
                                <ListItem
                                    containerStyle={{
                                        backgroundColor: 'transparent'
                                    }}
                                    onPress={this.refreshP2mrState}
                                >
                                    <ListItem.Content>
                                        <ListItem.Title
                                            style={{
                                                color: themeColor('text'),
                                                fontFamily: 'Roboto-Regular'
                                            }}
                                        >
                                            {localeString(
                                                'views.Settings.EmbeddedNode.p2mr.counterState'
                                            )}
                                        </ListItem.Title>
                                        <ListItem.Subtitle
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                ),
                                                fontFamily: 'Roboto-Regular'
                                            }}
                                        >
                                            {this.formatShrincsKeyState(
                                                this.state.shrincsKeyState
                                            )}
                                        </ListItem.Subtitle>
                                    </ListItem.Content>
                                </ListItem>
                                {this.state.shrincsPublicKey && (
                                    <ListItem
                                        containerStyle={{
                                            backgroundColor: 'transparent'
                                        }}
                                        onPress={() => {
                                            if (this.state.shrincsPublicKey) {
                                                Clipboard.setString(
                                                    this.state.shrincsPublicKey
                                                );
                                                this.setState({
                                                    shrincsKeyCopied: true
                                                });
                                                this.scheduleCopiedReset(
                                                    'shrincsKeyCopied'
                                                );
                                            }
                                        }}
                                    >
                                        <ListItem.Content>
                                            <ListItem.Title
                                                style={{
                                                    color: themeColor('text'),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                            >
                                                {this.state.shrincsKeyCopied
                                                    ? localeString(
                                                          'components.CopyButton.copied'
                                                      )
                                                    : localeString(
                                                          'views.Settings.EmbeddedNode.p2mr.publicKey'
                                                      )}
                                            </ListItem.Title>
                                            <ListItem.Subtitle
                                                style={{
                                                    color: themeColor(
                                                        'secondaryText'
                                                    ),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                                numberOfLines={1}
                                                ellipsizeMode="middle"
                                            >
                                                {this.state.shrincsPublicKey}
                                            </ListItem.Subtitle>
                                        </ListItem.Content>
                                        <Icon
                                            name="content-copy"
                                            size={18}
                                            color={themeColor('secondaryText')}
                                        />
                                    </ListItem>
                                )}
                                {this.state.pqP2pConfig &&
                                    (this.state.pqP2pConfig.transportMode !==
                                        'classical_only' ||
                                        this.state.pqP2pConfig.onionMode !==
                                            'classical_only') && (
                                        <>
                                            <ListItem
                                                containerStyle={{
                                                    backgroundColor:
                                                        'transparent'
                                                }}
                                            >
                                                <ListItem.Content>
                                                    <ListItem.Title
                                                        style={{
                                                            color: themeColor(
                                                                'text'
                                                            ),
                                                            fontFamily:
                                                                'Roboto-Regular'
                                                        }}
                                                    >
                                                        {localeString(
                                                            'views.Settings.EmbeddedNode.pq.transportPolicy'
                                                        )}
                                                    </ListItem.Title>
                                                    <ListItem.Subtitle
                                                        style={{
                                                            color: themeColor(
                                                                'secondaryText'
                                                            ),
                                                            fontFamily:
                                                                'Roboto-Regular'
                                                        }}
                                                    >
                                                        {formatPqTransportMode(
                                                            this.state
                                                                .pqP2pConfig
                                                                .transportMode
                                                        )}
                                                    </ListItem.Subtitle>
                                                </ListItem.Content>
                                            </ListItem>
                                            <ListItem
                                                containerStyle={{
                                                    backgroundColor:
                                                        'transparent'
                                                }}
                                            >
                                                <ListItem.Content>
                                                    <ListItem.Title
                                                        style={{
                                                            color: themeColor(
                                                                'text'
                                                            ),
                                                            fontFamily:
                                                                'Roboto-Regular'
                                                        }}
                                                    >
                                                        {localeString(
                                                            'views.Settings.EmbeddedNode.pq.onionPolicy'
                                                        )}
                                                    </ListItem.Title>
                                                    <ListItem.Subtitle
                                                        style={{
                                                            color: themeColor(
                                                                'secondaryText'
                                                            ),
                                                            fontFamily:
                                                                'Roboto-Regular'
                                                        }}
                                                    >
                                                        {formatPqOnionMode(
                                                            this.state
                                                                .pqP2pConfig
                                                                .onionMode
                                                        )}
                                                    </ListItem.Subtitle>
                                                </ListItem.Content>
                                            </ListItem>
                                        </>
                                    )}
                                {this.state.pqMlkemPubkey && (
                                    <ListItem
                                        containerStyle={{
                                            backgroundColor: 'transparent'
                                        }}
                                        onPress={() => {
                                            if (this.state.pqMlkemPubkey) {
                                                Clipboard.setString(
                                                    this.state.pqMlkemPubkey
                                                );
                                                this.setState({
                                                    pqMlkemKeyCopied: true
                                                });
                                                this.scheduleCopiedReset(
                                                    'pqMlkemKeyCopied'
                                                );
                                            }
                                        }}
                                    >
                                        <ListItem.Content>
                                            <ListItem.Title
                                                style={{
                                                    color: themeColor('text'),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                            >
                                                {this.state.pqMlkemKeyCopied
                                                    ? localeString(
                                                          'components.CopyButton.copied'
                                                      )
                                                    : localeString(
                                                          'views.Settings.EmbeddedNode.pq.mlkemPubkey'
                                                      )}
                                            </ListItem.Title>
                                            <ListItem.Subtitle
                                                style={{
                                                    color: themeColor(
                                                        'secondaryText'
                                                    ),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                                numberOfLines={1}
                                                ellipsizeMode="middle"
                                            >
                                                {this.state.pqMlkemPubkey}
                                            </ListItem.Subtitle>
                                        </ListItem.Content>
                                        <Icon
                                            name="content-copy"
                                            size={18}
                                            color={themeColor('secondaryText')}
                                        />
                                    </ListItem>
                                )}
                                {this.state.pqGossipPubkey && (
                                    <ListItem
                                        containerStyle={{
                                            backgroundColor: 'transparent'
                                        }}
                                        onPress={() => {
                                            if (this.state.pqGossipPubkey) {
                                                Clipboard.setString(
                                                    this.state.pqGossipPubkey
                                                );
                                                this.setState({
                                                    pqGossipKeyCopied: true
                                                });
                                                this.scheduleCopiedReset(
                                                    'pqGossipKeyCopied'
                                                );
                                            }
                                        }}
                                    >
                                        <ListItem.Content>
                                            <ListItem.Title
                                                style={{
                                                    color: themeColor('text'),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                            >
                                                {this.state.pqGossipKeyCopied
                                                    ? localeString(
                                                          'components.CopyButton.copied'
                                                      )
                                                    : localeString(
                                                          'views.Settings.EmbeddedNode.pq.gossipPubkey'
                                                      )}
                                            </ListItem.Title>
                                            <ListItem.Subtitle
                                                style={{
                                                    color: themeColor(
                                                        'secondaryText'
                                                    ),
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                                numberOfLines={1}
                                                ellipsizeMode="middle"
                                            >
                                                {this.state.pqGossipPubkey}
                                            </ListItem.Subtitle>
                                        </ListItem.Content>
                                        <Icon
                                            name="content-copy"
                                            size={18}
                                            color={themeColor('secondaryText')}
                                        />
                                    </ListItem>
                                )}
                            </>
                        )}

                        {/* LDK Node: Esplora Server */}
                        {isLdkNode && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate('EsploraServer')
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.EsploraServer.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* LDK Node: VSS Server */}
                        {isLdkNode && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() => navigation.navigate('VssServer')}
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.VssServer.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* LDK Node: RGS Settings */}
                        {isLdkNode && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate('RapidGossipSync')
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.RapidGossipSync.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* LDK Node: Pathfinding Scorer */}
                        {isLdkNode && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate('PathfindingScorer')
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.PathfindingScorer.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Embedded LND: Disaster Recovery */}
                        {isEmbeddedLnd && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate('DisasterRecovery')
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.DisasterRecovery.title'
                                        )}
                                    </ListItem.Title>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.DisasterRecovery.automaticBackups'
                                        )}
                                        :{' '}
                                        {automaticDisasterRecoveryBackup
                                            ? localeString('general.enabled')
                                            : localeString('general.disabled')}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Embedded LND: Express Graph Sync (Mainnet only) */}
                        {isEmbeddedLnd && embeddedLndNetwork === 'Mainnet' && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate('ExpressGraphSync')
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.ExpressGraphSync.title'
                                        )}
                                    </ListItem.Title>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {expressGraphSync
                                            ? localeString('general.enabled')
                                            : localeString('general.disabled')}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Embedded LND: Peers */}
                        {isEmbeddedLnd && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() => navigation.navigate('Peers')}
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'general.peers'
                                        )[0].toUpperCase() +
                                            localeString('general.peers').slice(
                                                1
                                            )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Embedded LND: LND Logs */}
                        {isEmbeddedLnd && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() => navigation.navigate('LNDLogs')}
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.LNDLogs.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Embedded LDK: LDK Logs */}
                        {isLdkNode && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() => navigation.navigate('LDKLogs')}
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.LDKLogs.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Embedded LND: Advanced */}
                        {isEmbeddedLnd && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate(
                                        'EmbeddedNodeSettingsAdvanced'
                                    )
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString('general.advanced')}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Channel tools (LDK Node) */}
                        {isLdkNode && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() => navigation.navigate('Chantools')}
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.Chantools.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}

                        {/* Persistent Mode (LDK Node, Android only) */}
                        {isLdkNode && Platform.OS === 'android' && (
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
                                            'views.Settings.EmbeddedNode.persistentModeLdk'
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
                                            value={this.state.persistentMode}
                                            onValueChange={async () => {
                                                const previousValue =
                                                    this.state.persistentMode;
                                                const newValue = !previousValue;
                                                this.setState({
                                                    persistentMode: newValue
                                                });
                                                await AsyncStorage.setItem(
                                                    PERSISTENT_LDK_KEY,
                                                    newValue.toString()
                                                );
                                                try {
                                                    await LdkNode.node.setPersistentMode(
                                                        newValue
                                                    );
                                                } catch (e) {
                                                    console.error(
                                                        'Failed to toggle LDK persistent mode:',
                                                        e
                                                    );
                                                    this.setState({
                                                        persistentMode:
                                                            previousValue
                                                    });
                                                    await AsyncStorage.setItem(
                                                        PERSISTENT_LDK_KEY,
                                                        previousValue.toString()
                                                    );
                                                }
                                            }}
                                        />
                                    </View>
                                </ListItem>
                                <View style={{ margin: 10 }}>
                                    <Text
                                        style={{
                                            color: themeColor('secondaryText')
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.persistentModeLdk.subtitle'
                                        )}
                                    </Text>
                                </View>
                            </>
                        )}

                        {/* Troubleshooting */}
                        {(isEmbeddedLnd || isLdkNode) && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate(
                                        'EmbeddedNodeTroubleshooting'
                                    )
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.EmbeddedNode.Troubleshooting.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}
                    </ScrollView>
                </View>
            </Screen>
        );
    }
}
