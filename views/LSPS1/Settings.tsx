import * as React from 'react';
import { inject, observer } from 'mobx-react';
import { FlatList, View, Text, Alert } from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import RNRestart from 'react-native-restart';

import Button from '../../components/Button';
import Header from '../../components/Header';
import Screen from '../../components/Screen';
import TextInput from '../../components/TextInput';

import BackendUtils from '../../utils/BackendUtils';
import { IN_APP_RESTART } from '../../utils/InAppRestartUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';

import LSPStore from '../../stores/LSPStore';
import NodeInfoStore from '../../stores/NodeInfoStore';
import SettingsStore, {
    DEFAULT_LSPS1_PUBKEY_MAINNET,
    DEFAULT_LSPS1_PUBKEY_TESTNET,
    DEFAULT_LSPS1_PUBKEY_MUTINYNET,
    DEFAULT_LSPS1_PUBKEY_SHRINCSNET,
    DEFAULT_LSPS1_HOST_MAINNET,
    DEFAULT_LSPS1_HOST_TESTNET,
    DEFAULT_LSPS1_HOST_MUTINYNET,
    DEFAULT_LSPS1_HOST_SHRINCSNET,
    DEFAULT_LSPS1_REST_MAINNET,
    DEFAULT_LSPS1_REST_TESTNET,
    DEFAULT_LSPS1_REST_MUTINYNET,
    DEFAULT_LSPS1_REST_SHRINCSNET,
    DEFAULT_LSPS1_MLKEM_PUBKEY_SHRINCSNET,
    getLspConfigForNetwork
} from '../../stores/SettingsStore';

import Olympus from '../../assets/images/SVG/Olympus.svg';

interface LSPS1SettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    LSPStore: LSPStore;
    NodeInfoStore: NodeInfoStore;
    SettingsStore: SettingsStore;
}

interface LSPS1SettingsState {
    pubkey: string;
    host: string;
    restHost: string;
    mlkemPubkey: string;
    lsps1Token: string;
    // Track original values for native LSPS1 to detect changes
    originalPubkey: string;
    originalHost: string;
    originalMlkemPubkey: string;
    originalToken: string;
    nativeSettingsChanged: boolean;
}

@inject('LSPStore', 'NodeInfoStore', 'SettingsStore')
@observer
export default class LSPS1Settings extends React.Component<
    LSPS1SettingsProps,
    LSPS1SettingsState
> {
    constructor(props: LSPS1SettingsProps) {
        super(props);
        this.state = {
            pubkey: '',
            host: '',
            restHost: '',
            mlkemPubkey: '',
            lsps1Token: '',
            originalPubkey: '',
            originalHost: '',
            originalMlkemPubkey: '',
            originalToken: '',
            nativeSettingsChanged: false
        };
    }

    async componentDidMount() {
        const { LSPStore, SettingsStore } = this.props;
        const { getSettings } = SettingsStore;
        const settings = await getSettings();

        const pubkey = LSPStore.getLSPSPubkey();
        const host = LSPStore.getLSPSHost();
        const mlkemPubkey = LSPStore.getLSPSMlkemPubkey();
        const token = settings?.lsps1Token || '';

        this.setState({
            pubkey,
            host,
            restHost: LSPStore.getLSPS1Rest(),
            mlkemPubkey,
            lsps1Token: token,
            originalPubkey: pubkey,
            originalHost: host,
            originalMlkemPubkey: mlkemPubkey,
            originalToken: token
        });
    }

    checkNativeSettingsChanged = () => {
        const {
            pubkey,
            host,
            mlkemPubkey,
            lsps1Token,
            originalPubkey,
            originalHost,
            originalMlkemPubkey,
            originalToken
        } = this.state;
        const changed =
            pubkey !== originalPubkey ||
            host !== originalHost ||
            mlkemPubkey !== originalMlkemPubkey ||
            lsps1Token !== originalToken;
        this.setState({ nativeSettingsChanged: changed });
    };

    showRestartPrompt = () => {
        Alert.alert(
            localeString('views.LSPS1.restartRequired'),
            localeString('views.LSPS1.restartRequiredDescription'),
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel'
                },
                {
                    text: localeString('views.LSPS1.restartNow'),
                    onPress: () => RNRestart.restart(IN_APP_RESTART)
                }
            ]
        );
    };

    handleReset = async () => {
        const { nodeInfo } = this.props.NodeInfoStore!;
        const { settings } = this.props.SettingsStore;
        const defaults = getLspConfigForNetwork(
            {
                ...settings,
                lsps1RestMainnet: DEFAULT_LSPS1_REST_MAINNET,
                lsps1RestTestnet: DEFAULT_LSPS1_REST_TESTNET,
                lsps1RestMutinynet: DEFAULT_LSPS1_REST_MUTINYNET,
                lsps1RestShrincsnet: DEFAULT_LSPS1_REST_SHRINCSNET,
                lsps1PubkeyMainnet: DEFAULT_LSPS1_PUBKEY_MAINNET,
                lsps1PubkeyTestnet: DEFAULT_LSPS1_PUBKEY_TESTNET,
                lsps1PubkeyMutinynet: DEFAULT_LSPS1_PUBKEY_MUTINYNET,
                lsps1PubkeyShrincsnet: DEFAULT_LSPS1_PUBKEY_SHRINCSNET,
                lsps1HostMainnet: DEFAULT_LSPS1_HOST_MAINNET,
                lsps1HostTestnet: DEFAULT_LSPS1_HOST_TESTNET,
                lsps1HostMutinynet: DEFAULT_LSPS1_HOST_MUTINYNET,
                lsps1HostShrincsnet: DEFAULT_LSPS1_HOST_SHRINCSNET,
                lsps1MlkemPubkeyShrincsnet:
                    DEFAULT_LSPS1_MLKEM_PUBKEY_SHRINCSNET
            },
            nodeInfo
        );
        this.setState({
            pubkey: defaults.lsps1Pubkey,
            host: defaults.lsps1Host,
            restHost: defaults.lsps1Rest,
            mlkemPubkey: defaults.lsps1MlkemPubkey || '',
            lsps1Token: ''
        });
        await this.props.SettingsStore.updateSettings({
            lsps1RestMainnet: DEFAULT_LSPS1_REST_MAINNET,
            lsps1RestTestnet: DEFAULT_LSPS1_REST_TESTNET,
            lsps1RestMutinynet: DEFAULT_LSPS1_REST_MUTINYNET,
            lsps1RestShrincsnet: DEFAULT_LSPS1_REST_SHRINCSNET,
            lsps1PubkeyMainnet: DEFAULT_LSPS1_PUBKEY_MAINNET,
            lsps1PubkeyTestnet: DEFAULT_LSPS1_PUBKEY_TESTNET,
            lsps1PubkeyMutinynet: DEFAULT_LSPS1_PUBKEY_MUTINYNET,
            lsps1PubkeyShrincsnet: DEFAULT_LSPS1_PUBKEY_SHRINCSNET,
            lsps1HostMainnet: DEFAULT_LSPS1_HOST_MAINNET,
            lsps1HostTestnet: DEFAULT_LSPS1_HOST_TESTNET,
            lsps1HostMutinynet: DEFAULT_LSPS1_HOST_MUTINYNET,
            lsps1HostShrincsnet: DEFAULT_LSPS1_HOST_SHRINCSNET,
            lsps1MlkemPubkeyShrincsnet: DEFAULT_LSPS1_MLKEM_PUBKEY_SHRINCSNET,
            lsps1Token: ''
        });
    };

    render() {
        const {
            pubkey,
            host,
            restHost,
            mlkemPubkey,
            lsps1Token,
            nativeSettingsChanged
        } = this.state;
        const { navigation, SettingsStore, NodeInfoStore } = this.props;
        const { updateSettings } = SettingsStore;
        const { nodeInfo } = NodeInfoStore;

        const lspConfig = getLspConfigForNetwork(
            SettingsStore.settings,
            nodeInfo
        );
        const isMutinynet = nodeInfo?.isMutinynet;
        const isShrincsnet = nodeInfo?.isShrincsnet;
        const isTestNet = nodeInfo?.isTestNet;

        const isOlympusPubkey = pubkey === lspConfig.defaultPubkey;
        const isOlympusCustom =
            isOlympusPubkey && host === lspConfig.defaultLsps1Host;
        const isOlympusRestMatch = restHost === lspConfig.defaultLsps1Rest;

        // Branding answers for the transport LSPS1 will actually use, in the
        // same priority order as LSPStore.isOlympus. The pubkey alone
        // identifies the node on the peer transports; the host is only where
        // it is reached. Networks with no default pubkey are never Olympus.
        const isOlympus =
            !!lspConfig.defaultPubkey &&
            (BackendUtils.supportsLSPS1native()
                ? isOlympusPubkey
                : BackendUtils.supportsLSPS1rest()
                ? !!lspConfig.defaultLsps1Rest && isOlympusRestMatch
                : BackendUtils.supportsLSPScustomMessage() && isOlympusPubkey);

        // The reset button, in contrast, has to stay visible until every
        // field the backend uses is back at its default.
        const isDefaultConfig =
            (!(
                BackendUtils.supportsLSPScustomMessage() ||
                BackendUtils.supportsLSPS1native()
            ) ||
                isOlympusCustom) &&
            (!BackendUtils.supportsLSPS1rest() || isOlympusRestMatch) &&
            (!isShrincsnet ||
                mlkemPubkey === DEFAULT_LSPS1_MLKEM_PUBKEY_SHRINCSNET) &&
            lsps1Token === '';

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: `${localeString(
                            'view.Settings.LSPServicesList.lsps1'
                        )}`,
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <View style={{ flex: 1, padding: 12 }}>
                    {BackendUtils.supportsLSPS1native() && (
                        <>
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 14,
                                    fontFamily: 'Roboto-Regular',
                                    marginBottom: 16
                                }}
                            >
                                {localeString(
                                    'views.LSPS1.nativeLsps1Description'
                                )}
                            </Text>
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 16
                                }}
                            >
                                {localeString('views.OpenChannel.nodePubkey')}
                            </Text>
                            <TextInput
                                value={pubkey}
                                placeholder={'0A...'}
                                onChangeText={async (text: string) => {
                                    this.setState(
                                        { pubkey: text },
                                        this.checkNativeSettingsChanged
                                    );
                                    await updateSettings(
                                        isShrincsnet
                                            ? { lsps1PubkeyShrincsnet: text }
                                            : isMutinynet
                                            ? { lsps1PubkeyMutinynet: text }
                                            : isTestNet
                                            ? { lsps1PubkeyTestnet: text }
                                            : { lsps1PubkeyMainnet: text }
                                    );
                                }}
                            />

                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 16,
                                    marginTop: 12
                                }}
                            >
                                {localeString('views.OpenChannel.host')}
                            </Text>
                            <TextInput
                                value={host}
                                placeholder={localeString(
                                    'views.OpenChannel.hostPort'
                                )}
                                onChangeText={async (text: string) => {
                                    this.setState(
                                        { host: text },
                                        this.checkNativeSettingsChanged
                                    );
                                    await updateSettings(
                                        isShrincsnet
                                            ? { lsps1HostShrincsnet: text }
                                            : isMutinynet
                                            ? { lsps1HostMutinynet: text }
                                            : isTestNet
                                            ? { lsps1HostTestnet: text }
                                            : { lsps1HostMainnet: text }
                                    );
                                }}
                                autoCapitalize="none"
                                autoCorrect={false}
                                keyboardType="url"
                            />

                            {isShrincsnet && (
                                <>
                                    <Text
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontSize: 16,
                                            marginTop: 12
                                        }}
                                    >
                                        {localeString(
                                            'views.LSPS1.mlkemPubkey'
                                        )}
                                    </Text>
                                    <TextInput
                                        value={mlkemPubkey}
                                        placeholder={localeString(
                                            'views.LSPS1.mlkemPubkeyPlaceholder'
                                        )}
                                        onChangeText={async (text: string) => {
                                            this.setState(
                                                { mlkemPubkey: text },
                                                this.checkNativeSettingsChanged
                                            );
                                            await updateSettings({
                                                lsps1MlkemPubkeyShrincsnet: text
                                            });
                                        }}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                    />
                                </>
                            )}

                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 16,
                                    marginTop: 12
                                }}
                            >
                                {localeString('general.discountCode')}
                            </Text>
                            <TextInput
                                value={lsps1Token}
                                onChangeText={async (text: string) => {
                                    this.setState(
                                        { lsps1Token: text },
                                        this.checkNativeSettingsChanged
                                    );
                                    await updateSettings({ lsps1Token: text });
                                }}
                                autoCapitalize="none"
                            />

                            {nativeSettingsChanged && (
                                <Button
                                    containerStyle={{ paddingTop: 20 }}
                                    title={localeString(
                                        'views.LSPS1.restartToApply'
                                    )}
                                    onPress={this.showRestartPrompt}
                                    warning
                                />
                            )}

                            {!isDefaultConfig && (
                                <Button
                                    containerStyle={{ paddingTop: 20 }}
                                    title={localeString('general.reset')}
                                    onPress={async () => {
                                        await this.handleReset();
                                        this.checkNativeSettingsChanged();
                                    }}
                                />
                            )}
                        </>
                    )}
                    {BackendUtils.supportsLSPScustomMessage() && (
                        <>
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 16
                                }}
                            >
                                {localeString('views.OpenChannel.nodePubkey')}
                            </Text>
                            <TextInput
                                value={pubkey}
                                placeholder={'0A...'}
                                onChangeText={async (text: string) => {
                                    this.setState({ pubkey: text });
                                    await updateSettings(
                                        isShrincsnet
                                            ? {
                                                  lsps1PubkeyShrincsnet: text
                                              }
                                            : nodeInfo?.isTestNet
                                            ? {
                                                  lsps1PubkeyTestnet: text
                                              }
                                            : {
                                                  lsps1PubkeyMainnet: text
                                              }
                                    );
                                }}
                            />

                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 16,
                                    marginTop: 12
                                }}
                            >
                                {localeString('views.OpenChannel.host')}
                            </Text>
                            <TextInput
                                value={host}
                                placeholder={localeString(
                                    'views.OpenChannel.hostPort'
                                )}
                                onChangeText={async (text: string) => {
                                    this.setState({ host: text });
                                    await updateSettings(
                                        isShrincsnet
                                            ? {
                                                  lsps1HostShrincsnet: text
                                              }
                                            : nodeInfo?.isTestNet
                                            ? {
                                                  lsps1HostTestnet: text
                                              }
                                            : {
                                                  lsps1HostMainnet: text
                                              }
                                    );
                                }}
                                autoCapitalize="none"
                                autoCorrect={false}
                                keyboardType="url"
                            />
                        </>
                    )}
                    {BackendUtils.supportsLSPS1rest() && (
                        <>
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 16,
                                    marginTop: 12
                                }}
                            >
                                {localeString('general.lsp')}
                            </Text>
                            <TextInput
                                value={restHost}
                                placeholder={lspConfig.lsps1Rest}
                                onChangeText={async (text: string) => {
                                    this.setState({ restHost: text });
                                    await updateSettings(
                                        isShrincsnet
                                            ? { lsps1RestShrincsnet: text }
                                            : isMutinynet
                                            ? { lsps1RestMutinynet: text }
                                            : isTestNet
                                            ? { lsps1RestTestnet: text }
                                            : { lsps1RestMainnet: text }
                                    );
                                }}
                                autoCapitalize="none"
                                autoCorrect={false}
                                keyboardType="url"
                            />
                        </>
                    )}
                    {!BackendUtils.supportsLSPS1native() && (
                        <>
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 16,
                                    marginTop: 12
                                }}
                            >
                                {localeString('general.discountCode')}
                            </Text>
                            <TextInput
                                value={lsps1Token}
                                onChangeText={async (text: string) => {
                                    this.setState({ lsps1Token: text });
                                    await updateSettings({
                                        lsps1Token: text
                                    });
                                }}
                                autoCapitalize="none"
                            />
                        </>
                    )}

                    {!BackendUtils.supportsLSPS1native() &&
                        !isDefaultConfig && (
                            <Button
                                containerStyle={{ paddingTop: 30 }}
                                title={localeString('general.reset')}
                                onPress={() => this.handleReset()}
                            />
                        )}
                </View>
                <View style={{ marginBottom: 15 }}>
                    <View style={{ marginBottom: 10 }}>
                        {isOlympus && (
                            <View style={{ alignSelf: 'center' }}>
                                <Olympus fill={themeColor('text')} />
                            </View>
                        )}
                    </View>
                    <FlatList
                        data={[
                            {
                                label: localeString(
                                    'views.LSPS1.purchaseInbound'
                                ),
                                nav: 'LSPS1'
                            },
                            {
                                label: localeString('views.LSPS1.lsps1Spec'),
                                url: 'https://github.com/BitcoinAndLightningLayerSpecs/lsp/blob/main/LSPS1/README.md'
                            }
                        ]}
                        renderItem={({ item }) => (
                            <ListItem
                                containerStyle={{
                                    borderBottomWidth: 0,
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() => {
                                    if (item.nav) navigation.navigate(item.nav);
                                    if (item.url) UrlUtils.goToUrl(item.url);
                                }}
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {item.label}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        )}
                        keyExtractor={(item, index) => `${item.label}-${index}`}
                        ItemSeparatorComponent={() => (
                            <View
                                style={{
                                    height: 1,
                                    backgroundColor: themeColor('separator')
                                }}
                            />
                        )}
                    />
                </View>
            </Screen>
        );
    }
}
