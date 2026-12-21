import * as React from 'react';
import { ScrollView, StyleSheet, View, TouchableOpacity } from 'react-native';
import { Divider } from '@rneui/themed';
import Clipboard from '@react-native-clipboard/clipboard';
import { inject, observer } from 'mobx-react';
import NfcManager from 'react-native-nfc-manager';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Amount from '../components/Amount';
import AmountInput from '../components/AmountInput';
import Text from '../components/Text';
import Button from '../components/Button';
import ChannelProtectionSelector, {
    getChannelProtectionOptionMeta
} from '../components/Channels/ChannelProtectionSelector';
import DropdownSetting from '../components/DropdownSetting';
import Accordion from '../components/Accordion';
import Header from '../components/Header';
import ModalBox from '../components/ModalBox';
import OnchainFeeInput from '../components/OnchainFeeInput';
import KeyValue from '../components/KeyValue';
import LoadingIndicator from '../components/LoadingIndicator';
import Screen from '../components/Screen';
import {
    ErrorMessage,
    WarningMessage
} from '../components/SuccessErrorMessage';
import Switch from '../components/Switch';
import TextInput from '../components/TextInput';
import UTXOPicker from '../components/UTXOPicker';

import handleAnything from '../utils/handleAnything';
import showHandleAnythingError from '../utils/showHandleAnythingError';
import { scanNfcTag } from '../utils/NFCUtils';
import NodeUriUtils from '../utils/NodeUriUtils';
import BackendUtils from '../utils/BackendUtils';
import {
    DEFAULT_PQ_CHANNEL_POLICY,
    PqChannelProtectionTier,
    normalizePqChannelPolicy
} from '../utils/ChannelCryptoUtils';
import OpenChannelUtils from '../utils/OpenChannelUtils';
import ValidationUtils from '../utils/ValidationUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

import BalanceStore from '../stores/BalanceStore';
import ChannelsStore, {
    ChannelsType,
    ChannelsView
} from '../stores/ChannelsStore';
import ModalStore from '../stores/ModalStore';
import NodeInfoStore from '../stores/NodeInfoStore';
import SettingsStore, {
    getLspConfigForNetwork,
    isOlympusPeer
} from '../stores/SettingsStore';
import UTXOsStore from '../stores/UTXOsStore';

import { AdditionalChannel } from '../models/OpenChannelRequest';

import Scan from '../assets/images/SVG/Scan.svg';
import NfcIcon from '../assets/images/SVG/NFC-alt.svg';
import CaretRight from '../assets/images/SVG/Caret Right.svg';
import ToggleButton from '../components/ToggleButton';
import WeakenedSettingConfirmModal from '../components/Modals/WeakenedSettingConfirmModal';
import {
    isChannelPolicyWeakened,
    isTripwireEffectiveActive
} from '../utils/QuantumTripwireUtils';

interface OpenChannelProps {
    exitSetup: any;
    navigation: NativeStackNavigationProp<any, any>;
    BalanceStore: BalanceStore;
    ChannelsStore: ChannelsStore;
    ModalStore: ModalStore;
    NodeInfoStore: NodeInfoStore;
    SettingsStore: SettingsStore;
    UTXOsStore: UTXOsStore;
    route: Route<'OpenChannel', { node_pubkey_string: string; host: string }>;
}

type ChannelDestination = 'LSP' | 'Custom';

interface OpenChannelState {
    channelDestination: ChannelDestination;
    node_pubkey_string: string;
    local_funding_amount: string;
    fundMax: boolean;
    satAmount: string | number;
    min_confs?: number;
    spend_unconfirmed: boolean;
    sat_per_vbyte: string;
    privateChannel: boolean;
    scidAlias: boolean;
    close_address: string;
    simpleTaprootChannel: boolean;
    pqChannelPolicy: PqChannelProtectionTier;
    pendingWeakenedPqPolicy: PqChannelProtectionTier | null;
    host: string;
    suggestImport: string;
    utxos: Array<string>;
    utxoBalance: number;
    connectPeerOnly: boolean;
    // external account funding
    account: string;
    additionalChannels: Array<AdditionalChannel>;
    isNodePubkeyValid: boolean;
    isNodeHostValid: boolean;
    nfcSupported: boolean;
}

@inject(
    'BalanceStore',
    'ChannelsStore',
    'ModalStore',
    'NodeInfoStore',
    'SettingsStore',
    'UTXOsStore'
)
@observer
export default class OpenChannel extends React.Component<
    OpenChannelProps,
    OpenChannelState
> {
    listener: any;
    private previousAmount: string = '';
    private previousSatAmount: string | number = '';
    constructor(props: any) {
        super(props);
        this.state = {
            channelDestination: 'LSP',
            node_pubkey_string: '',
            host: '',
            local_funding_amount: '',
            fundMax: false,
            satAmount: '',
            min_confs: 1,
            spend_unconfirmed: false,
            sat_per_vbyte: '',
            close_address: '',
            privateChannel: true,
            scidAlias: true,
            simpleTaprootChannel: false,
            pqChannelPolicy: normalizePqChannelPolicy(
                props.SettingsStore?.settings?.channels?.pqChannelPolicy ??
                    DEFAULT_PQ_CHANNEL_POLICY
            ),
            pendingWeakenedPqPolicy: null,
            suggestImport: '',
            utxos: [],
            utxoBalance: 0,
            connectPeerOnly:
                props.ChannelsStore.channelsView === ChannelsView.Peers,
            account: 'default',
            additionalChannels: [],
            isNodePubkeyValid: true,
            isNodeHostValid: true,
            nfcSupported: false
        };
    }

    async componentDidMount() {
        const { ChannelsStore, SettingsStore } = this.props;
        const { settings } = SettingsStore;

        ChannelsStore.resetOpenChannel();

        if (settings.privacy && settings.privacy.clipboard) {
            const clipboard = await Clipboard.getString();

            if (NodeUriUtils.isValidNodeUri(clipboard)) {
                this.setState({
                    suggestImport: clipboard
                });
            }
        }

        // a saved default of 0 is valid and lets the open spend unconfirmed
        // funds
        const min_confs = settings?.channels?.min_confs ?? 1;
        this.setState({
            min_confs,
            spend_unconfirmed: min_confs === 0,
            privateChannel: settings?.channels?.privateChannel ?? true,
            scidAlias: settings?.channels?.scidAlias ?? true,
            simpleTaprootChannel:
                settings?.channels?.simpleTaprootChannel ?? false,
            pqChannelPolicy: normalizePqChannelPolicy(
                settings?.channels?.pqChannelPolicy
            )
        });

        this.initFromProps(this.props);

        if (this.props.ChannelsStore.channelsView === ChannelsView.Peers) {
            this.setState({ connectPeerOnly: true });
        }

        const nfcSupported = await NfcManager.isSupported();
        this.setState({ nfcSupported });
    }

    scanNfc = async () => {
        const str = await scanNfcTag(this.props.ModalStore);
        if (str) this.validateNodeUri(str);
    };

    componentDidUpdate(prevProps: OpenChannelProps) {
        if (
            this.props.route.params !== prevProps.route.params ||
            this.props.NodeInfoStore !== prevProps.NodeInfoStore
        ) {
            this.initFromProps(this.props);
            return;
        }

        this.syncLspPeer();
    }

    lspPeerState = () => {
        const { NodeInfoStore, SettingsStore } = this.props;
        const { lsps1Pubkey, lsps1Host } = getLspConfigForNetwork(
            SettingsStore.settings,
            NodeInfoStore.nodeInfo
        );
        return {
            node_pubkey_string: lsps1Pubkey,
            host: lsps1Host,
            isNodePubkeyValid: ValidationUtils.validateNodePubkey(lsps1Pubkey),
            isNodeHostValid: ValidationUtils.validateNodeHost(lsps1Host)
        };
    };

    // The partner label is rendered from the LSPS1 settings, so the peer held
    // in state has to follow them too: otherwise the screen could name the
    // configured LSP while opening the channel to the previous one.
    syncLspPeer = () => {
        const { channelDestination, node_pubkey_string, host } = this.state;

        if (channelDestination === 'Custom') return;

        const lspPeer = this.lspPeerState();
        if (
            node_pubkey_string === lspPeer.node_pubkey_string &&
            host === lspPeer.host
        ) {
            return;
        }

        this.setState(lspPeer);
    };

    initFromProps(props: OpenChannelProps) {
        const { route, NodeInfoStore, SettingsStore } = props;

        const node_pubkey_string = route.params?.node_pubkey_string ?? '';
        const host = route.params?.host ?? '';

        const lspConfig = getLspConfigForNetwork(
            SettingsStore.settings,
            NodeInfoStore.nodeInfo
        );
        const lspPubkey = lspConfig.lsps1Pubkey;
        const lspHost = lspConfig.lsps1Host;

        const resolvedPubkey = node_pubkey_string
            ? node_pubkey_string
            : lspPubkey;
        const resolvedHost = node_pubkey_string ? host : lspHost;

        this.setState({
            channelDestination: node_pubkey_string ? 'Custom' : 'LSP',
            node_pubkey_string: resolvedPubkey,
            host: resolvedHost,
            isNodePubkeyValid:
                ValidationUtils.validateNodePubkey(resolvedPubkey),
            isNodeHostValid: ValidationUtils.validateNodeHost(resolvedHost)
        });
    }

    validateNodeUri = (text: string) => {
        const { navigation } = this.props;
        handleAnything(text)
            .then((response) => {
                // nothing to open: handleAnything has already alerted, or
                // the user declined
                if (!response) return;
                const [route, props] = response;
                navigation.navigate(route, props);
            })
            .catch(showHandleAnythingError);
    };

    selectUTXOs = (
        utxos: Array<string>,
        utxoBalance: number,
        account: string
    ) => {
        const newState: any = {};
        newState.utxos = utxos;
        newState.utxoBalance = utxoBalance;
        newState.account = account;
        this.setState(newState);
    };

    importClipboard = () => {
        const { pubkey, host } = NodeUriUtils.processNodeUri(
            this.state.suggestImport
        );

        this.setState({
            channelDestination: 'Custom',
            node_pubkey_string: pubkey,
            host,
            suggestImport: '',
            isNodePubkeyValid: ValidationUtils.validateNodePubkey(pubkey),
            isNodeHostValid: ValidationUtils.validateNodeHost(host)
        });

        Clipboard.setString('');
    };

    clearImportSuggestion = () => {
        this.setState({
            suggestImport: ''
        });
    };

    setFee = (text: string) => {
        this.setState({ sat_per_vbyte: text });
    };

    handleOnNavigateBack = (sat_per_vbyte: string) => {
        this.setState({
            sat_per_vbyte
        });
    };

    private scrollViewRef = React.createRef<ScrollView>();
    private pqProtectionModalRef = React.createRef<ModalBox>();

    render() {
        const {
            ChannelsStore,
            BalanceStore,
            NodeInfoStore,
            UTXOsStore,
            SettingsStore,
            navigation
        } = this.props;
        const {
            channelDestination,
            node_pubkey_string,
            local_funding_amount,
            fundMax,
            satAmount,
            min_confs,
            spend_unconfirmed,
            host,
            sat_per_vbyte,
            close_address,
            suggestImport,
            utxoBalance,
            privateChannel,
            scidAlias,
            simpleTaprootChannel,
            connectPeerOnly,
            additionalChannels,
            isNodePubkeyValid,
            isNodeHostValid,
            nfcSupported
        } = this.state;
        const { implementation } = SettingsStore;

        const {
            connectingToPeer,
            openingChannel,
            connectPeer,
            errorMsgChannel,
            errorMsgPeer,
            peerSuccess,
            channelSuccess,
            funded_psbt,
            syncOpensInFlight
        } = ChannelsStore;
        const { confirmedBlockchainBalance, unconfirmedBlockchainBalance } =
            BalanceStore;

        const loading = connectingToPeer || openingChannel;
        // an open started before this screen was reset (e.g. the user left
        // the spinner and came back) can still open its channel
        const earlierOpenInFlight =
            !connectPeerOnly && !openingChannel && syncOpensInFlight > 0;

        const isCustomPeer = channelDestination === 'Custom';

        // The LSP option dials whichever LSPS1 peer is configured, so it can
        // only carry the Olympus name while that peer is still Olympus.
        const lspLabel = isOlympusPeer(
            SettingsStore.settings,
            NodeInfoStore.nodeInfo
        )
            ? 'Olympus by ZEUS'
            : localeString('general.lsp');

        const isInvalidPeer = !isNodePubkeyValid || !isNodeHostValid;
        const supportsChannelOpenFeeRate =
            BackendUtils.supportsChannelOpenFeeRate();
        const isInvalidFeeRate =
            supportsChannelOpenFeeRate &&
            (sat_per_vbyte === '0' || !sat_per_vbyte);
        const fundMaxAmount = OpenChannelUtils.getFundMaxAmount({
            utxoBalance,
            confirmedBlockchainBalance,
            unconfirmedBlockchainBalance,
            spendUnconfirmed:
                spend_unconfirmed && BackendUtils.supportsChannelOpenMinConfs()
        });
        const isInvalidAmount = OpenChannelUtils.isInvalidMainChannelAmount({
            satAmount,
            fundMax,
            fundMaxAmount,
            connectPeerOnly
        });
        const isInvalidAdditionalChannel =
            OpenChannelUtils.hasInvalidAdditionalChannels(
                additionalChannels,
                connectPeerOnly
            );
        // a timed out open may still have opened the channel; submitting
        // again could open a second one
        const isSubmitDisabled =
            loading ||
            ChannelsStore.openOutcomeUnknown ||
            earlierOpenInFlight ||
            (!connectPeerOnly && isInvalidFeeRate) ||
            isInvalidAmount ||
            isInvalidAdditionalChannel ||
            isInvalidPeer;

        const peerAlias =
            ChannelsStore.aliasesByPubkey[node_pubkey_string] ||
            ChannelsStore.nodes[node_pubkey_string]?.alias;

        // When fundMax is on, AmountInput only reports satAmount once when it is
        // turned on, not for later balance or UTXO changes. Use the same value the
        // locked AmountInput displays instead.
        const displaySatAmount = fundMax ? fundMaxAmount : satAmount;

        const allChannels = [
            { node_pubkey_string, satAmount: displaySatAmount },
            ...additionalChannels
        ];

        if (funded_psbt)
            navigation.navigate('PSBT', {
                psbt: funded_psbt
            });

        const ScanButton = () => (
            <TouchableOpacity
                onPress={() => navigation.navigate('NodeQRCodeScanner')}
            >
                <Scan fill={themeColor('text')} width={30} height={30} />
            </TouchableOpacity>
        );

        return (
            <Screen>
                {!channelSuccess && !peerSuccess && (
                    <Header
                        leftComponent="Back"
                        rightComponent={<ScanButton />}
                        navigation={navigation}
                    />
                )}
                {channelSuccess ? (
                    <View style={{ flex: 1 }}>
                        <ScrollView
                            style={{ flex: 1 }}
                            contentContainerStyle={styles.successContent}
                        >
                            <Text
                                style={{
                                    ...styles.successCheckmark,
                                    color: themeColor('success')
                                }}
                            >
                                ✓
                            </Text>
                            <Text
                                style={{
                                    ...styles.successTitle,
                                    color: themeColor('success')
                                }}
                            >
                                {additionalChannels.length > 0
                                    ? localeString(
                                          'views.OpenChannel.channelsSuccess'
                                      )
                                    : localeString(
                                          'views.OpenChannel.channelSuccess'
                                      )}
                            </Text>
                            {allChannels.map((channel, index) => {
                                const channelAlias =
                                    ChannelsStore.aliasesByPubkey[
                                        channel.node_pubkey_string
                                    ] ||
                                    ChannelsStore.nodes[
                                        channel.node_pubkey_string
                                    ]?.alias;
                                return (
                                    <View
                                        key={`${channel.node_pubkey_string}-${index}`}
                                    >
                                        {allChannels.length > 1 && (
                                            <>
                                                {index > 0 && (
                                                    <Divider
                                                        orientation="horizontal"
                                                        style={{ margin: 20 }}
                                                    />
                                                )}
                                                <Text
                                                    style={{
                                                        ...styles.channelIndex,
                                                        color: themeColor(
                                                            'text'
                                                        )
                                                    }}
                                                >
                                                    {`${localeString(
                                                        'views.Channel.title'
                                                    )} ${index + 1}`}
                                                </Text>
                                            </>
                                        )}
                                        {!!channelAlias && (
                                            <KeyValue
                                                keyValue={localeString(
                                                    'general.channelPartner'
                                                )}
                                                value={channelAlias}
                                            />
                                        )}
                                        <KeyValue
                                            keyValue={localeString(
                                                'views.OpenChannel.nodePubkey'
                                            )}
                                            value={channel.node_pubkey_string}
                                            showCopyIcon
                                        />
                                        {/* Host is intentionally not shown: Lightning backends treat the entered
                                            address as a hint only and may connect via a gossip-discovered address
                                            instead. Displaying the user-entered host would be potentially misleading. */}
                                        {!!channel.satAmount && (
                                            <KeyValue
                                                keyValue={localeString(
                                                    'views.Channel.capacity'
                                                )}
                                                value={
                                                    <Amount
                                                        sats={Number(
                                                            channel.satAmount
                                                        )}
                                                        sensitive
                                                        toggleable
                                                    />
                                                }
                                            />
                                        )}
                                    </View>
                                );
                            })}
                            <Text
                                style={{
                                    ...styles.successNote,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString(
                                    additionalChannels.length > 0
                                        ? 'views.OpenChannel.channelsPendingNote'
                                        : 'views.OpenChannel.channelPendingNote'
                                )}
                            </Text>
                        </ScrollView>
                        <View style={styles.successButtons}>
                            {BackendUtils.supportsPendingChannels() && (
                                <Button
                                    title={localeString(
                                        'views.OpenChannel.viewStatus'
                                    )}
                                    onPress={() => {
                                        ChannelsStore.setChannelsType(
                                            ChannelsType.Pending
                                        );
                                        NodeInfoStore.getNodeInfo();
                                        ChannelsStore.getChannels();
                                        navigation.navigate('Wallet', {
                                            switchToChannels: true
                                        });
                                    }}
                                    secondary
                                />
                            )}
                            <Button
                                title={localeString('general.ok')}
                                onPress={() => {
                                    NodeInfoStore.getNodeInfo();
                                    ChannelsStore.getChannels();
                                    navigation.goBack();
                                }}
                            />
                        </View>
                    </View>
                ) : peerSuccess ? (
                    <View style={{ flex: 1 }}>
                        <ScrollView
                            style={{ flex: 1 }}
                            contentContainerStyle={styles.successContent}
                        >
                            <Text
                                style={{
                                    ...styles.successCheckmark,
                                    color: themeColor('success')
                                }}
                            >
                                ✓
                            </Text>
                            <Text
                                style={{
                                    ...styles.successTitle,
                                    color: themeColor('success')
                                }}
                            >
                                {localeString('views.OpenChannel.peerSuccess')}
                            </Text>
                            {!!peerAlias && (
                                <KeyValue
                                    keyValue={localeString('general.peer')}
                                    value={peerAlias}
                                />
                            )}
                            <KeyValue
                                keyValue={localeString(
                                    'views.OpenChannel.nodePubkey'
                                )}
                                value={node_pubkey_string}
                                showCopyIcon
                            />
                            {/* Host is intentionally not shown: Lightning backends treat the entered
                                address as a hint only and may connect via a gossip-discovered address
                                instead. Displaying the user-entered host would be potentially misleading. */}
                        </ScrollView>
                        <View style={styles.successButtons}>
                            <Button
                                title={localeString(
                                    'views.OpenChannel.openChannelToPeer'
                                )}
                                onPress={() => {
                                    ChannelsStore.resetOpenChannel();
                                    this.setState({ connectPeerOnly: false });
                                }}
                                secondary
                            />
                            <Button
                                title={localeString('general.ok')}
                                onPress={() => {
                                    ChannelsStore.getPeers();
                                    navigation.goBack();
                                }}
                            />
                        </View>
                    </View>
                ) : (
                    <ScrollView
                        style={{
                            flex: 1
                        }}
                        keyboardShouldPersistTaps="handled"
                        ref={this.scrollViewRef}
                    >
                        <View style={{ paddingTop: 15 }}>
                            <ToggleButton
                                options={[
                                    {
                                        key: 'channels',
                                        label:
                                            this.state.additionalChannels
                                                .length > 0
                                                ? localeString(
                                                      'views.OpenChannel.openChannels'
                                                  )
                                                : localeString(
                                                      'views.OpenChannel.openChannel'
                                                  )
                                    },
                                    {
                                        key: 'peers',
                                        label: localeString(
                                            'views.OpenChannel.connectPeer'
                                        )
                                    }
                                ]}
                                value={
                                    this.state.connectPeerOnly
                                        ? 'peers'
                                        : 'channels'
                                }
                                onToggle={(key) => {
                                    this.props.ChannelsStore.errorMsgPeer =
                                        null;
                                    this.props.ChannelsStore.errorMsgChannel =
                                        null;
                                    this.setState({
                                        connectPeerOnly: key === 'peers'
                                    });
                                }}
                            />
                        </View>
                        {!!suggestImport && (
                            <View style={styles.clipboardImport}>
                                <Text style={styles.textWhite}>
                                    {localeString(
                                        'views.OpenChannel.importText'
                                    )}
                                </Text>
                                <Text
                                    style={{ ...styles.textWhite, padding: 15 }}
                                >
                                    {suggestImport}
                                </Text>
                                <Text style={styles.textWhite}>
                                    {localeString(
                                        'views.OpenChannel.importPrompt'
                                    )}
                                </Text>
                                <View style={styles.button}>
                                    <Button
                                        title={localeString(
                                            'views.OpenChannel.import'
                                        )}
                                        onPress={() => this.importClipboard()}
                                        tertiary
                                    />
                                </View>
                                <View style={styles.button}>
                                    <Button
                                        title={localeString('general.cancel')}
                                        onPress={() =>
                                            this.clearImportSuggestion()
                                        }
                                        tertiary
                                    />
                                </View>
                            </View>
                        )}

                        <View style={styles.content}>
                            {loading && <LoadingIndicator />}
                            {earlierOpenInFlight && (
                                <WarningMessage
                                    message={localeString(
                                        'views.OpenChannel.earlierOpenInFlight'
                                    )}
                                />
                            )}
                            {(errorMsgPeer || errorMsgChannel) && (
                                <ErrorMessage
                                    message={
                                        errorMsgChannel ||
                                        errorMsgPeer ||
                                        localeString('general.error')
                                    }
                                    dismissable
                                />
                            )}

                            <DropdownSetting
                                title={
                                    connectPeerOnly
                                        ? localeString('general.peer')
                                        : localeString('general.channelPartner')
                                }
                                selectedValue={channelDestination}
                                values={[
                                    {
                                        key: lspLabel,
                                        value: 'LSP'
                                    },
                                    {
                                        key: 'Custom',
                                        translateKey: 'general.custom',
                                        value: 'Custom'
                                    }
                                ]}
                                onValueChange={(value: ChannelDestination) => {
                                    if (value === 'LSP') {
                                        this.setState({
                                            channelDestination: 'LSP',
                                            ...this.lspPeerState()
                                        });
                                    } else {
                                        this.setState({
                                            channelDestination: 'Custom',
                                            node_pubkey_string: '',
                                            host: '',
                                            isNodePubkeyValid: false,
                                            isNodeHostValid: false
                                        });
                                    }
                                }}
                            />

                            <>
                                <Text
                                    style={{
                                        ...styles.text,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.OpenChannel.nodePubkey'
                                    )}
                                </Text>
                                <TextInput
                                    textColor={
                                        isNodePubkeyValid
                                            ? themeColor('text')
                                            : themeColor('error')
                                    }
                                    placeholder={'0A...'}
                                    value={node_pubkey_string}
                                    onChangeText={(text: string) =>
                                        this.setState({
                                            node_pubkey_string: text,
                                            isNodePubkeyValid:
                                                ValidationUtils.validateNodePubkey(
                                                    text
                                                )
                                        })
                                    }
                                    autoCapitalize="none"
                                    locked={openingChannel || !isCustomPeer}
                                />
                            </>

                            <>
                                <Text
                                    style={{
                                        ...styles.text,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString('views.OpenChannel.host')}
                                </Text>
                                <TextInput
                                    textColor={
                                        isNodeHostValid
                                            ? themeColor('text')
                                            : themeColor('error')
                                    }
                                    placeholder={localeString(
                                        'views.OpenChannel.hostPort'
                                    )}
                                    value={host}
                                    onChangeText={(text: string) =>
                                        this.setState({
                                            host: text,
                                            isNodeHostValid:
                                                ValidationUtils.validateNodeHost(
                                                    text
                                                )
                                        })
                                    }
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    keyboardType="url"
                                    locked={openingChannel || !isCustomPeer}
                                />
                            </>

                            {!connectPeerOnly && (
                                <>
                                    <AmountInput
                                        amount={
                                            fundMax
                                                ? fundMaxAmount.toString()
                                                : local_funding_amount
                                        }
                                        title={localeString(
                                            'views.OpenChannel.localAmt'
                                        )}
                                        onAmountChange={(
                                            amount: string,
                                            satAmount: string | number
                                        ) => {
                                            this.setState({
                                                local_funding_amount: amount,
                                                satAmount
                                            });
                                        }}
                                        hideConversion={
                                            local_funding_amount === 'all'
                                        }
                                        locked={fundMax}
                                        forceUnit={fundMax ? 'sats' : undefined}
                                    />

                                    {BackendUtils.supportsChannelFundMax() &&
                                        additionalChannels.length === 0 && (
                                            <>
                                                <Text
                                                    style={{
                                                        // eslint-disable-next-line zeus/no-negative-layout-offset -- TODO #2794
                                                        marginTop: -20,
                                                        top: 20,
                                                        color: themeColor(
                                                            'secondaryText'
                                                        )
                                                    }}
                                                >
                                                    {localeString(
                                                        'views.OpenChannel.fundMax'
                                                    )}
                                                </Text>
                                                <Switch
                                                    value={fundMax}
                                                    onValueChange={() => {
                                                        const newValue: boolean =
                                                            !fundMax;
                                                        if (newValue) {
                                                            // keep the entered amount, also an
                                                            // empty one, to put it back when
                                                            // fund max is turned off
                                                            this.previousAmount =
                                                                local_funding_amount;
                                                            this.previousSatAmount =
                                                                satAmount;
                                                            this.setState({
                                                                fundMax:
                                                                    newValue,
                                                                local_funding_amount:
                                                                    implementation ===
                                                                    'cln-rest'
                                                                        ? 'all'
                                                                        : '',
                                                                satAmount: ''
                                                            });
                                                        } else {
                                                            this.setState({
                                                                fundMax:
                                                                    newValue,
                                                                local_funding_amount:
                                                                    this
                                                                        .previousAmount,
                                                                // AmountInput does not report the
                                                                // restored amount when fund max
                                                                // is turned off
                                                                satAmount:
                                                                    this
                                                                        .previousSatAmount
                                                            });
                                                        }
                                                    }}
                                                />
                                            </>
                                        )}

                                    {additionalChannels.map(
                                        (channel, index) => {
                                            return (
                                                <View
                                                    key={`additionalChannel-${index}`}
                                                >
                                                    <Text
                                                        style={{
                                                            ...styles.text,
                                                            color: themeColor(
                                                                'secondaryText'
                                                            )
                                                        }}
                                                    >
                                                        {localeString(
                                                            'views.OpenChannel.nodePubkey'
                                                        )}
                                                    </Text>
                                                    <TextInput
                                                        textColor={
                                                            OpenChannelUtils.isValidAdditionalChannelPubkey(
                                                                channel
                                                            )
                                                                ? themeColor(
                                                                      'text'
                                                                  )
                                                                : themeColor(
                                                                      'error'
                                                                  )
                                                        }
                                                        placeholder={'0A...'}
                                                        value={
                                                            channel?.node_pubkey_string
                                                        }
                                                        onChangeText={(
                                                            text: string
                                                        ) => {
                                                            let newChannels =
                                                                additionalChannels;

                                                            newChannels[
                                                                index
                                                            ].node_pubkey_string =
                                                                text;

                                                            this.setState({
                                                                additionalChannels:
                                                                    newChannels
                                                            });
                                                        }}
                                                    />
                                                    <Text
                                                        style={{
                                                            ...styles.text,
                                                            color: themeColor(
                                                                'secondaryText'
                                                            )
                                                        }}
                                                    >
                                                        {localeString(
                                                            'views.OpenChannel.host'
                                                        )}
                                                    </Text>
                                                    <TextInput
                                                        textColor={
                                                            OpenChannelUtils.isValidAdditionalChannelHost(
                                                                channel
                                                            )
                                                                ? themeColor(
                                                                      'text'
                                                                  )
                                                                : themeColor(
                                                                      'error'
                                                                  )
                                                        }
                                                        value={channel?.host}
                                                        placeholder={localeString(
                                                            'views.OpenChannel.hostPort'
                                                        )}
                                                        onChangeText={(
                                                            text: string
                                                        ) => {
                                                            let newChannels =
                                                                additionalChannels;

                                                            newChannels[
                                                                index
                                                            ].host = text;

                                                            this.setState({
                                                                additionalChannels:
                                                                    newChannels
                                                            });
                                                        }}
                                                        autoCapitalize="none"
                                                        autoCorrect={false}
                                                        keyboardType="url"
                                                    />
                                                    <AmountInput
                                                        amount={
                                                            channel?.local_funding_amount
                                                        }
                                                        title={localeString(
                                                            'views.OpenChannel.localAmt'
                                                        )}
                                                        onAmountChange={(
                                                            amount: string,
                                                            satAmount:
                                                                | string
                                                                | number
                                                        ) => {
                                                            let newChannels =
                                                                additionalChannels;

                                                            newChannels[
                                                                index
                                                            ].local_funding_amount =
                                                                amount;
                                                            newChannels[
                                                                index
                                                            ].satAmount = satAmount;

                                                            this.setState({
                                                                additionalChannels:
                                                                    newChannels
                                                            });
                                                        }}
                                                    />
                                                    <View
                                                        style={{
                                                            marginTop: 10,
                                                            marginBottom: 20
                                                        }}
                                                    >
                                                        <Button
                                                            title={localeString(
                                                                'views.OpenChannel.removeAdditionalChannel'
                                                            )}
                                                            icon={{
                                                                name: 'remove',
                                                                size: 25,
                                                                color: themeColor(
                                                                    'background'
                                                                )
                                                            }}
                                                            onPress={() => {
                                                                let newChannels =
                                                                    additionalChannels;

                                                                newChannels =
                                                                    newChannels.filter(
                                                                        (
                                                                            item
                                                                        ) =>
                                                                            item !==
                                                                            channel
                                                                    );

                                                                this.setState({
                                                                    additionalChannels:
                                                                        newChannels
                                                                });
                                                            }}
                                                            tertiary
                                                        />
                                                    </View>
                                                </View>
                                            );
                                        }
                                    )}

                                    {BackendUtils.supportsChannelBatching() &&
                                        node_pubkey_string &&
                                        host &&
                                        !fundMax && (
                                            <View
                                                style={{
                                                    ...styles.button,
                                                    marginTop:
                                                        additionalChannels.length ===
                                                        0
                                                            ? 10
                                                            : 0
                                                }}
                                            >
                                                <Button
                                                    title={localeString(
                                                        'views.OpenChannel.openAdditionalChannel'
                                                    )}
                                                    icon={{
                                                        name: 'add',
                                                        size: 25,
                                                        color: themeColor(
                                                            'background'
                                                        )
                                                    }}
                                                    onPress={() => {
                                                        const additionalChannels =
                                                            this.state
                                                                .additionalChannels;

                                                        additionalChannels.push(
                                                            {
                                                                node_pubkey_string:
                                                                    '',
                                                                host: '',
                                                                local_funding_amount:
                                                                    '',
                                                                satAmount: ''
                                                            }
                                                        );

                                                        this.setState({
                                                            additionalChannels,
                                                            fundMax: false
                                                        });
                                                    }}
                                                />
                                            </View>
                                        )}

                                    {supportsChannelOpenFeeRate ? (
                                        <View style={{ marginTop: 10 }}>
                                            <Text
                                                style={{
                                                    ...styles.text,
                                                    color: themeColor(
                                                        'secondaryText'
                                                    )
                                                }}
                                            >
                                                {localeString(
                                                    'views.OpenChannel.satsPerVbyte'
                                                )}
                                            </Text>
                                            <OnchainFeeInput
                                                fee={sat_per_vbyte}
                                                onChangeFee={(text: string) => {
                                                    this.setState({
                                                        sat_per_vbyte: text
                                                    });
                                                }}
                                                navigation={navigation}
                                            />
                                        </View>
                                    ) : (
                                        <View style={{ marginTop: 10 }}>
                                            <Text
                                                style={{
                                                    ...styles.text,
                                                    color: themeColor(
                                                        'secondaryText'
                                                    )
                                                }}
                                            >
                                                {localeString(
                                                    'views.Send.feeRateSetAutomatically'
                                                )}
                                            </Text>
                                        </View>
                                    )}

                                    {BackendUtils.supportsP2mr() &&
                                        (() => {
                                            const activeMeta =
                                                getChannelProtectionOptionMeta(
                                                    this.state.pqChannelPolicy
                                                );
                                            return (
                                                <View
                                                    style={{
                                                        marginTop: 16,
                                                        marginBottom: 8
                                                    }}
                                                >
                                                    <Text
                                                        style={{
                                                            ...styles.text,
                                                            color: themeColor(
                                                                'secondaryText'
                                                            ),
                                                            marginBottom: 8
                                                        }}
                                                    >
                                                        {localeString(
                                                            'views.Channels.protection.title'
                                                        )}
                                                    </Text>
                                                    <TouchableOpacity
                                                        testID="open-channel-protection-card"
                                                        onPress={() =>
                                                            this.pqProtectionModalRef.current?.open()
                                                        }
                                                        style={{
                                                            ...styles.protectionCard,
                                                            backgroundColor:
                                                                themeColor(
                                                                    'secondary'
                                                                ),
                                                            borderColor:
                                                                themeColor(
                                                                    'highlight'
                                                                )
                                                        }}
                                                    >
                                                        <View
                                                            style={{ flex: 1 }}
                                                        >
                                                            <View
                                                                style={
                                                                    styles.protectionTitleRow
                                                                }
                                                            >
                                                                <Text
                                                                    style={{
                                                                        ...styles.protectionTitle,
                                                                        color: themeColor(
                                                                            'text'
                                                                        )
                                                                    }}
                                                                >
                                                                    {localeString(
                                                                        activeMeta.titleKey
                                                                    )}
                                                                </Text>
                                                                {activeMeta.recommended && (
                                                                    <View
                                                                        style={{
                                                                            ...styles.recommendedPill,
                                                                            borderColor:
                                                                                themeColor(
                                                                                    'success'
                                                                                )
                                                                        }}
                                                                    >
                                                                        <Text
                                                                            style={{
                                                                                ...styles.recommendedText,
                                                                                color: themeColor(
                                                                                    'success'
                                                                                )
                                                                            }}
                                                                        >
                                                                            {localeString(
                                                                                'views.Channels.protection.recommended'
                                                                            )}
                                                                        </Text>
                                                                    </View>
                                                                )}
                                                                {activeMeta.discouraged && (
                                                                    <View
                                                                        style={{
                                                                            ...styles.recommendedPill,
                                                                            borderColor:
                                                                                themeColor(
                                                                                    'secondaryText'
                                                                                ),
                                                                            backgroundColor:
                                                                                'rgba(158, 158, 158, 0.14)'
                                                                        }}
                                                                    >
                                                                        <Text
                                                                            style={{
                                                                                ...styles.recommendedText,
                                                                                color: themeColor(
                                                                                    'secondaryText'
                                                                                )
                                                                            }}
                                                                        >
                                                                            {localeString(
                                                                                'views.Settings.PostQuantum.discouragedBadge'
                                                                            )}
                                                                        </Text>
                                                                    </View>
                                                                )}
                                                            </View>
                                                            <Text
                                                                style={{
                                                                    ...styles.protectionSub,
                                                                    color: themeColor(
                                                                        'secondaryText'
                                                                    )
                                                                }}
                                                            >
                                                                {localeString(
                                                                    activeMeta.shortKey
                                                                )}
                                                            </Text>
                                                        </View>
                                                        <CaretRight
                                                            width={18}
                                                            height={18}
                                                            fill={themeColor(
                                                                'secondaryText'
                                                            )}
                                                        />
                                                    </TouchableOpacity>
                                                    {!privateChannel &&
                                                        this.state
                                                            .pqChannelPolicy ===
                                                            'pq_hashcover_tree' && (
                                                            <View
                                                                style={{
                                                                    ...styles.protectionWarnBox,
                                                                    borderColor:
                                                                        themeColor(
                                                                            'warning'
                                                                        )
                                                                }}
                                                            >
                                                                <Text
                                                                    style={{
                                                                        ...styles.protectionWarnText,
                                                                        color: themeColor(
                                                                            'warning'
                                                                        )
                                                                    }}
                                                                >
                                                                    {localeString(
                                                                        'views.Channels.protection.publicLowestFeeWarning'
                                                                    )}
                                                                </Text>
                                                            </View>
                                                        )}
                                                </View>
                                            );
                                        })()}

                                    <Accordion
                                        headerLayout="form"
                                        id="open-channel-advanced"
                                        title={localeString(
                                            'general.advancedSettings'
                                        )}
                                    >
                                        {BackendUtils.supportsChannelCoinControl() && (
                                            <View
                                                style={{
                                                    marginTop: 10,
                                                    marginBottom: 20
                                                }}
                                            >
                                                <UTXOPicker
                                                    onValueChange={
                                                        this.selectUTXOs
                                                    }
                                                    UTXOsStore={UTXOsStore}
                                                />
                                            </View>
                                        )}

                                        {BackendUtils.supportsChannelOpenMinConfs() && (
                                            <>
                                                <Text
                                                    style={{
                                                        ...styles.text,
                                                        color: themeColor(
                                                            'secondaryText'
                                                        )
                                                    }}
                                                >
                                                    {localeString(
                                                        'views.OpenChannel.numConf'
                                                    )}
                                                </Text>
                                                <TextInput
                                                    keyboardType="numeric"
                                                    placeholder={'1'}
                                                    value={
                                                        min_confs?.toString() ??
                                                        ''
                                                    }
                                                    onChangeText={(
                                                        text: string
                                                    ) => {
                                                        const newMinConfs =
                                                            OpenChannelUtils.parseMinConfs(
                                                                text
                                                            );
                                                        this.setState({
                                                            min_confs:
                                                                newMinConfs,
                                                            spend_unconfirmed:
                                                                newMinConfs ===
                                                                0
                                                        });
                                                    }}
                                                    locked={openingChannel}
                                                />
                                            </>
                                        )}

                                        {BackendUtils.isLNDBased() && (
                                            <View style={{ marginTop: 10 }}>
                                                <Text
                                                    style={{
                                                        ...styles.text,
                                                        color: themeColor(
                                                            'secondaryText'
                                                        )
                                                    }}
                                                    infoModalText={localeString(
                                                        'views.OpenChannel.closeAddressExplainer'
                                                    )}
                                                >
                                                    {localeString(
                                                        'views.OpenChannel.closeAddress'
                                                    )}
                                                </Text>
                                                <TextInput
                                                    placeholder={'bc1...'}
                                                    value={close_address}
                                                    onChangeText={(
                                                        text: string
                                                    ) =>
                                                        this.setState({
                                                            close_address: text
                                                        })
                                                    }
                                                    locked={openingChannel}
                                                />
                                            </View>
                                        )}
                                        {implementation !== 'ldk-node' && (
                                            <>
                                                <Text
                                                    style={{
                                                        top: 20,
                                                        color: themeColor(
                                                            'secondaryText'
                                                        )
                                                    }}
                                                >
                                                    {localeString(
                                                        'views.OpenChannel.announceChannel'
                                                    )}
                                                </Text>
                                                <Switch
                                                    value={!privateChannel}
                                                    onValueChange={() =>
                                                        this.setState({
                                                            privateChannel:
                                                                !privateChannel
                                                        })
                                                    }
                                                    disabled={
                                                        simpleTaprootChannel
                                                    }
                                                />
                                            </>
                                        )}

                                        {BackendUtils.isLNDBased() && (
                                            <>
                                                <Text
                                                    style={{
                                                        top: 20,
                                                        color: themeColor(
                                                            'secondaryText'
                                                        )
                                                    }}
                                                >
                                                    {localeString(
                                                        'views.OpenChannel.scidAlias'
                                                    )}
                                                </Text>
                                                <Switch
                                                    value={scidAlias}
                                                    onValueChange={() =>
                                                        this.setState({
                                                            scidAlias:
                                                                !scidAlias
                                                        })
                                                    }
                                                />
                                            </>
                                        )}

                                        {BackendUtils.supportsSimpleTaprootChannels() && (
                                            <>
                                                <Text
                                                    style={{
                                                        top: 20,
                                                        color: themeColor(
                                                            'secondaryText'
                                                        )
                                                    }}
                                                >
                                                    {localeString(
                                                        'views.OpenChannel.simpleTaprootChannel'
                                                    )}
                                                </Text>
                                                <Switch
                                                    value={simpleTaprootChannel}
                                                    onValueChange={() => {
                                                        this.setState({
                                                            simpleTaprootChannel:
                                                                !simpleTaprootChannel
                                                        });

                                                        if (
                                                            !simpleTaprootChannel
                                                        ) {
                                                            this.setState({
                                                                privateChannel:
                                                                    true
                                                            });
                                                        }
                                                    }}
                                                />
                                            </>
                                        )}
                                    </Accordion>
                                </>
                            )}

                            <View style={{ ...styles.button, paddingTop: 20 }}>
                                <Button
                                    title={
                                        connectPeerOnly
                                            ? localeString(
                                                  'views.OpenChannel.connectPeer'
                                              )
                                            : additionalChannels.length > 0
                                            ? localeString(
                                                  'views.OpenChannel.openChannels'
                                              )
                                            : localeString(
                                                  'views.OpenChannel.openChannel'
                                              )
                                    }
                                    icon={{
                                        name: 'swap-horiz',
                                        size: 25,
                                        color: isSubmitDisabled
                                            ? themeColor('secondaryText')
                                            : themeColor('background')
                                    }}
                                    onPress={() => {
                                        this.scrollViewRef.current?.scrollTo({
                                            y: 0,
                                            animated: true
                                        });
                                        // the store records the failure in
                                        // errorMsgPeer before rejecting, so
                                        // swallow it here to keep the
                                        // rejection from going unhandled
                                        connectPeer(
                                            {
                                                ...this.state,
                                                min_confs: min_confs ?? 1,
                                                local_funding_amount:
                                                    satAmount.toString()
                                            },
                                            false,
                                            connectPeerOnly
                                        ).catch(() => {});
                                    }}
                                    disabled={isSubmitDisabled}
                                />
                            </View>

                            {nfcSupported && (
                                <View style={styles.button}>
                                    <Button
                                        title={localeString(
                                            'general.enableNfc'
                                        )}
                                        icon={
                                            <NfcIcon
                                                stroke={themeColor('highlight')}
                                                width={25}
                                                height={25}
                                                style={{ marginRight: 10 }}
                                            />
                                        }
                                        onPress={() => this.scanNfc()}
                                        secondary
                                    />
                                </View>
                            )}
                        </View>
                    </ScrollView>
                )}
                {BackendUtils.supportsP2mr() && (
                    <ModalBox
                        style={{
                            backgroundColor: themeColor('modalBackground'),
                            borderTopLeftRadius: 20,
                            borderTopRightRadius: 20,
                            height: 580,
                            paddingLeft: 20,
                            paddingRight: 20
                        }}
                        swipeToClose={true}
                        backButtonClose={true}
                        position="bottom"
                        ref={this.pqProtectionModalRef}
                    >
                        <ScrollView
                            showsVerticalScrollIndicator={false}
                            contentContainerStyle={{ paddingBottom: 24 }}
                        >
                            <Text
                                style={{
                                    color: themeColor('text'),
                                    fontSize: 22,
                                    fontWeight: 'bold',
                                    paddingTop: 22,
                                    paddingBottom: 14
                                }}
                            >
                                {localeString(
                                    'views.Channels.protection.modalTitle'
                                )}
                            </Text>
                            <ChannelProtectionSelector
                                value={this.state.pqChannelPolicy}
                                isPublic={!privateChannel}
                                showHeader={false}
                                inModal
                                tripwireActive={isTripwireEffectiveActive(
                                    this.props.SettingsStore.settings
                                        ?.postQuantum
                                )}
                                onChange={(nextPolicy) => {
                                    const tripwireActive =
                                        isTripwireEffectiveActive(
                                            this.props.SettingsStore.settings
                                                ?.postQuantum
                                        );
                                    if (
                                        tripwireActive &&
                                        isChannelPolicyWeakened(nextPolicy) &&
                                        this.state.pqChannelPolicy !==
                                            nextPolicy
                                    ) {
                                        this.pqProtectionModalRef.current?.close();
                                        this.setState({
                                            pendingWeakenedPqPolicy: nextPolicy
                                        });
                                        return;
                                    }
                                    this.setState({
                                        pqChannelPolicy: nextPolicy
                                    });
                                    this.pqProtectionModalRef.current?.close();
                                }}
                            />
                        </ScrollView>
                    </ModalBox>
                )}
                <WeakenedSettingConfirmModal
                    isOpen={this.state.pendingWeakenedPqPolicy !== null}
                    testID="open-channel-weakened-confirm-modal"
                    message={
                        this.state.pendingWeakenedPqPolicy === 'classical'
                            ? localeString(
                                  'views.Settings.PostQuantum.tripwire.weakenedChannelClassicalBody'
                              )
                            : localeString(
                                  'views.Settings.PostQuantum.tripwire.weakenedChannelBody'
                              )
                    }
                    onCancel={() =>
                        this.setState({ pendingWeakenedPqPolicy: null })
                    }
                    onConfirm={() => {
                        const nextPolicy = this.state.pendingWeakenedPqPolicy;
                        if (nextPolicy) {
                            this.setState({
                                pendingWeakenedPqPolicy: null,
                                pqChannelPolicy: nextPolicy
                            });
                        } else {
                            this.setState({ pendingWeakenedPqPolicy: null });
                        }
                    }}
                />
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    text: {
        fontFamily: 'Roboto-Regular'
    },
    textWhite: {
        color: 'white',
        fontFamily: 'Roboto-Regular'
    },
    tabTitleStyle: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12
    },
    content: {
        paddingTop: 20,
        paddingBottom: 20,
        paddingLeft: 10,
        paddingRight: 10
    },
    button: {
        paddingTop: 10,
        paddingBottom: 10
    },
    clipboardImport: {
        padding: 10,
        backgroundColor: 'rgba(92, 99,216, 1)',
        color: 'white'
    },
    successContent: {
        flexGrow: 1,
        justifyContent: 'center',
        paddingHorizontal: 20,
        paddingVertical: 30
    },
    successCheckmark: {
        fontSize: 60,
        textAlign: 'center',
        marginBottom: 10,
        fontFamily: 'Roboto-Regular'
    },
    successTitle: {
        fontSize: 22,
        textAlign: 'center',
        fontFamily: 'Roboto-Regular',
        marginBottom: 30
    },
    channelIndex: {
        fontFamily: 'Roboto-Regular',
        fontSize: 14,
        marginTop: 10,
        marginBottom: 2
    },
    successNote: {
        fontSize: 16,
        textAlign: 'center',
        fontFamily: 'Roboto-Regular',
        marginTop: 30,
        paddingHorizontal: 10
    },
    successButtons: {
        width: '100%',
        gap: 15,
        paddingBottom: 15,
        paddingHorizontal: 10
    },
    protectionCard: {
        flexDirection: 'row',
        alignItems: 'center',
        borderWidth: 1,
        borderRadius: 8,
        padding: 14
    },
    protectionTitleRow: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        marginBottom: 4
    },
    protectionTitle: {
        fontFamily: 'Roboto-Bold',
        fontSize: 16,
        marginRight: 8
    },
    recommendedPill: {
        borderWidth: 1,
        borderRadius: 999,
        paddingHorizontal: 8,
        paddingVertical: 2,
        backgroundColor: 'rgba(63, 175, 104, 0.14)'
    },
    recommendedText: {
        fontFamily: 'Roboto-Medium',
        fontSize: 11
    },
    protectionSub: {
        fontFamily: 'Roboto-Regular',
        fontSize: 13
    },
    protectionWarnBox: {
        borderWidth: 1,
        borderRadius: 8,
        padding: 10,
        marginTop: 8,
        backgroundColor: 'rgba(245, 166, 35, 0.12)'
    },
    protectionWarnText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 12,
        lineHeight: 17
    }
});
