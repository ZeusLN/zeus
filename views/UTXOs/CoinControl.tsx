import * as React from 'react';
import {
    FlatList,
    StyleSheet,
    Text,
    TouchableOpacity,
    View
} from 'react-native';
import { Button, Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import AccountFilter from './../../components/AccountFilter';
import Amount from './../../components/Amount';
import Header from '../../components/Header';
import LoadingIndicator from './../../components/LoadingIndicator';
import P2mrUpgradeModal from '../../components/Modals/P2mrUpgradeModal';
import Screen from './../../components/Screen';
import { resolveSecurityCueColor } from '../../components/SecurityStrengthIndicator';

import { localeString } from './../../utils/LocaleUtils';
import BackendUtils from './../../utils/BackendUtils';
import {
    buildP2mrUpgradeTxParams,
    getUtxoProtectionStatus,
    resolveUpgradeTargetAddressType,
    summarizeUtxosForP2mrUpgrade
} from '../../utils/P2mrUpgradeUtils';
import { isTripwireEffectiveActive } from '../../utils/QuantumTripwireUtils';
import { themeColor } from './../../utils/ThemeUtils';

import SettingsStore from '../../stores/SettingsStore';
import UTXOsStore from './../../stores/UTXOsStore';
import storage from '../../storage';

import { reaction } from 'mobx';

interface CoinControlProps {
    navigation: NativeStackNavigationProp<any, any>;
    UTXOsStore: UTXOsStore;
    SettingsStore?: SettingsStore;
    route: Route<'CoinControl', { account: string }>;
}

interface CoinControlState {
    account: string;
    utxoLabels: Record<string, string>;
    upgradeModalOpen: boolean;
    upgrading: boolean;
    upgradeError: string | null;
}

@inject('UTXOsStore', 'SettingsStore')
@observer
export default class CoinControl extends React.Component<
    CoinControlProps,
    CoinControlState
> {
    reactionDisposer: (() => void) | null = null;

    constructor(props: CoinControlProps) {
        super(props);

        const accountParam = props.route.params.account;
        const account =
            accountParam && accountParam === 'On-chain'
                ? 'default'
                : accountParam;

        this.state = {
            account: account || 'default',
            utxoLabels: {},
            upgradeModalOpen: false,
            upgrading: false,
            upgradeError: null
        };
    }

    loadUtxoLabels = async () => {
        const { UTXOsStore } = this.props;
        const { utxos } = UTXOsStore;
        const utxoLabels: Record<string, string> = {};

        for (const utxo of utxos) {
            const key = utxo.getOutpoint;
            const label = await storage.getItem(key!);
            if (label) {
                utxoLabels[key] = label;
            }
        }

        this.setState({ utxoLabels });
    };

    async componentDidMount() {
        const { UTXOsStore, navigation } = this.props;
        const { account } = this.state;
        const { getUTXOs, listAccounts } = UTXOsStore;

        getUTXOs({ account });

        if (BackendUtils.supportsAccounts()) {
            listAccounts();
        }

        this.reactionDisposer = reaction(
            () => UTXOsStore.utxos.slice(),
            async (utxos) => {
                if (utxos.length > 0) {
                    await this.loadUtxoLabels();
                }
            }
        );

        navigation.addListener('focus', async () => {
            await this.loadUtxoLabels();
        });
    }

    componentWillUnmount() {
        this.reactionDisposer?.();
    }

    private handleUpgradeAllClassical = async () => {
        const { navigation, UTXOsStore, SettingsStore } = this.props;
        const { account } = this.state;
        const pqSettings = SettingsStore?.settings?.postQuantum;
        const tripwireActive = isTripwireEffectiveActive(pqSettings);
        const summary = summarizeUtxosForP2mrUpgrade(UTXOsStore.utxos);
        if (!summary.hasClassicalUtxos) {
            this.setState({ upgradeModalOpen: false });
            return;
        }

        this.setState({ upgrading: true, upgradeError: null });
        try {
            const configured = pqSettings?.addressType;
            const targetType = resolveUpgradeTargetAddressType(
                configured,
                tripwireActive
            );
            if (SettingsStore) {
                await SettingsStore.updateSettingsGroup('postQuantum', {
                    ...(configured === '0' ? { addressType: targetType } : {}),
                    p2mrUpgradePromptDismissed: true
                });
            }
            const txParams = await buildP2mrUpgradeTxParams({
                outpoints: summary.classicalOutpoints,
                amountSats: summary.classicalAmountSats,
                configuredAddressType: targetType,
                tripwireActive,
                account
            });
            this.setState({ upgradeModalOpen: false, upgrading: false });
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

    private handleSwitchAddressType = async () => {
        const { SettingsStore } = this.props;
        const pqSettings = SettingsStore?.settings?.postQuantum;
        const targetType = resolveUpgradeTargetAddressType(
            pqSettings?.addressType,
            isTripwireEffectiveActive(pqSettings)
        );
        this.setState({ upgrading: true, upgradeError: null });
        try {
            if (SettingsStore) {
                await SettingsStore.updateSettingsGroup('postQuantum', {
                    addressType: targetType,
                    p2mrUpgradePromptDismissed: true
                });
            }
            this.setState({ upgradeModalOpen: false, upgrading: false });
        } catch (error: any) {
            this.setState({
                upgrading: false,
                upgradeError:
                    error?.message ||
                    localeString('views.UTXOs.p2mr.upgradeError')
            });
        }
    };

    renderSeparator = () => (
        <View
            style={{
                height: 0.4,
                backgroundColor: themeColor('separator')
            }}
        />
    );

    render() {
        const { navigation, UTXOsStore, SettingsStore } = this.props;
        const {
            account,
            utxoLabels,
            upgradeModalOpen,
            upgrading,
            upgradeError
        } = this.state;
        const { loading, utxos, getUTXOs, accounts } = UTXOsStore;
        const supportsP2mr = Boolean(BackendUtils.supportsP2mr?.());
        const pqSettings = SettingsStore?.settings?.postQuantum;
        const tripwireActive = isTripwireEffectiveActive(pqSettings);
        const upgradeSummary = supportsP2mr
            ? summarizeUtxosForP2mrUpgrade(utxos)
            : null;
        const bannerAccent = tripwireActive
            ? themeColor('warning')
            : themeColor('highlight');
        const bannerBg = tripwireActive
            ? 'rgba(225, 76, 76, 0.14)'
            : 'rgba(255, 209, 102, 0.14)';

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text:
                            utxos.length > 0
                                ? `${localeString('general.coins')} (${
                                      utxos.length
                                  })`
                                : localeString('general.coins'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />

                {BackendUtils.supportsAccounts() && accounts?.length > 0 && (
                    <AccountFilter
                        default={account}
                        items={accounts}
                        refresh={(account: string) => {
                            getUTXOs({ account });
                            this.setState({ account });
                        }}
                        showAll
                    />
                )}

                {!loading &&
                    supportsP2mr &&
                    upgradeSummary &&
                    utxos.length > 0 &&
                    (upgradeSummary.hasClassicalUtxos ? (
                        <TouchableOpacity
                            testID="coins-p2mr-upgrade-banner"
                            onPress={() =>
                                this.setState({
                                    upgradeModalOpen: true,
                                    upgradeError: null
                                })
                            }
                            style={[
                                styles.bannerContainer,
                                {
                                    borderColor: bannerAccent,
                                    backgroundColor: bannerBg
                                }
                            ]}
                        >
                            <Icon
                                name={tripwireActive ? 'error' : 'warning'}
                                type="material"
                                size={20}
                                color={bannerAccent}
                                containerStyle={styles.bannerIcon}
                            />
                            <View style={styles.bannerBody}>
                                <Text
                                    style={[
                                        styles.bannerTitle,
                                        { color: themeColor('text') }
                                    ]}
                                >
                                    {upgradeSummary.classicalCount === 1
                                        ? localeString(
                                              'views.UTXOs.p2mr.bannerSingleTitle'
                                          )
                                        : localeString(
                                              'views.UTXOs.p2mr.bannerPluralTitle',
                                              {
                                                  count: upgradeSummary.classicalCount
                                              }
                                          )}
                                </Text>
                                <Text
                                    style={[
                                        styles.bannerSubtitle,
                                        { color: themeColor('secondaryText') }
                                    ]}
                                >
                                    {localeString(
                                        'views.UTXOs.p2mr.bannerSubtitle'
                                    )}
                                </Text>
                            </View>
                            <Icon
                                name="chevron-right"
                                type="material"
                                size={20}
                                color={themeColor('secondaryText')}
                            />
                        </TouchableOpacity>
                    ) : (
                        <TouchableOpacity
                            testID="coins-p2mr-protected-banner"
                            onPress={() =>
                                this.setState({
                                    upgradeModalOpen: true,
                                    upgradeError: null
                                })
                            }
                            style={[
                                styles.protectedStrip,
                                {
                                    borderColor: themeColor('success'),
                                    backgroundColor: 'rgba(70, 190, 67, 0.12)'
                                }
                            ]}
                        >
                            <Icon
                                name="verified-user"
                                type="material"
                                size={17}
                                color={themeColor('success')}
                                containerStyle={styles.bannerIcon}
                            />
                            <Text
                                style={[
                                    styles.protectedText,
                                    { color: themeColor('success') }
                                ]}
                            >
                                {localeString(
                                    'views.UTXOs.p2mr.bannerAllProtected'
                                )}
                            </Text>
                        </TouchableOpacity>
                    ))}

                {loading ? (
                    <View style={{ padding: 50 }}>
                        <LoadingIndicator />
                    </View>
                ) : !!utxos && utxos.length > 0 ? (
                    <FlatList
                        data={utxos}
                        renderItem={({ item }) => {
                            const key = item.getOutpoint;
                            const message = utxoLabels[key!];
                            const subTitle = item.address;
                            const protection =
                                supportsP2mr && item.address
                                    ? getUtxoProtectionStatus(
                                          item.address,
                                          tripwireActive
                                      )
                                    : null;
                            const badgeColor = protection
                                ? resolveSecurityCueColor(protection.tone)
                                : undefined;
                            const badgeBg = protection
                                ? protection.isP2mr
                                    ? 'rgba(70, 190, 67, 0.14)'
                                    : tripwireActive
                                    ? 'rgba(225, 76, 76, 0.14)'
                                    : 'rgba(255, 209, 102, 0.14)'
                                : undefined;

                            return (
                                <ListItem
                                    containerStyle={{
                                        borderBottomWidth: 0,
                                        backgroundColor: 'transparent'
                                    }}
                                    onPress={() => {
                                        navigation.navigate('Utxo', {
                                            utxo: item
                                        });
                                    }}
                                >
                                    <ListItem.Content>
                                        <View style={styles.rowTop}>
                                            <Amount
                                                sats={item.getAmount}
                                                sensitive
                                            />
                                            {protection && (
                                                <View
                                                    style={[
                                                        styles.protectionPill,
                                                        {
                                                            backgroundColor:
                                                                badgeBg,
                                                            borderColor:
                                                                badgeColor
                                                        }
                                                    ]}
                                                >
                                                    <Icon
                                                        name={
                                                            protection.iconName
                                                        }
                                                        type="material"
                                                        size={13}
                                                        color={badgeColor}
                                                        containerStyle={
                                                            styles.pillIcon
                                                        }
                                                    />
                                                    <Text
                                                        style={[
                                                            styles.pillText,
                                                            {
                                                                color: badgeColor
                                                            }
                                                        ]}
                                                    >
                                                        {protection.isP2mr
                                                            ? localeString(
                                                                  protection.badgeLabelKey
                                                              )
                                                            : `${
                                                                  protection.addressTypeLabel
                                                              } · ${localeString(
                                                                  protection.badgeLabelKey
                                                              )}`}
                                                    </Text>
                                                </View>
                                            )}
                                        </View>
                                        <ListItem.Subtitle
                                            right
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                ),
                                                fontSize: 10
                                            }}
                                        >
                                            {subTitle}
                                        </ListItem.Subtitle>

                                        {message && (
                                            <ListItem.Subtitle
                                                right
                                                style={{
                                                    color: themeColor(
                                                        'secondaryText'
                                                    ),
                                                    fontSize: 10
                                                }}
                                            >
                                                {`${localeString(
                                                    'general.label'
                                                )}: ${message}`}
                                            </ListItem.Subtitle>
                                        )}
                                    </ListItem.Content>
                                </ListItem>
                            );
                        }}
                        keyExtractor={(_, index) => `utxo-${index}`}
                        ItemSeparatorComponent={this.renderSeparator}
                        onEndReachedThreshold={50}
                        refreshing={loading}
                        onRefresh={() => {
                            getUTXOs({ account });
                        }}
                    />
                ) : (
                    <Button
                        title={localeString('views.UTXOs.CoinControl.noUTXOs')}
                        icon={{
                            name: 'error-outline',
                            size: 25,
                            color: themeColor('text')
                        }}
                        onPress={async () => {
                            getUTXOs({ account });
                        }}
                        buttonStyle={{
                            backgroundColor: 'transparent',
                            borderRadius: 30
                        }}
                        titleStyle={{
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }}
                    />
                )}

                {supportsP2mr && upgradeSummary && (
                    <P2mrUpgradeModal
                        isOpen={upgradeModalOpen}
                        summary={upgradeSummary}
                        configuredAddressType={pqSettings?.addressType}
                        tripwireActive={tripwireActive}
                        loading={upgrading}
                        errorMessage={upgradeError}
                        onUpgradeCoins={this.handleUpgradeAllClassical}
                        onSwitchAddressType={this.handleSwitchAddressType}
                        onDismiss={() =>
                            this.setState({
                                upgradeModalOpen: false,
                                upgradeError: null
                            })
                        }
                    />
                )}
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    bannerContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        marginHorizontal: 14,
        marginVertical: 8
    },
    bannerIcon: {
        marginRight: 10
    },
    bannerBody: {
        flex: 1
    },
    bannerTitle: {
        fontFamily: 'Roboto-Bold',
        fontSize: 13,
        marginBottom: 2
    },
    bannerSubtitle: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 16
    },
    protectedStrip: {
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderRadius: 10,
        paddingHorizontal: 12,
        paddingVertical: 8,
        marginHorizontal: 14,
        marginVertical: 8
    },
    protectedText: {
        fontFamily: 'Roboto-Medium',
        fontSize: 12.5
    },
    rowTop: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 3
    },
    protectionPill: {
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderRadius: 12,
        paddingHorizontal: 8,
        paddingVertical: 2,
        marginLeft: 8
    },
    pillIcon: {
        marginRight: 4
    },
    pillText: {
        fontFamily: 'Roboto-Medium',
        fontSize: 11
    }
});
