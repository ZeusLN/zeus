import * as React from 'react';
import { Platform, ScrollView, TouchableOpacity, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import StealthIcon from '../../assets/images/SVG/Hidden.svg';
import ForwardIcon from '../../assets/images/SVG/Caret Right-3.svg';

import SettingsStore, {
    BLOCK_EXPLORER_KEYS,
    DEFAULT_MEMPOOL_INSTANCE,
    MEMPOOL_INSTANCE_KEYS
} from '../../stores/SettingsStore';
import { alertStore } from '../../stores/Stores';
import { localeString } from '../../utils/LocaleUtils';
import { TEST_IDS } from '../../utils/TestIds';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';

import DropdownSetting from '../../components/DropdownSetting';
import Header from '../../components/Header';
import Screen from '../../components/Screen';
import Switch from '../../components/Switch';
import Text from '../../components/Text';
import TextInput from '../../components/TextInput';

interface PrivacyProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface PrivacyState {
    selectedPrivacy: string;
    search: string;
    defaultBlockExplorer: string;
    customBlockExplorer: string;
    clipboard: boolean;
    lurkerMode: boolean;
    enableMempoolRates: boolean;
    mempoolInstance: string;
    customMempoolInstance: string;
}

@inject('SettingsStore')
@observer
export default class Privacy extends React.Component<
    PrivacyProps,
    PrivacyState
> {
    state = {
        selectedPrivacy: '',
        search: '',
        defaultBlockExplorer: 'mempool.space',
        customBlockExplorer: '',
        clipboard: false,
        lurkerMode: false,
        enableMempoolRates: false,
        mempoolInstance: DEFAULT_MEMPOOL_INSTANCE,
        customMempoolInstance: ''
    };

    // The custom URLs as stored when the screen opened. Every prefix of a
    // typed URL is valid and may already be written, so an invalid final
    // value writes these back rather than leaving a prefix's host in use.
    // A valid URL written later in the same visit is also replaced by
    // these: the store cannot tell it from a prefix, so restoring the
    // last written value instead would bring back #4974.
    // Undefined until settings load.
    private savedCustomUrls?: {
        customBlockExplorer: string;
        customMempoolInstance: string;
    };

    async componentDidMount() {
        const { SettingsStore } = this.props;
        const { getSettings } = SettingsStore;
        const settings = await getSettings();

        this.savedCustomUrls = {
            customBlockExplorer: settings.privacy?.customBlockExplorer || '',
            customMempoolInstance: settings.privacy?.customMempoolInstance || ''
        };

        // Values saved before these fields required a scheme are stored as
        // bare hosts, which every consumer already resolves as https. Show
        // the effective URL rather than flagging a working setting as
        // invalid; storage is left alone until the user edits the field.
        this.setState({
            defaultBlockExplorer:
                (settings.privacy && settings.privacy.defaultBlockExplorer) ||
                'mempool.space',
            customBlockExplorer: UrlUtils.withScheme(
                (settings.privacy && settings.privacy.customBlockExplorer) || ''
            ),
            clipboard:
                (settings.privacy && settings.privacy.clipboard) || false,
            lurkerMode:
                (settings.privacy && settings.privacy.lurkerMode) || false,
            enableMempoolRates:
                (settings.privacy && settings.privacy.enableMempoolRates) ||
                false,
            mempoolInstance:
                (settings.privacy && settings.privacy.mempoolInstance) ||
                DEFAULT_MEMPOOL_INSTANCE,
            customMempoolInstance: UrlUtils.withScheme(
                (settings.privacy && settings.privacy.customMempoolInstance) ||
                    ''
            )
        });
    }

    componentWillUnmount() {
        // 'Custom' with no saved URL makes every consumer fall back to the
        // default preset, so leaving it selected would misrepresent the
        // instance actually in use. Revert the dropdown on the way out.
        // The custom URL inputs are debounced and every write is queued,
        // so decide against the group as it is inside the queue. State
        // holds the latest dropdown choice, so it rules out the write
        // when neither dropdown is on 'Custom'.
        //
        // A valid URL in state has been written or is queued by the
        // flush, so a dropdown showing one needs no fallback and the
        // check can be skipped.
        const { SettingsStore } = this.props;
        const {
            defaultBlockExplorer,
            customBlockExplorer,
            mempoolInstance,
            customMempoolInstance
        } = this.state;
        SettingsStore.flushPendingSettings();
        const hasCustomUrl = (url: string) =>
            !!url.trim() && this.isValidCustomUrl(url);
        if (
            (defaultBlockExplorer !== 'Custom' ||
                hasCustomUrl(customBlockExplorer)) &&
            (mempoolInstance !== 'Custom' ||
                hasCustomUrl(customMempoolInstance))
        ) {
            return;
        }
        SettingsStore.updateSettingsGroup('privacy', (privacy) =>
            Privacy.customFallbacks(privacy)
        );
    }

    static customFallbacks(privacy: any = {}): any {
        const updates: any = {};

        if (
            privacy.defaultBlockExplorer === 'Custom' &&
            !(privacy.customBlockExplorer || '').trim()
        ) {
            updates.defaultBlockExplorer = 'mempool.space';
        }
        if (
            privacy.mempoolInstance === 'Custom' &&
            !(privacy.customMempoolInstance || '').trim()
        ) {
            updates.mempoolInstance = DEFAULT_MEMPOOL_INSTANCE;
        }

        return updates;
    }

    // Both fields require a full http(s) URL, matching the other custom
    // server settings. The block explorer's optional '#mempool.space'
    // convention hint parses as a URL fragment, and is only honored by
    // goToBlockExplorer when a scheme is present anyway.
    isValidCustomUrl = (text: string): boolean => {
        const trimmed = text.trim();
        return trimmed === '' || UrlUtils.isValidUrl(trimmed);
    };

    handleMempoolInstanceChange = async (value: string) => {
        const changed = value !== this.state.mempoolInstance;
        this.setState({ mempoolInstance: value });
        if (changed) alertStore.clearMempoolError();
        await this.props.SettingsStore.updateSettingsGroup('privacy', {
            mempoolInstance: value
        });
    };

    handleCustomMempoolUrlChange = (text: string) => {
        this.setState({ customMempoolInstance: text });
        if (!this.isValidCustomUrl(text)) {
            this.restoreSavedCustomUrl('customMempoolInstance');
            return;
        }
        this.props.SettingsStore.updateSettingsGroupDebounced('privacy', {
            customMempoolInstance: text
        });
        alertStore.clearMempoolError();
    };

    restoreSavedCustomUrl = (
        field: 'customBlockExplorer' | 'customMempoolInstance'
    ) => {
        if (!this.savedCustomUrls) return;
        this.props.SettingsStore.updateSettingsGroupDebounced('privacy', {
            [field]: this.savedCustomUrls[field]
        });
    };

    renderSeparator = () => (
        <View
            style={{
                height: 1,
                backgroundColor: themeColor('separator')
            }}
        />
    );

    render() {
        const { navigation, SettingsStore } = this.props;
        const {
            defaultBlockExplorer,
            customBlockExplorer,
            clipboard,
            lurkerMode,
            enableMempoolRates,
            mempoolInstance,
            customMempoolInstance
        } = this.state;
        const { updateSettingsGroup, updateSettingsGroupDebounced } =
            SettingsStore;

        const customBlockExplorerError =
            !this.isValidCustomUrl(customBlockExplorer);
        const customMempoolInstanceError = !this.isValidCustomUrl(
            customMempoolInstance
        );

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Settings.Privacy.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <ScrollView
                    style={{ flex: 1, paddingHorizontal: 15, marginTop: 5 }}
                    keyboardShouldPersistTaps="handled"
                >
                    <DropdownSetting
                        testID={TEST_IDS.privacy.blockExplorerDropdown}
                        title={localeString(
                            'views.Settings.Privacy.blockExplorer'
                        )}
                        selectedValue={defaultBlockExplorer}
                        onValueChange={async (value: string) => {
                            this.setState({
                                defaultBlockExplorer: value
                            });
                            await updateSettingsGroup('privacy', {
                                defaultBlockExplorer: value
                            });
                        }}
                        values={BLOCK_EXPLORER_KEYS}
                    />

                    {defaultBlockExplorer === 'Custom' && (
                        <>
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontFamily: 'Roboto-Regular'
                                }}
                            >
                                {localeString(
                                    'views.Settings.Privacy.customBlockExplorer'
                                )}
                            </Text>
                            <TextInput
                                testID={
                                    TEST_IDS.privacy.customBlockExplorerInput
                                }
                                value={customBlockExplorer}
                                placeholder="https://explorer.mynode.local"
                                error={customBlockExplorerError}
                                autoCapitalize="none"
                                autoCorrect={false}
                                keyboardType="url"
                                onChangeText={(text: string) => {
                                    this.setState({
                                        customBlockExplorer: text
                                    });

                                    if (!this.isValidCustomUrl(text)) {
                                        this.restoreSavedCustomUrl(
                                            'customBlockExplorer'
                                        );
                                        return;
                                    }

                                    updateSettingsGroupDebounced('privacy', {
                                        customBlockExplorer: text
                                    });
                                }}
                            />
                            {customBlockExplorerError && (
                                <Text
                                    style={{
                                        color: themeColor('error'),
                                        fontFamily: 'Roboto-Regular',
                                        fontSize: 12,
                                        marginTop: 4
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.Privacy.invalidCustomUrl'
                                    )}
                                </Text>
                            )}
                        </>
                    )}

                    <View
                        style={{
                            flexDirection: 'row',
                            marginTop: 20
                        }}
                    >
                        <View style={{ flex: 1 }}>
                            <Text
                                testID={TEST_IDS.privacy.clipboardLabel}
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 17,
                                    fontFamily: 'Roboto-Regular'
                                }}
                                infoModalText={localeString(
                                    'views.Settings.Privacy.clipboard.explainer'
                                ).replace('Zeus', 'ZEUS')}
                            >
                                {localeString(
                                    'views.Settings.Privacy.clipboard'
                                )}
                            </Text>
                        </View>
                        <View style={{ alignSelf: 'center', marginLeft: 5 }}>
                            <Switch
                                testID={TEST_IDS.privacy.clipboardSwitch}
                                value={clipboard}
                                onValueChange={async (value: boolean) => {
                                    this.setState({ clipboard: value });
                                    await updateSettingsGroup('privacy', {
                                        clipboard: value
                                    });
                                }}
                            />
                        </View>
                    </View>
                    <View
                        style={{
                            flexDirection: 'row',
                            marginTop: 20
                        }}
                    >
                        <View style={{ flex: 1 }}>
                            <Text
                                testID={TEST_IDS.privacy.lurkerModeLabel}
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 17,
                                    fontFamily: 'Roboto-Regular'
                                }}
                                infoModalText={[
                                    localeString(
                                        'views.Settings.Privacy.lurkerMode.explainer1'
                                    ),
                                    localeString(
                                        'views.Settings.Privacy.lurkerMode.explainer3'
                                    ),
                                    localeString(
                                        'views.Settings.Privacy.lurkerMode.explainer2'
                                    )
                                ]}
                            >
                                {localeString(
                                    'views.Settings.Privacy.lurkerMode'
                                )}
                            </Text>
                        </View>
                        <View style={{ alignSelf: 'center', marginLeft: 5 }}>
                            <Switch
                                testID={TEST_IDS.privacy.lurkerModeSwitch}
                                value={lurkerMode}
                                onValueChange={async (value: boolean) => {
                                    this.setState({ lurkerMode: value });
                                    await updateSettingsGroup('privacy', {
                                        lurkerMode: value
                                    });
                                }}
                            />
                        </View>
                    </View>
                    <View
                        style={{
                            flexDirection: 'row',
                            marginTop: 20
                        }}
                    >
                        <View style={{ flex: 1 }}>
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontSize: 17,
                                    fontFamily: 'Roboto-Regular'
                                }}
                            >
                                {localeString(
                                    'views.Settings.Privacy.enableMempoolRates'
                                )}
                            </Text>
                        </View>
                        <View style={{ alignSelf: 'center', marginLeft: 5 }}>
                            <Switch
                                testID={TEST_IDS.privacy.mempoolRatesSwitch}
                                value={enableMempoolRates}
                                onValueChange={async (value: boolean) => {
                                    this.setState({
                                        enableMempoolRates: value
                                    });
                                    await updateSettingsGroup('privacy', {
                                        enableMempoolRates: value
                                    });
                                }}
                            />
                        </View>
                    </View>

                    <View style={{ marginTop: 20 }}>
                        <DropdownSetting
                            testID={TEST_IDS.privacy.mempoolInstanceDropdown}
                            title={localeString(
                                'views.Settings.Privacy.mempoolInstance'
                            )}
                            infoModalText={[
                                localeString(
                                    'views.Settings.Privacy.mempoolInstance.explainer1'
                                ),
                                localeString(
                                    'views.Settings.Privacy.mempoolInstance.explainer2'
                                )
                            ]}
                            selectedValue={mempoolInstance}
                            onValueChange={this.handleMempoolInstanceChange}
                            values={MEMPOOL_INSTANCE_KEYS}
                        />

                        {mempoolInstance === 'Custom' && (
                            <>
                                <Text
                                    style={{
                                        color: themeColor('secondaryText'),
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {localeString('general.custom')}
                                </Text>
                                <TextInput
                                    testID={
                                        TEST_IDS.privacy
                                            .customMempoolInstanceInput
                                    }
                                    value={customMempoolInstance}
                                    placeholder="https://mempool.mynode.local"
                                    error={customMempoolInstanceError}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    keyboardType="url"
                                    onChangeText={
                                        this.handleCustomMempoolUrlChange
                                    }
                                />
                                {customMempoolInstanceError && (
                                    <Text
                                        style={{
                                            color: themeColor('error'),
                                            fontFamily: 'Roboto-Regular',
                                            fontSize: 12,
                                            marginTop: 4
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.Privacy.invalidCustomUrl'
                                        )}
                                    </Text>
                                )}
                            </>
                        )}
                    </View>

                    {Platform.OS === 'android' && (
                        <TouchableOpacity
                            style={{
                                flexDirection: 'row',
                                marginTop: 20,
                                alignItems: 'center'
                            }}
                            onPress={() => navigation.navigate('StealthMode')}
                        >
                            <View
                                style={{
                                    flex: 1,
                                    flexDirection: 'row',
                                    alignItems: 'center'
                                }}
                            >
                                <StealthIcon
                                    fill={themeColor('text')}
                                    width={24}
                                    height={24}
                                    style={{ marginRight: 10 }}
                                />
                                <Text
                                    style={{
                                        color: themeColor('secondaryText'),
                                        fontSize: 17,
                                        fontFamily: 'Roboto-Regular'
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.StealthMode.title'
                                    )}
                                </Text>
                            </View>
                            <ForwardIcon stroke={themeColor('secondaryText')} />
                        </TouchableOpacity>
                    )}
                </ScrollView>
            </Screen>
        );
    }
}
