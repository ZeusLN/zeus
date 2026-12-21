import * as React from 'react';
import {
    StyleSheet,
    ScrollView,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import { Icon } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import Amount from './../../components/Amount';
import Header from '../../components/Header';
import KeyValue from './../../components/KeyValue';
import Screen from './../../components/Screen';
import Button from '../../components/Button';
import { resolveSecurityCueColor } from '../../components/SecurityStrengthIndicator';

import Utxo from './../../models/Utxo';
import BackendUtils from './../../utils/BackendUtils';
import { localeString } from './../../utils/LocaleUtils';
import {
    buildP2mrUpgradeTxParams,
    getUtxoProtectionStatus
} from '../../utils/P2mrUpgradeUtils';
import { isTripwireEffectiveActive } from '../../utils/QuantumTripwireUtils';
import { themeColor } from './../../utils/ThemeUtils';
import UrlUtils from './../../utils/UrlUtils';
import NodeInfoStore from './../../stores/NodeInfoStore';
import SettingsStore from './../../stores/SettingsStore';
import storage from '../../storage';

interface UTXOProps {
    navigation: NativeStackNavigationProp<any, any>;
    NodeInfoStore: NodeInfoStore;
    SettingsStore?: SettingsStore;
    route: Route<'UTXO', { utxo: Utxo; onLabelUpdate?: () => void }>;
}

interface UTXOState {
    storedLabel: string;
    upgrading: boolean;
    upgradeError: string | null;
}

@inject('NodeInfoStore', 'SettingsStore')
@observer
export default class UTXO extends React.Component<UTXOProps, UTXOState> {
    state: UTXOState = {
        storedLabel: '',
        upgrading: false,
        upgradeError: null
    };

    async componentDidMount() {
        const { navigation } = this.props;
        const { utxo } = this.props.route?.params;
        const key = utxo.getOutpoint;

        const updateStoredLabel = async () => {
            const storedLabel = await storage.getItem(key!);
            this.setState({ storedLabel: storedLabel || '' });
        };

        navigation.addListener('focus', updateStoredLabel);
        await updateStoredLabel();
    }

    private handleUpgradeCoin = async () => {
        const { navigation, route, SettingsStore } = this.props;
        const utxo = route.params?.utxo;
        if (!utxo?.getOutpoint) return;

        const pqSettings = SettingsStore?.settings?.postQuantum;
        const tripwireActive = isTripwireEffectiveActive(pqSettings);

        this.setState({ upgrading: true, upgradeError: null });
        try {
            const txParams = await buildP2mrUpgradeTxParams({
                outpoints: [utxo.getOutpoint],
                amountSats: Number(utxo.getAmount) || 0,
                configuredAddressType: pqSettings?.addressType,
                tripwireActive
            });
            this.setState({ upgrading: false });
            navigation.navigate('VerifyOnChain', txParams);
        } catch (error: any) {
            this.setState({
                upgrading: false,
                upgradeError:
                    error?.message ||
                    localeString('views.UTXOs.p2mr.upgradeError')
            });
        }
    };

    render() {
        const { NodeInfoStore, SettingsStore, navigation, route } = this.props;
        const utxo = route.params?.utxo;
        const { testnet } = NodeInfoStore;

        const {
            getOutpoint,
            address,
            confirmations,
            getConfs,
            isUnconfirmed,
            blockheight
        } = utxo;
        const amount = utxo.getAmount;
        const tx = utxo.txid || utxo.outpoint.txid_str;

        const supportsP2mr = Boolean(BackendUtils.supportsP2mr?.());
        const tripwireActive = isTripwireEffectiveActive(
            SettingsStore?.settings?.postQuantum
        );
        const protection =
            supportsP2mr && address
                ? getUtxoProtectionStatus(address, tripwireActive)
                : null;
        const protectionAccent = protection
            ? resolveSecurityCueColor(protection.tone)
            : undefined;
        const protectionBg = protection
            ? protection.isP2mr
                ? 'rgba(70, 190, 67, 0.12)'
                : tripwireActive
                ? 'rgba(225, 76, 76, 0.14)'
                : 'rgba(255, 209, 102, 0.14)'
            : undefined;
        const showUpgradeAction = Boolean(
            protection && !protection.isP2mr && getOutpoint
        );

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('general.utxo'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <View style={styles.container}>
                    <ScrollView
                        style={styles.content}
                        keyboardShouldPersistTaps="handled"
                        contentContainerStyle={styles.scrollContent}
                    >
                        <View style={styles.center}>
                            <Amount
                                sats={amount}
                                jumboText
                                toggleable
                                sensitive
                            />
                        </View>

                        {protection && (
                            <View
                                testID="utxo-p2mr-status-card"
                                style={[
                                    styles.protectionCard,
                                    {
                                        borderColor: protectionAccent,
                                        backgroundColor: protectionBg
                                    }
                                ]}
                            >
                                <View style={styles.protectionHeader}>
                                    <Icon
                                        name={protection.iconName}
                                        type="material"
                                        size={18}
                                        color={protectionAccent}
                                        containerStyle={styles.protectionIcon}
                                    />
                                    <Text
                                        style={[
                                            styles.protectionTitle,
                                            { color: protectionAccent }
                                        ]}
                                    >
                                        {protection.isP2mr
                                            ? localeString(
                                                  'views.UTXOs.p2mr.detailProtectedTitle'
                                              )
                                            : localeString(
                                                  'views.UTXOs.p2mr.detailClassicalTitle',
                                                  {
                                                      type: protection.addressTypeLabel
                                                  }
                                              )}
                                    </Text>
                                </View>
                                <Text
                                    style={[
                                        styles.protectionDesc,
                                        { color: themeColor('secondaryText') }
                                    ]}
                                >
                                    {protection.isP2mr
                                        ? localeString(
                                              'views.UTXOs.p2mr.detailProtectedDesc'
                                          )
                                        : localeString(
                                              'views.UTXOs.p2mr.detailClassicalDesc'
                                          )}
                                </Text>
                            </View>
                        )}

                        <KeyValue
                            keyValue={localeString('general.outpoint')}
                            value={getOutpoint}
                            showCopyIcon
                        />

                        {!!address && (
                            <KeyValue
                                keyValue={localeString('general.address')}
                                value={
                                    <TouchableOpacity
                                        onPress={() =>
                                            UrlUtils.goToBlockExplorerAddress(
                                                address,
                                                testnet
                                            )
                                        }
                                    >
                                        <Text
                                            style={[
                                                styles.valueWithLink,
                                                {
                                                    color: themeColor(
                                                        'highlight'
                                                    )
                                                }
                                            ]}
                                        >
                                            {address}
                                        </Text>
                                    </TouchableOpacity>
                                }
                                sensitive
                            />
                        )}

                        <KeyValue
                            keyValue={localeString(
                                'views.Transaction.transactionHash'
                            )}
                            value={
                                <TouchableOpacity
                                    onPress={() =>
                                        UrlUtils.goToBlockExplorerTXID(
                                            tx,
                                            testnet
                                        )
                                    }
                                >
                                    <Text
                                        style={[
                                            styles.valueWithLink,
                                            { color: themeColor('highlight') }
                                        ]}
                                    >
                                        {tx}
                                    </Text>
                                </TouchableOpacity>
                            }
                            sensitive
                        />

                        {confirmations != null && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Transaction.numConf'
                                )}
                                value={getConfs}
                                color={isUnconfirmed ? 'red' : 'green'}
                                sensitive
                            />
                        )}

                        {blockheight && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Transaction.blockHeight'
                                )}
                                value={blockheight}
                                sensitive
                            />
                        )}

                        {this.state.storedLabel && (
                            <KeyValue
                                keyValue={localeString('views.UTXOs.label')}
                                value={this.state.storedLabel}
                                sensitive
                                showCopyIcon
                                mempoolLink={() =>
                                    navigation.navigate('AddNotes', {
                                        noteKey: utxo.getOutpoint,
                                        context: 'label'
                                    })
                                }
                            />
                        )}
                    </ScrollView>

                    <View
                        style={[
                            styles.buttonContainer,
                            { backgroundColor: themeColor('background') }
                        ]}
                    >
                        {!!this.state.upgradeError && (
                            <Text
                                style={[
                                    styles.upgradeErrorText,
                                    { color: themeColor('warning') }
                                ]}
                            >
                                {this.state.upgradeError}
                            </Text>
                        )}
                        {showUpgradeAction && (
                            <View
                                testID="utxo-upgrade-to-p2mr-cta"
                                style={styles.upgradeButtonWrap}
                            >
                                <Button
                                    title={localeString(
                                        'views.UTXOs.p2mr.upgradeSingleCoinCta'
                                    )}
                                    disabled={this.state.upgrading}
                                    onPress={this.handleUpgradeCoin}
                                    buttonStyle={{
                                        backgroundColor: themeColor('success')
                                    }}
                                    titleStyle={{
                                        color: themeColor('buttonText')
                                    }}
                                    noUppercase
                                />
                            </View>
                        )}
                        {utxo.getOutpoint && (
                            <Button
                                title={
                                    this.state.storedLabel
                                        ? localeString(
                                              'views.UTXOs.updateLabel'
                                          )
                                        : localeString('views.UTXOs.addLabel')
                                }
                                secondary={showUpgradeAction}
                                onPress={() =>
                                    navigation.navigate('AddNotes', {
                                        noteKey: utxo.getOutpoint,
                                        context: 'label'
                                    })
                                }
                                noUppercase
                            />
                        )}
                    </View>
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        display: 'flex',
        flexDirection: 'column'
    },
    content: {
        flex: 1,
        paddingLeft: 20,
        paddingRight: 20
    },
    scrollContent: {
        paddingBottom: 20
    },
    center: {
        alignItems: 'center',
        paddingTop: 15,
        paddingBottom: 15
    },
    protectionCard: {
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        marginBottom: 14
    },
    protectionHeader: {
        flexDirection: 'row',
        alignItems: 'center',
        marginBottom: 4
    },
    protectionIcon: {
        marginRight: 8
    },
    protectionTitle: {
        fontFamily: 'Roboto-Bold',
        fontSize: 14
    },
    protectionDesc: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12.5,
        lineHeight: 18
    },
    valueWithLink: {
        paddingBottom: 5,
        fontFamily: 'Roboto-Regular'
    },
    buttonContainer: {
        paddingHorizontal: 20,
        paddingBottom: 15,
        width: '100%'
    },
    upgradeButtonWrap: {
        marginBottom: 10
    },
    upgradeErrorText: {
        fontFamily: 'Roboto-Medium',
        fontSize: 12,
        textAlign: 'center',
        marginBottom: 8
    }
});
