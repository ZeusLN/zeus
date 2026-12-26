import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import Clipboard from '@react-native-clipboard/clipboard';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Header from '../../components/Header';
import P2mrUpgradeModal from '../../components/Modals/P2mrUpgradeModal';
import QuantumTripwireBanner from '../../components/QuantumTripwireBanner';
import Screen from '../../components/Screen';
import { getChannelProtectionOptionMeta } from '../../components/Channels/ChannelProtectionSelector';

import SettingsStore from '../../stores/SettingsStore';
import UTXOsStore from '../../stores/UTXOsStore';

import BackendUtils from '../../utils/BackendUtils';
import {
    formatPqOnionMode,
    formatPqTransportMode
} from '../../utils/ChannelCryptoUtils';
import { localeString } from '../../utils/LocaleUtils';
import {
    buildP2mrUpgradeTxParams,
    resolveUpgradeTargetAddressType,
    summarizeUtxosForP2mrUpgrade
} from '../../utils/P2mrUpgradeUtils';
import {
    getEffectiveTripwireAdvised,
    getTripwireSettingsDiff,
    isTripwireEffectiveActive,
    isTripwireEnabled
} from '../../utils/QuantumTripwireUtils';
import { themeColor } from '../../utils/ThemeUtils';

import LdkNode from '../../ldknode/LdkNodeInjection';
import type {
    P2mrSpendPath,
    PqP2pConfig,
    ShrincsKeyState
} from '../../ldknode/LdkNode.d';

interface PostQuantumSettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
    UTXOsStore?: UTXOsStore;
}

interface PostQuantumSettingsState {
    p2mrSpendPath: P2mrSpendPath | null;
    shrincsPublicKey: string | null;
    shrincsKeyState: ShrincsKeyState | null;
    shrincsKeyCopied: boolean;
    pqP2pConfig: PqP2pConfig | null;
    pqMlkemPubkey: string | null;
    pqMlkemKeyCopied: boolean;
    pqGossipPubkey: string | null;
    pqGossipKeyCopied: boolean;
    upgradeModalOpen: boolean;
    upgradingCoins: boolean;
    upgradeError: string | null;
}

export function formatSpendLeafSummary(path?: P2mrSpendPath | null): string {
    if (path === 'shrincs') {
        return localeString('views.Send.p2mrSpendLeaf.shrincsTitle');
    }
    if (path === 'p521') {
        return localeString('views.Send.p2mrSpendLeaf.p521Title');
    }
    return localeString('views.Send.p2mrSpendLeaf.normalTitle');
}

@inject('SettingsStore', 'UTXOsStore')
@observer
export default class PostQuantumSettings extends React.Component<
    PostQuantumSettingsProps,
    PostQuantumSettingsState
> {
    private focusListener: any = null;
    private copyTimeouts: Array<ReturnType<typeof setTimeout>> = [];

    state: PostQuantumSettingsState = {
        p2mrSpendPath: null,
        shrincsPublicKey: null,
        shrincsKeyState: null,
        shrincsKeyCopied: false,
        pqP2pConfig: null,
        pqMlkemPubkey: null,
        pqMlkemKeyCopied: false,
        pqGossipPubkey: null,
        pqGossipKeyCopied: false,
        upgradeModalOpen: false,
        upgradingCoins: false,
        upgradeError: null
    };

    componentDidMount() {
        this.refreshState();
        this.focusListener = this.props.navigation.addListener(
            'focus',
            this.refreshState
        );
    }

    componentWillUnmount() {
        if (this.focusListener) {
            this.focusListener();
        }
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

    refreshState = async () => {
        if (this.props.SettingsStore.implementation !== 'ldk-node') return;
        if (BackendUtils.supportsP2mr?.()) {
            this.props.UTXOsStore?.getUTXOs({});
        }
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
            console.warn('LDK Node: failed to load Post-Quantum state:', e);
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

    private handleUpgradeCoins = async () => {
        const { navigation, SettingsStore, UTXOsStore } = this.props;
        const pqSettings = SettingsStore.settings?.postQuantum;
        const tripwireActive = isTripwireEffectiveActive(pqSettings);
        const summary = summarizeUtxosForP2mrUpgrade(UTXOsStore?.utxos);
        if (!summary.hasClassicalUtxos) {
            this.setState({ upgradeModalOpen: false });
            return;
        }
        this.setState({ upgradingCoins: true, upgradeError: null });
        try {
            const configured = pqSettings?.addressType;
            const targetType = resolveUpgradeTargetAddressType(
                configured,
                tripwireActive
            );
            await SettingsStore.updateSettingsGroup('postQuantum', {
                ...(configured === '0' ? { addressType: targetType } : {}),
                p2mrUpgradePromptDismissed: true
            });
            const txParams = await buildP2mrUpgradeTxParams({
                outpoints: summary.classicalOutpoints,
                amountSats: summary.classicalAmountSats,
                configuredAddressType: targetType,
                tripwireActive
            });
            this.setState({ upgradeModalOpen: false, upgradingCoins: false });
            navigation.navigate('VerifyOnChain', txParams);
        } catch (error: any) {
            this.setState({
                upgradingCoins: false,
                upgradeError:
                    error?.message ||
                    localeString('views.UTXOs.p2mr.upgradeError')
            });
        }
    };

    private handleSwitchAddressType = async () => {
        const { SettingsStore } = this.props;
        const pqSettings = SettingsStore.settings?.postQuantum;
        const targetType = resolveUpgradeTargetAddressType(
            pqSettings?.addressType,
            isTripwireEffectiveActive(pqSettings)
        );
        this.setState({ upgradingCoins: true, upgradeError: null });
        try {
            await SettingsStore.updateSettingsGroup('postQuantum', {
                addressType: targetType,
                p2mrUpgradePromptDismissed: true
            });
            this.setState({ upgradeModalOpen: false, upgradingCoins: false });
        } catch (error: any) {
            this.setState({
                upgradingCoins: false,
                upgradeError:
                    error?.message ||
                    localeString('views.UTXOs.p2mr.upgradeError')
            });
        }
    };

    render() {
        const { navigation, SettingsStore, UTXOsStore } = this.props;
        const upgradeSummary = summarizeUtxosForP2mrUpgrade(UTXOsStore?.utxos);
        const activeChannelMeta = getChannelProtectionOptionMeta(
            SettingsStore.settings?.channels?.pqChannelPolicy
        );
        const pqSettings = SettingsStore.settings?.postQuantum;
        const tripwireEnabled = isTripwireEnabled(pqSettings);
        const tripwireActive = isTripwireEffectiveActive(pqSettings);
        const tripwireDiff = getTripwireSettingsDiff({
            addressType: pqSettings?.addressType,
            p2mrSpendMode:
                this.state.p2mrSpendPath ||
                SettingsStore.settings?.payments?.p2mrSpendMode,
            pqChannelPolicy: SettingsStore.settings?.channels?.pqChannelPolicy,
            advised: getEffectiveTripwireAdvised(pqSettings)
        });
        const tripwireSubtitle = !tripwireEnabled
            ? localeString(
                  'views.Settings.PostQuantum.tripwire.subtitleDisabled'
              )
            : tripwireActive
            ? localeString('views.Settings.PostQuantum.tripwire.subtitleActive')
            : localeString(
                  'views.Settings.PostQuantum.tripwire.subtitleMonitoring'
              );

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: localeString(
                                'views.Settings.PostQuantum.title'
                            ),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        navigation={navigation}
                    />
                    <ScrollView>
                        {tripwireActive && (
                            <QuantumTripwireBanner
                                testID="post-quantum-tripwire-banner"
                                hasWeakenedSettings={
                                    tripwireDiff.hasWeakenedSettings
                                }
                                onPress={() =>
                                    navigation.navigate(
                                        'QuantumTripwireSettings'
                                    )
                                }
                            />
                        )}
                        <ListItem
                            testID="post-quantum-tripwire-row"
                            containerStyle={{
                                backgroundColor: 'transparent'
                            }}
                            onPress={() =>
                                navigation.navigate('QuantumTripwireSettings')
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
                                        'views.Settings.PostQuantum.tripwire.title'
                                    )}
                                </ListItem.Title>
                                <ListItem.Subtitle
                                    style={{
                                        color: tripwireActive
                                            ? themeColor('warning')
                                            : themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {tripwireSubtitle}
                                </ListItem.Subtitle>
                            </ListItem.Content>
                            <ListItem.Chevron
                                color={themeColor('secondaryText')}
                            />
                        </ListItem>
                        <ListItem
                            containerStyle={{
                                backgroundColor: 'transparent'
                            }}
                            onPress={() =>
                                navigation.navigate('P2mrSpendLeafSettings')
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
                                        'views.Settings.PostQuantum.spendLeafTitle'
                                    )}
                                </ListItem.Title>
                                <ListItem.Subtitle
                                    style={{
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {formatSpendLeafSummary(
                                        this.state.p2mrSpendPath ||
                                            SettingsStore.settings?.payments
                                                ?.p2mrSpendMode
                                    )}
                                </ListItem.Subtitle>
                            </ListItem.Content>
                            <ListItem.Chevron
                                color={themeColor('secondaryText')}
                            />
                        </ListItem>

                        <ListItem
                            containerStyle={{
                                backgroundColor: 'transparent'
                            }}
                            onPress={() =>
                                navigation.navigate('ChannelsSettings')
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
                                        'views.Channels.protection.title'
                                    )}
                                </ListItem.Title>
                                <ListItem.Subtitle
                                    style={{
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {`${localeString(
                                        activeChannelMeta.titleKey
                                    )}: ${localeString(
                                        activeChannelMeta.shortKey
                                    )}`}
                                </ListItem.Subtitle>
                            </ListItem.Content>
                            <ListItem.Chevron
                                color={themeColor('secondaryText')}
                            />
                        </ListItem>

                        <ListItem
                            testID="post-quantum-p2mr-upgrade-row"
                            containerStyle={{
                                backgroundColor: 'transparent'
                            }}
                            onPress={() =>
                                this.setState({
                                    upgradeModalOpen: true,
                                    upgradeError: null
                                })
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
                                        'views.UTXOs.p2mr.settingsRowTitle'
                                    )}
                                </ListItem.Title>
                                <ListItem.Subtitle
                                    style={{
                                        color: upgradeSummary.hasClassicalUtxos
                                            ? tripwireActive
                                                ? themeColor('warning')
                                                : themeColor('highlight')
                                            : upgradeSummary.totalCount > 0
                                            ? themeColor('success')
                                            : themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {upgradeSummary.hasClassicalUtxos
                                        ? upgradeSummary.classicalCount === 1
                                            ? localeString(
                                                  'views.UTXOs.p2mr.settingsRowSingle'
                                              )
                                            : localeString(
                                                  'views.UTXOs.p2mr.settingsRowPlural',
                                                  {
                                                      count: upgradeSummary.classicalCount
                                                  }
                                              )
                                        : upgradeSummary.totalCount > 0
                                        ? localeString(
                                              'views.UTXOs.p2mr.settingsRowAllProtected'
                                          )
                                        : localeString(
                                              'views.UTXOs.p2mr.settingsRowCheck'
                                          )}
                                </ListItem.Subtitle>
                            </ListItem.Content>
                            <ListItem.Chevron
                                color={themeColor('secondaryText')}
                            />
                        </ListItem>

                        {this.state.shrincsKeyState && (
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={this.refreshState}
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
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {this.formatShrincsKeyState(
                                            this.state.shrincsKeyState
                                        )}
                                    </ListItem.Subtitle>
                                </ListItem.Content>
                            </ListItem>
                        )}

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
                                            color: themeColor('secondaryText'),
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
                                                {localeString(
                                                    'views.Settings.EmbeddedNode.pq.transportPolicy'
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
                                                {formatPqTransportMode(
                                                    this.state.pqP2pConfig
                                                        .transportMode
                                                )}
                                            </ListItem.Subtitle>
                                        </ListItem.Content>
                                    </ListItem>
                                    <ListItem
                                        containerStyle={{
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
                                                {localeString(
                                                    'views.Settings.EmbeddedNode.pq.onionPolicy'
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
                                                {formatPqOnionMode(
                                                    this.state.pqP2pConfig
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
                                            color: themeColor('secondaryText'),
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
                                            color: themeColor('secondaryText'),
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
                    </ScrollView>
                </View>
                <P2mrUpgradeModal
                    isOpen={this.state.upgradeModalOpen}
                    summary={upgradeSummary}
                    configuredAddressType={pqSettings?.addressType}
                    tripwireActive={tripwireActive}
                    loading={this.state.upgradingCoins}
                    errorMessage={this.state.upgradeError}
                    onUpgradeCoins={this.handleUpgradeCoins}
                    onSwitchAddressType={this.handleSwitchAddressType}
                    onReviewCoins={() => {
                        this.setState({
                            upgradeModalOpen: false,
                            upgradeError: null
                        });
                        navigation.navigate('CoinControl', {
                            account: 'default'
                        });
                    }}
                    onDismiss={() =>
                        this.setState({
                            upgradeModalOpen: false,
                            upgradeError: null
                        })
                    }
                />
            </Screen>
        );
    }
}
