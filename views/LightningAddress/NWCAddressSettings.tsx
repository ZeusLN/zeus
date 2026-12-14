import * as React from 'react';
import { ScrollView, View, Alert } from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Button from '../../components/Button';
import DropdownSetting from '../../components/DropdownSetting';
import Header from '../../components/Header';
import Screen from '../../components/Screen';
import Switch from '../../components/Switch';
import Text from '../../components/Text';
import { ErrorMessage } from '../../components/SuccessErrorMessage';
import LoadingIndicator from '../../components/LoadingIndicator';

import SettingsStore, {
    NOTIFICATIONS_PREF_KEYS
} from '../../stores/SettingsStore';
import LightningAddressStore from '../../stores/LightningAddressStore';

import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';

import ZeusPayPlusSettings from '../../views/LightningAddress/ZeusPayPlusSettings';

interface NWCAddressSettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
    LightningAddressStore: LightningAddressStore;
}

const remoteFields = {
    allowComments: 'allow_comments',
    zapReceiptsEnabled: 'zap_receipts_enabled',
    notifications: 'notifications'
} as const;

type Preference = keyof typeof remoteFields;

interface NWCAddressSettingsState {
    saving: boolean;
    unsaved: Preference[];
    allowComments: boolean;
    zapReceiptsEnabled: boolean;
    notifications: number;
}

@inject('SettingsStore', 'LightningAddressStore')
@observer
export default class NWCAddressSettings extends React.Component<
    NWCAddressSettingsProps,
    NWCAddressSettingsState
> {
    constructor(props: NWCAddressSettingsProps) {
        super(props);

        const { SettingsStore } = this.props;
        const { settings } = SettingsStore;

        this.state = {
            saving: false,
            unsaved: [],
            allowComments: settings.lightningAddress?.allowComments
                ? true
                : false,
            zapReceiptsEnabled:
                settings.lightningAddress?.zapReceiptsEnabled !== false,
            notifications:
                settings.lightningAddress?.notifications !== undefined
                    ? settings.lightningAddress.notifications
                    : 1
        };
    }

    private savePreference = async <K extends Preference>(
        key: K,
        value: NWCAddressSettingsState[K]
    ) => {
        const { LightningAddressStore, SettingsStore } = this.props;
        const previous = this.state[key];
        this.setState({ [key]: value, saving: true } as Pick<
            NWCAddressSettingsState,
            K | 'saving'
        >);
        try {
            await LightningAddressStore.update({ [remoteFields[key]]: value });
        } catch {
            this.setState({ [key]: previous, saving: false } as Pick<
                NWCAddressSettingsState,
                K | 'saving'
            >);
            return;
        }

        // The server accepted this value. A refused local write can also
        // resolve with the old settings instead of rejecting.
        let saved = false;
        try {
            const settings = await SettingsStore.updateSettingsGroup(
                'lightningAddress',
                { [key]: value }
            );
            saved = Object.is(settings.lightningAddress?.[key], value);
        } catch {
            // Keep the acknowledged value and warn below.
        }
        this.setState(({ unsaved }) => {
            const remaining = unsaved.filter((field) => field !== key);
            if (!saved) remaining.push(key);
            return { saving: false, unsaved: remaining };
        });

        if (key === 'notifications' && value === 1) {
            LightningAddressStore.updatePushCredentials().catch((e) =>
                console.log('Failed to update push credentials', e)
            );
        }
    };

    confirmDelete = () => {
        Alert.alert(
            localeString('views.Settings.LightningAddress.deleteAddress'),
            localeString(
                'views.Settings.LightningAddress.deleteAddressConfirm'
            ),
            [
                {
                    text: localeString('general.cancel'),
                    style: 'cancel'
                },
                {
                    text: localeString('general.delete'),
                    onPress: () => {
                        const { LightningAddressStore } = this.props;
                        LightningAddressStore.deleteAddress()
                            .then(() => {
                                this.props.navigation.goBack();
                            })
                            .catch((e) =>
                                console.log(
                                    'Error deleting Lightning address',
                                    e
                                )
                            );
                    },
                    style: 'destructive'
                }
            ]
        );
    };

    render() {
        const { navigation, SettingsStore, LightningAddressStore } = this.props;
        const { allowComments, zapReceiptsEnabled, notifications } = this.state;
        const { settings } = SettingsStore;
        const { loading, error_msg } = LightningAddressStore;
        const disabled = loading || this.state.saving;

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: localeString(
                                'views.Settings.LightningAddressSettings.title'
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
                    <ScrollView style={{ paddingHorizontal: 15, marginTop: 5 }}>
                        {this.state.unsaved.length > 0 && (
                            <ErrorMessage
                                message={localeString(
                                    'views.Settings.LightningAddressSettings.localSaveFailed'
                                )}
                            />
                        )}
                        {error_msg && (
                            <ErrorMessage message={error_msg} dismissable />
                        )}
                        <View
                            style={{
                                flexDirection: 'row',
                                marginTop: 20
                            }}
                        >
                            <View style={{ flex: 1 }}>
                                <Text
                                    style={{
                                        color: themeColor('text'),
                                        fontFamily: 'Roboto-Regular',
                                        fontSize: 17
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.LightningAddressSettings.allowComments'
                                    )}
                                </Text>
                            </View>
                            <View
                                style={{ alignSelf: 'center', marginLeft: 5 }}
                            >
                                <Switch
                                    value={allowComments}
                                    disabled={disabled}
                                    onValueChange={(value: boolean) =>
                                        this.savePreference(
                                            'allowComments',
                                            value
                                        )
                                    }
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
                                        color: themeColor('text'),
                                        fontFamily: 'Roboto-Regular',
                                        fontSize: 17
                                    }}
                                    infoModalText={[
                                        localeString(
                                            'views.Settings.LightningAddressSettings.zapReceiptsExplainer1'
                                        ),
                                        localeString(
                                            'views.Settings.LightningAddressSettings.zapReceiptsExplainer2'
                                        )
                                    ]}
                                >
                                    {localeString(
                                        'views.Settings.LightningAddressSettings.zapReceiptsEnabled'
                                    )}
                                </Text>
                            </View>
                            <View
                                style={{ alignSelf: 'center', marginLeft: 5 }}
                            >
                                <Switch
                                    value={zapReceiptsEnabled}
                                    disabled={disabled}
                                    onValueChange={(value: boolean) =>
                                        this.savePreference(
                                            'zapReceiptsEnabled',
                                            value
                                        )
                                    }
                                />
                            </View>
                        </View>
                        <View style={{ marginTop: 20 }}>
                            <DropdownSetting
                                title={localeString(
                                    'views.Settings.LightningAddressSettings.notifications'
                                )}
                                titleColor={themeColor('text')}
                                selectedValue={notifications}
                                onValueChange={(value: number) =>
                                    this.savePreference('notifications', value)
                                }
                                values={NOTIFICATIONS_PREF_KEYS}
                                disabled={disabled}
                            />
                        </View>
                        <ListItem
                            containerStyle={{
                                backgroundColor: 'transparent',
                                padding: 0,
                                marginTop: 30
                            }}
                            onPress={() =>
                                navigation.navigate(
                                    'CreateNWCLightningAddress',
                                    { updateConnection: true }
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
                                        'views.Settings.LightningAddress.changeConnectionString'
                                    )}
                                </ListItem.Title>
                            </ListItem.Content>
                            <Icon
                                name="keyboard-arrow-right"
                                color={themeColor('text')}
                            />
                        </ListItem>
                        <ZeusPayPlusSettings navigation={navigation} />
                        {BackendUtils.supportsCashuWallet() &&
                            settings?.ecash?.enableCashu && (
                                <ListItem
                                    containerStyle={{
                                        backgroundColor: 'transparent',
                                        padding: 0,
                                        marginTop: 30
                                    }}
                                    onPress={() =>
                                        navigation.navigate(
                                            'CreateCashuLightningAddress',
                                            { switchTo: true }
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
                                                'views.Settings.LightningAddress.switchToCashu'
                                            )}
                                        </ListItem.Title>
                                    </ListItem.Content>
                                    <Icon
                                        name="keyboard-arrow-right"
                                        color={themeColor('text')}
                                    />
                                </ListItem>
                            )}
                        <View style={{ marginTop: 40, marginBottom: 20 }}>
                            <Button
                                title={localeString(
                                    'views.Settings.LightningAddress.deleteAddress'
                                )}
                                onPress={this.confirmDelete}
                                warning
                            />
                        </View>
                    </ScrollView>
                </View>
            </Screen>
        );
    }
}
