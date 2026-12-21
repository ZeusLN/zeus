import * as React from 'react';
import { FlatList, StyleSheet, Text, View } from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../components/Button';
import Header from '../../components/Header';
import Screen from '../../components/Screen';
import Switch from '../../components/Switch';
import TextInput from '../../components/TextInput';

import NodeInfoStore from '../../stores/NodeInfoStore';
import SettingsStore, {
    DEFAULT_LSP_MAINNET,
    DEFAULT_LSP_TESTNET,
    DEFAULT_LSP_MUTINYNET,
    DEFAULT_LSP_SHRINCSNET,
    getLspConfigForNetwork
} from '../../stores/SettingsStore';

import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';

interface LSPProps {
    navigation: NativeStackNavigationProp<any, any>;
    NodeInfoStore: NodeInfoStore;
    SettingsStore: SettingsStore;
}

interface LSPState {
    enableLSP: boolean | undefined;
    lsp: string;
    accessKey: string;
    requestSimpleTaproot: boolean;
}

@inject('NodeInfoStore', 'SettingsStore')
@observer
export default class LSP extends React.Component<LSPProps, LSPState> {
    // the last discount code entered and the host it was entered for, so
    // editing the host back restores it
    private savedAccessKey: string;
    private savedAccessKeyHost: string;

    constructor(props: LSPProps) {
        super(props);

        const { SettingsStore, NodeInfoStore } = this.props;
        const { settings } = SettingsStore;

        this.state = {
            enableLSP: settings.enableLSP ?? true,
            lsp: getLspConfigForNetwork(settings, NodeInfoStore!.nodeInfo)
                .flowHost,
            accessKey: settings.lspAccessKey ?? '',
            requestSimpleTaproot: settings?.requestSimpleTaproot ?? false
        };
        this.savedAccessKey = this.state.accessKey;
        this.savedAccessKeyHost = this.state.lsp ?? '';
    }

    render() {
        const { navigation, NodeInfoStore, SettingsStore } = this.props;
        const { enableLSP, lsp, accessKey, requestSimpleTaproot } = this.state;
        const { updateSettings, certVerification, settings }: any =
            SettingsStore;
        const { nodes, selectedNode } = settings;
        const { nodeInfo } = NodeInfoStore;

        const lspConfig = getLspConfigForNetwork(settings, nodeInfo);
        const isMutinynet = nodeInfo?.isMutinynet;
        const isShrincsnet = nodeInfo?.isShrincsnet;
        const isTestNet = nodeInfo?.isTestNet;

        // The checklist is about the node. A missing host is set below
        const {
            nodeNotConfigured: flowLspNotConfigured,
            zeroConfConfig,
            scidAlias,
            zeroConf
        } = NodeInfoStore.flowLspNotConfigured();

        const showReset: boolean =
            !enableLSP ||
            accessKey !== '' ||
            (BackendUtils.supportsSimpleTaprootChannels() &&
                requestSimpleTaproot) ||
            lsp !== lspConfig.defaultFlowHost;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString(
                            'view.Settings.LSPServicesList.flow2'
                        ),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <View style={{ flex: 1 }}>
                    {flowLspNotConfigured ? (
                        <>
                            <ListItem containerStyle={styles.listItem}>
                                <Text style={{ color: themeColor('text') }}>
                                    {localeString(
                                        'views.Settings.LSP.toProceed'
                                    )}
                                </Text>
                            </ListItem>
                            <ListItem
                                containerStyle={{
                                    borderBottomWidth: 0,
                                    backgroundColor: 'transparent'
                                }}
                            >
                                <Text>{zeroConf ? '✅' : '❌'}</Text>
                                <Text style={{ color: themeColor('text') }}>
                                    {localeString(
                                        'views.Settings.LSP.zeroConfChans'
                                    )}
                                </Text>
                            </ListItem>
                            <ListItem containerStyle={styles.listItem}>
                                <Text>{scidAlias ? '✅' : '❌'}</Text>
                                <Text style={{ color: themeColor('text') }}>
                                    {localeString('views.Channel.aliasScids')}
                                </Text>
                            </ListItem>
                            <ListItem containerStyle={styles.listItem}>
                                <Text>{certVerification ? '✅' : '❌'}</Text>
                                <Text style={{ color: themeColor('text') }}>
                                    {localeString(
                                        'views.Settings.AddEditNode.certificateVerification'
                                    )}
                                </Text>
                            </ListItem>
                            <View style={styles.buttons}>
                                {!zeroConfConfig && (
                                    <View style={styles.button}>
                                        <Button
                                            title={localeString(
                                                'views.Settings.LSP.learn0confConfig'
                                            )}
                                            onPress={() =>
                                                UrlUtils.goToUrl(
                                                    'https://github.com/lightningnetwork/lnd/blob/master/docs/zero_conf_channels.md'
                                                )
                                            }
                                        />
                                    </View>
                                )}
                                {!certVerification && (
                                    <View style={styles.button}>
                                        <Button
                                            title={localeString(
                                                'views.Settings.LSP.enableCertificateVerification'
                                            )}
                                            onPress={() =>
                                                navigation.navigate(
                                                    'WalletConfiguration',
                                                    {
                                                        node: nodes[
                                                            selectedNode || 0
                                                        ],
                                                        index:
                                                            selectedNode || 0,
                                                        active: true,
                                                        saved: true
                                                    }
                                                )
                                            }
                                        />
                                    </View>
                                )}
                            </View>
                        </>
                    ) : (
                        <>
                            <ListItem containerStyle={styles.listItem}>
                                <ListItem.Title
                                    style={{
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.LSP.enableLSP'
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
                                        value={enableLSP ?? true}
                                        onValueChange={async () => {
                                            this.setState({
                                                enableLSP: !enableLSP
                                            });
                                            await updateSettings({
                                                enableLSP: !enableLSP
                                            });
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
                                        'views.Settings.LSP.enableLSP.subtitle'
                                    )}
                                </Text>
                            </View>
                            <View
                                style={{
                                    paddingTop: 5,
                                    paddingBottom: 5,
                                    paddingLeft: 15,
                                    paddingRight: 15
                                }}
                            >
                                <Text
                                    style={{
                                        fontFamily: 'Roboto-Regular',
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString('general.lsp')}
                                </Text>
                                <TextInput
                                    value={lsp}
                                    onChangeText={async (text: string) => {
                                        // the discount code was issued for
                                        // its host; don't send it to
                                        // another one
                                        const nextAccessKey =
                                            text.trim() ===
                                            this.savedAccessKeyHost.trim()
                                                ? this.savedAccessKey
                                                : '';
                                        const accessKeyChanged =
                                            nextAccessKey !==
                                            this.state.accessKey;
                                        this.setState({
                                            lsp: text,
                                            accessKey: nextAccessKey
                                        });
                                        await updateSettings({
                                            ...(isShrincsnet
                                                ? { lspShrincsnet: text }
                                                : isMutinynet
                                                ? { lspMutinynet: text }
                                                : isTestNet
                                                ? { lspTestnet: text }
                                                : { lspMainnet: text }),
                                            ...(accessKeyChanged && {
                                                lspAccessKey: nextAccessKey
                                            })
                                        });
                                    }}
                                    locked={!enableLSP}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    keyboardType="url"
                                />
                            </View>
                            <View
                                style={{
                                    paddingTop: 5,
                                    paddingBottom: 5,
                                    paddingLeft: 15,
                                    paddingRight: 15
                                }}
                            >
                                <Text
                                    style={{
                                        fontFamily: 'Roboto-Regular',
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {`${localeString('general.discountCode')}`}
                                </Text>
                                <TextInput
                                    value={accessKey}
                                    onChangeText={async (text: string) => {
                                        this.savedAccessKey = text;
                                        this.savedAccessKeyHost =
                                            this.state.lsp;
                                        this.setState({ accessKey: text });
                                        await updateSettings({
                                            lspAccessKey: text
                                        });
                                    }}
                                    locked={!enableLSP}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                />
                            </View>
                            {BackendUtils.supportsSimpleTaprootChannels() && (
                                <ListItem containerStyle={styles.listItem}>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.LSP.requestSimpleTaproot'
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
                                            value={requestSimpleTaproot}
                                            onValueChange={async () => {
                                                this.setState({
                                                    requestSimpleTaproot:
                                                        !requestSimpleTaproot
                                                });
                                                await updateSettings({
                                                    requestSimpleTaproot:
                                                        !requestSimpleTaproot
                                                });
                                            }}
                                        />
                                    </View>
                                </ListItem>
                            )}

                            {showReset && (
                                <View style={{ marginTop: 20 }}>
                                    <Button
                                        title={localeString('general.reset')}
                                        accessibilityLabel={localeString(
                                            'general.reset'
                                        )}
                                        onPress={async () => {
                                            // The host the settings below
                                            // resolve to, as showReset reads
                                            // it: none on regtest and signet
                                            const defaultLsp =
                                                lspConfig.defaultFlowHost;
                                            this.savedAccessKey = '';
                                            this.savedAccessKeyHost =
                                                defaultLsp;
                                            this.setState({
                                                enableLSP: true,
                                                lsp: defaultLsp,
                                                accessKey: '',
                                                requestSimpleTaproot: false
                                            });
                                            await updateSettings({
                                                enableLSP: true,
                                                lspMainnet: DEFAULT_LSP_MAINNET,
                                                lspTestnet: DEFAULT_LSP_TESTNET,
                                                lspMutinynet:
                                                    DEFAULT_LSP_MUTINYNET,
                                                lspShrincsnet:
                                                    DEFAULT_LSP_SHRINCSNET,
                                                lspAccessKey: '',
                                                requestSimpleTaproot: false
                                            });
                                        }}
                                    />
                                </View>
                            )}
                        </>
                    )}
                </View>
                {!flowLspNotConfigured && (
                    <View style={{ marginBottom: 15 }}>
                        <FlatList
                            data={[
                                {
                                    label: localeString(
                                        'views.Settings.LSP.createWrappedInvoice'
                                    ),
                                    nav: 'Receive',
                                    params: {
                                        forceLsp: true,
                                        selectedIndex: 1
                                    }
                                },
                                {
                                    label: localeString(
                                        'views.LspExplanationOverview.title'
                                    ),
                                    nav: 'LspExplanationOverview'
                                },
                                {
                                    label: localeString(
                                        'views.Settings.LSP.flow2'
                                    ),
                                    url: 'https://docs.zeusln.com/lsp/services/flow#api'
                                }
                            ]}
                            renderItem={({ item }) => (
                                <ListItem
                                    containerStyle={{
                                        borderBottomWidth: 0,
                                        backgroundColor: 'transparent'
                                    }}
                                    onPress={() => {
                                        if (item.nav)
                                            navigation.navigate(
                                                item.nav,
                                                item.params
                                            );
                                        if (item.url)
                                            UrlUtils.goToUrl(item.url);
                                    }}
                                >
                                    <ListItem.Content>
                                        <ListItem.Title
                                            style={{
                                                color: themeColor(
                                                    'secondaryText'
                                                ),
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
                            keyExtractor={(item, index) =>
                                `${item.label}-${index}`
                            }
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
                )}
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    listItem: {
        borderBottomWidth: 0,
        backgroundColor: 'transparent'
    },
    buttons: {
        marginTop: 20
    },
    button: {
        margin: 10
    }
});
