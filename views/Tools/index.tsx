import * as React from 'react';
import {
    Alert,
    Platform,
    ScrollView,
    StyleSheet,
    Text,
    View,
    TouchableOpacity
} from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { RouteProp } from '@react-navigation/native';

import AccountIcon from '../../assets/images/SVG/Account.svg';
import CashuIcon from '../../assets/images/SVG/Ecash.svg';
import CurrencyIcon from '../../assets/images/SVG/Bitcoin.svg';
import ForwardIcon from '../../assets/images/SVG/Caret Right-3.svg';
import SignIcon from '../../assets/images/SVG/Pen.svg';
import SpeedometerIcon from '../../assets/images/SVG/Speedometer.svg';
import SweepIcon from '../../assets/images/SVG/Sweep.svg';
import RebalanceIcon from '../../assets/images/SVG/RebalanceIcon.svg';
import SpliceIcon from '../../assets/images/SVG/Channels.svg';
import ExportImportIcon from '../../assets/images/SVG/ExportImport.svg';
import WatchtowerIcon from '../../assets/images/SVG/Watchtower.svg';
import NWCIcon from '../../assets/images/SVG/nwc-logo.svg';
import NostrichIcon from '../../assets/images/SVG/Nostrich.svg';

import Header from '../../components/Header';
import Screen from '../../components/Screen';
import ChannelBackupLoadingModal from '../../components/Modals/ChannelBackupLoadingModal';

import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';
import {
    blockNavigationDuringWipe,
    clearAllData
} from '../../utils/DataClearUtils';
import { restartApp } from '../../utils/RestartUtils';
import { themeColor } from '../../utils/ThemeUtils';
import {
    graphDataExists,
    handleExportChannels
} from '../../utils/ChannelMigrationUtils';

import SettingsStore from '../../stores/SettingsStore';
import NodeInfoStore from '../../stores/NodeInfoStore';
import SyncStore from '../../stores/SyncStore';
import ChannelsStore from '../../stores/ChannelsStore';

import { Icon } from '@rneui/themed';
import Feather from '@react-native-vector-icons/feather';

interface ToolsProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: RouteProp<{ Tools: { showClearDataModal?: boolean } }, 'Tools'>;
    SettingsStore: SettingsStore;
    NodeInfoStore: NodeInfoStore;
    SyncStore: SyncStore;
    ChannelsStore: ChannelsStore;
}

interface ToolsState {
    isChannelExporting: boolean;
    channelExportMessage: string;
    isClearingData: boolean;
    graphDataOnDisk: boolean;
}

@inject('SettingsStore', 'NodeInfoStore', 'SyncStore', 'ChannelsStore')
@observer
export default class Tools extends React.Component<ToolsProps, ToolsState> {
    focusListener: any = null;
    private releaseWipeGuard: (() => void) | null = null;

    constructor(props: ToolsProps) {
        super(props);
        this.state = {
            isChannelExporting: false,
            channelExportMessage: '',
            isClearingData: false,
            graphDataOnDisk: false
        };
    }

    componentDidMount() {
        const { navigation, route } = this.props;

        this.focusListener = navigation.addListener('focus', this.handleFocus);

        // Auto-show clear data modal if navigated with showClearDataModal param
        if (route.params?.showClearDataModal) {
            this.handleClearStorage();
        }

        this.checkGraphDataOnDisk();
    }

    // Fallback for offering channel export when the node isn't running
    // and channels can't be queried
    checkGraphDataOnDisk = async () => {
        const { SettingsStore } = this.props;
        if (SettingsStore.implementation !== 'embedded-lnd') return;

        const graphDataOnDisk = await graphDataExists(
            SettingsStore.lndDir || 'lnd',
            SettingsStore.embeddedLndNetwork === 'Testnet'
        );
        this.setState({ graphDataOnDisk });
    };

    componentWillUnmount() {
        if (this.focusListener) {
            this.focusListener();
        }
        this.releaseWipeGuard?.();
    }

    handleFocus = () => {
        this.props.SettingsStore.getSettings();
        this.checkGraphDataOnDisk();
    };

    handleClearStorage = () => {
        Alert.alert(
            localeString('views.Tools.clearStorage.title'),
            localeString('views.Tools.clearStorage.message'),
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel'
                },
                {
                    text: localeString('views.Tools.clearStorage.confirm'),
                    style: 'destructive',
                    onPress: async () => {
                        // clearAllData() latches Storage writes as its first
                        // step and nothing releases the latch, so restart
                        // unconditionally (matching Lockscreen's duress paths).
                        // Bailing out on error would leave a session where
                        // every Storage.setItem is a silent no-op.
                        this.setState({ isClearingData: true });
                        this.releaseWipeGuard = blockNavigationDuringWipe(
                            this.props.navigation
                        );
                        try {
                            await clearAllData();
                        } catch (error) {
                            console.error('Failed to clear storage:', error);
                        } finally {
                            restartApp();
                        }
                    }
                }
            ]
        );
    };

    handleExportChannels = () => {
        const { SettingsStore, NodeInfoStore, SyncStore } = this.props;
        const { isSyncing } = SyncStore;

        if (isSyncing) {
            Alert.alert(
                localeString('general.error'),
                localeString('views.Tools.migration.export.syncInProgress')
            );
            return;
        }

        handleExportChannels({
            // Configs saved before v0.12.3 have no isSqlite and run on
            // Bolt (see writeLndConfig)
            isSqlite: SettingsStore.isSqlite ?? false,
            lndDir: SettingsStore.lndDir || 'lnd',
            // nodeInfo is empty when the node isn't running, so read the
            // network from the persisted wallet config instead
            isTestnet: SettingsStore.embeddedLndNetwork === 'Testnet',
            pubkey: NodeInfoStore.nodeInfo.identity_pubkey,
            seedPhrase: (SettingsStore.seedPhrase || []).join(' '),
            canUploadToOlympus: !!NodeInfoStore.nodeInfo.identity_pubkey,
            setStatus: (msg: string | null) =>
                this.setState({
                    isChannelExporting: msg !== null,
                    channelExportMessage: msg ?? ''
                })
        });
    };

    render() {
        const { navigation, SettingsStore, NodeInfoStore, ChannelsStore } =
            this.props;
        const { settings, isChannelMigrating, implementation } = SettingsStore;
        const hasChannels =
            ChannelsStore.channels.length > 0 ||
            ChannelsStore.pendingChannels.length > 0 ||
            ChannelsStore.closedChannels.length > 0;

        // If the node is up, trust its channel list; if it won't start,
        // fall back to channel data found on disk so migration remains
        // reachable before disaster recovery
        const nodeConnected = !!NodeInfoStore.nodeInfo.identity_pubkey;
        const canExportChannels = nodeConnected
            ? hasChannels
            : this.state.graphDataOnDisk;

        const selectedNode: any =
            (settings &&
                settings.nodes?.length &&
                settings.nodes[settings.selectedNode || 0]) ||
            null;

        const forwardArrowColor = themeColor('secondaryText');

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Tools.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <ChannelBackupLoadingModal
                    isOpen={
                        this.state.isChannelExporting ||
                        this.state.isClearingData
                    }
                    message={
                        this.state.isClearingData
                            ? localeString('views.Tools.clearStorage.clearing')
                            : this.state.channelExportMessage
                    }
                />
                <ScrollView
                    style={{
                        flex: 1,
                        marginTop: 10
                    }}
                    keyboardShouldPersistTaps="handled"
                >
                    {BackendUtils.supportsAccounts() && !isChannelMigrating && (
                        <View
                            style={{
                                backgroundColor: themeColor('secondary'),
                                width: '90%',
                                borderRadius: 10,
                                alignSelf: 'center',
                                marginVertical: 5
                            }}
                        >
                            <TouchableOpacity
                                onPress={() => navigation.navigate('Accounts')}
                            >
                                <View style={styles.columnField}>
                                    <View style={styles.icon}>
                                        <AccountIcon
                                            fill={themeColor('text')}
                                        />
                                    </View>
                                    <Text
                                        style={{
                                            ...styles.columnText,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString('views.Accounts.title')}
                                    </Text>
                                    <View style={styles.ForwardArrow}>
                                        <ForwardIcon
                                            stroke={forwardArrowColor}
                                        />
                                    </View>
                                </View>
                            </TouchableOpacity>
                        </View>
                    )}
                    {selectedNode &&
                        BackendUtils.supportsNostrWalletConnectService() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    style={styles.columnField}
                                    onPress={() =>
                                        navigation.navigate(
                                            'NostrWalletConnect'
                                        )
                                    }
                                >
                                    <View style={styles.icon}>
                                        <NWCIcon
                                            fill={themeColor('text')}
                                            width={23}
                                            height={23}
                                        />
                                    </View>
                                    <Text
                                        style={{
                                            ...styles.columnText,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.NostrWalletConnect.title'
                                        )}
                                    </Text>
                                    <View style={styles.ForwardArrow}>
                                        <ForwardIcon
                                            stroke={forwardArrowColor}
                                        />
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode &&
                        BackendUtils.supportsWatchtowerClient() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('Watchtowers')
                                    }
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <WatchtowerIcon
                                                fill={themeColor('text')}
                                                width={23}
                                                height={23}
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString(
                                                'views.Tools.watchtowers'
                                            )}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode &&
                        BackendUtils.isLNDBased() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    style={styles.columnField}
                                    onPress={() =>
                                        navigation.navigate('BumpFee')
                                    }
                                >
                                    <View style={styles.icon}>
                                        <SpeedometerIcon
                                            fill={themeColor('text')}
                                            width={23}
                                            height={23}
                                        />
                                    </View>
                                    <Text
                                        style={{
                                            ...styles.columnText,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString('views.BumpFee.title')}
                                    </Text>
                                    <View style={styles.ForwardArrow}>
                                        <ForwardIcon
                                            stroke={forwardArrowColor}
                                        />
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode &&
                        BackendUtils.supportsMessageSigning() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    style={styles.columnField}
                                    onPress={() =>
                                        navigation.navigate('SignVerifyMessage')
                                    }
                                >
                                    <View style={styles.icon}>
                                        <SignIcon
                                            fill={themeColor('text')}
                                            width={18}
                                            height={18}
                                        />
                                    </View>
                                    <Text
                                        style={{
                                            ...styles.columnText,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.SignMessage.title'
                                        )}
                                    </Text>
                                    <View style={styles.ForwardArrow}>
                                        <ForwardIcon
                                            stroke={forwardArrowColor}
                                        />
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    <View
                        style={{
                            backgroundColor: themeColor('secondary'),
                            width: '90%',
                            borderRadius: 10,
                            alignSelf: 'center',
                            marginVertical: 5
                        }}
                    >
                        <TouchableOpacity
                            style={styles.columnField}
                            onPress={() =>
                                navigation.navigate('CurrencyConverter')
                            }
                        >
                            <View style={styles.icon}>
                                <CurrencyIcon
                                    fill={themeColor('text')}
                                    width={18}
                                    height={18}
                                />
                            </View>
                            <Text
                                style={{
                                    ...styles.columnText,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString(
                                    'views.Settings.CurrencyConverter.title'
                                )}
                            </Text>
                            <View style={styles.ForwardArrow}>
                                <ForwardIcon stroke={forwardArrowColor} />
                            </View>
                        </TouchableOpacity>
                    </View>

                    {selectedNode &&
                        BackendUtils.supportsCircularRebalancing() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('Rebalance')
                                    }
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <RebalanceIcon
                                                fill={themeColor('text')}
                                                width={18}
                                                height={18}
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString(
                                                'views.Rebalance.title'
                                            )}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode &&
                        BackendUtils.supportsSplicing() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('Splice')
                                    }
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <SpliceIcon
                                                fill={themeColor('text')}
                                                width={18}
                                                height={18}
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString('views.Splice.title')}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode &&
                        BackendUtils.supportsSweep() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() => navigation.navigate('Sweep')}
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <SweepIcon
                                                fill={themeColor('text')}
                                                width={18}
                                                height={18}
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString('views.Sweep.title')}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode &&
                        BackendUtils.supportsOnchainSends() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('WIFSweeper')
                                    }
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <Icon
                                                name="key-plus"
                                                type="material-design"
                                                color={themeColor('text')}
                                                size={25}
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString('views.Wif.title')}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode && !isChannelMigrating && (
                        <View
                            style={{
                                backgroundColor: themeColor('secondary'),
                                width: '90%',
                                borderRadius: 10,
                                alignSelf: 'center',
                                marginVertical: 5
                            }}
                        >
                            <TouchableOpacity
                                style={styles.columnField}
                                onPress={() =>
                                    navigation.navigate('ActivityExport')
                                }
                            >
                                <View style={styles.icon}>
                                    <Icon
                                        name="upload"
                                        type="feather"
                                        color={themeColor('text')}
                                        underlayColor="transparent"
                                        size={18}
                                    />
                                </View>
                                <Text
                                    style={{
                                        ...styles.columnText,
                                        color: themeColor('text')
                                    }}
                                >
                                    {localeString('views.ActivityExport.title')}
                                </Text>
                                <View style={styles.ForwardArrow}>
                                    <ForwardIcon stroke={forwardArrowColor} />
                                </View>
                            </TouchableOpacity>
                        </View>
                    )}

                    {BackendUtils.supportsCashuWallet() &&
                        settings?.ecash?.enableCashu &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('CashuTools')
                                    }
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <CashuIcon
                                                fill={themeColor('text')}
                                                width={20}
                                                height={20}
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString('views.Tools.cashu')}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {BackendUtils.supportsCashuWallet() &&
                        settings?.ecash?.enableCashu && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('NostrKeysTools')
                                    }
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <NostrichIcon
                                                fill={themeColor('text')}
                                                width={23}
                                                height={23}
                                            />
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString('nostr.keys')}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {/* Shown without a wallet too: import and the lost
                        configuration scan are how a user on the intro screen
                        gets an existing wallet back */}
                    <View
                        style={{
                            backgroundColor: themeColor('secondary'),
                            width: '90%',
                            borderRadius: 10,
                            alignSelf: 'center',
                            marginVertical: 5
                        }}
                    >
                        <TouchableOpacity
                            style={styles.columnField}
                            onPress={() =>
                                navigation.navigate('NodeConfigExportImport')
                            }
                        >
                            <View style={styles.icon}>
                                <ExportImportIcon
                                    stroke={themeColor('text')}
                                    width={18}
                                    height={18}
                                />
                            </View>
                            <Text
                                style={{
                                    ...styles.columnText,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString(
                                    'views.Tools.nodeConfigExportImport.title'
                                )}
                            </Text>
                            <View style={styles.ForwardArrow}>
                                <ForwardIcon stroke={forwardArrowColor} />
                            </View>
                        </TouchableOpacity>
                    </View>

                    <View
                        style={{
                            backgroundColor: themeColor('secondary'),
                            width: '90%',
                            borderRadius: 10,
                            alignSelf: 'center',
                            marginVertical: 5
                        }}
                    >
                        <TouchableOpacity
                            style={styles.columnField}
                            onPress={() =>
                                navigation.navigate('KeychainCleanup')
                            }
                        >
                            <View style={styles.icon}>
                                <Feather
                                    name="trash-2"
                                    size={24}
                                    color={themeColor('text')}
                                />
                            </View>
                            <Text
                                style={{
                                    ...styles.columnText,
                                    color: themeColor('text')
                                }}
                            >
                                {Platform.OS === 'android'
                                    ? localeString(
                                          'views.Tools.keychainCleanup.title.android'
                                      )
                                    : localeString(
                                          'views.Tools.keychainCleanup.title'
                                      )}
                            </Text>
                            <View style={styles.ForwardArrow}>
                                <ForwardIcon stroke={forwardArrowColor} />
                            </View>
                        </TouchableOpacity>
                    </View>

                    {Platform.OS === 'ios' && (
                        <View
                            style={{
                                backgroundColor: themeColor('secondary'),
                                width: '90%',
                                borderRadius: 10,
                                alignSelf: 'center',
                                marginVertical: 5
                            }}
                        >
                            <TouchableOpacity
                                style={styles.columnField}
                                onPress={() =>
                                    navigation.navigate('LegacyExports')
                                }
                            >
                                <View style={styles.icon}>
                                    <Feather
                                        name="folder"
                                        size={22}
                                        color={themeColor('text')}
                                    />
                                </View>
                                <Text
                                    style={{
                                        ...styles.columnText,
                                        color: themeColor('text')
                                    }}
                                >
                                    {localeString(
                                        'views.Tools.legacyExports.title'
                                    )}
                                </Text>
                                <View style={styles.ForwardArrow}>
                                    <ForwardIcon stroke={forwardArrowColor} />
                                </View>
                            </TouchableOpacity>
                        </View>
                    )}

                    {implementation === 'embedded-lnd' &&
                        !isChannelMigrating &&
                        canExportChannels && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    style={styles.columnField}
                                    onPress={() => this.handleExportChannels()}
                                >
                                    <View style={styles.icon}>
                                        <Feather
                                            name="upload"
                                            size={24}
                                            color={themeColor('text')}
                                        />
                                    </View>
                                    <Text
                                        style={{
                                            ...styles.columnText,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString(
                                            'views.Tools.migration.export'
                                        )}
                                    </Text>
                                    <View style={styles.ForwardArrow}>
                                        <ForwardIcon
                                            stroke={forwardArrowColor}
                                        />
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {BackendUtils.supportsWithdrawalRequests() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    style={styles.columnField}
                                    onPress={() =>
                                        navigation.navigate(
                                            'CreateWithdrawalRequest'
                                        )
                                    }
                                >
                                    <View style={styles.icon}>
                                        <Icon
                                            name="edit"
                                            type="feather"
                                            color={themeColor('text')}
                                            underlayColor="transparent"
                                            size={18}
                                        />
                                    </View>
                                    <Text
                                        style={{
                                            ...styles.columnText,
                                            color: themeColor('text')
                                        }}
                                    >
                                        {localeString(
                                            'general.withdrawalRequest'
                                        )}
                                    </Text>
                                    <View style={styles.ForwardArrow}>
                                        <ForwardIcon
                                            stroke={forwardArrowColor}
                                        />
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    {selectedNode &&
                        BackendUtils.supportsDevTools() &&
                        !isChannelMigrating && (
                            <View
                                style={{
                                    backgroundColor: themeColor('secondary'),
                                    width: '90%',
                                    borderRadius: 10,
                                    alignSelf: 'center',
                                    marginVertical: 5
                                }}
                            >
                                <TouchableOpacity
                                    onPress={() =>
                                        navigation.navigate('DeveloperTools')
                                    }
                                >
                                    <View style={styles.columnField}>
                                        <View style={styles.icon}>
                                            <Text
                                                style={{
                                                    color: themeColor('text'),
                                                    fontSize: 14,
                                                    fontFamily: 'Roboto-Regular'
                                                }}
                                            >
                                                {'</>'}
                                            </Text>
                                        </View>
                                        <Text
                                            style={{
                                                ...styles.columnText,
                                                color: themeColor('text')
                                            }}
                                        >
                                            {localeString(
                                                'views.Tools.developers'
                                            )}
                                        </Text>
                                        <View style={styles.ForwardArrow}>
                                            <ForwardIcon
                                                stroke={forwardArrowColor}
                                            />
                                        </View>
                                    </View>
                                </TouchableOpacity>
                            </View>
                        )}

                    <View
                        style={{
                            backgroundColor: themeColor('secondary'),
                            width: '90%',
                            borderRadius: 10,
                            alignSelf: 'center',
                            marginVertical: 5
                        }}
                    >
                        <TouchableOpacity onPress={this.handleClearStorage}>
                            <View style={styles.columnField}>
                                <View style={styles.icon}>
                                    <Icon
                                        name="trash-2"
                                        type="feather"
                                        color={themeColor('warning')}
                                        size={20}
                                    />
                                </View>
                                <Text
                                    style={{
                                        ...styles.columnText,
                                        color: themeColor('warning')
                                    }}
                                >
                                    {localeString(
                                        'views.Tools.clearStorage.title'
                                    )}
                                </Text>
                                <View style={styles.ForwardArrow}>
                                    <ForwardIcon stroke={forwardArrowColor} />
                                </View>
                            </View>
                        </TouchableOpacity>
                    </View>
                </ScrollView>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    columnField: {
        flex: 1,
        flexDirection: 'row',
        marginVertical: 8,
        alignItems: 'center'
    },
    icon: {
        width: 50,
        alignItems: 'center',
        justifyContent: 'center'
    },
    photo: {
        alignSelf: 'center',
        width: 60,
        height: 60,
        borderRadius: 68
    },
    columnText: {
        fontSize: 16,
        flex: 1,
        fontFamily: 'Roboto-Regular'
    },
    separationLine: {
        borderColor: '#A7A9AC',
        opacity: 0.2,
        borderWidth: 0.5,
        marginLeft: 50,
        marginRight: 40
    },
    ForwardArrow: {
        alignItems: 'flex-end',
        padding: 6,
        marginRight: 6
    },
    form: {
        paddingTop: 20,
        paddingLeft: 5,
        paddingRight: 5
    },
    picker: {
        width: 100
    },
    pickerDark: {
        width: 100,
        color: 'white'
    },
    button: {
        paddingTop: 10
    },
    lurkerField: {
        paddingTop: 15,
        paddingLeft: 10
    }
});
