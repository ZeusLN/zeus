import * as React from 'react';
import { StyleSheet, TouchableOpacity, ScrollView, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import DropdownSetting from '../../components/DropdownSetting';
import Header from '../../components/Header';
import { Row } from '../../components/layout/Row';
import Screen from '../../components/Screen';
import Switch from '../../components/Switch';
import Text from '../../components/Text';
import TextInput from '../../components/TextInput';
import { Spacer } from '../../components/layout/Spacer';
import { resolveConfiguredAddressType } from './AddressTypeSettings';

import SettingsStore, {
    TIME_PERIOD_KEYS,
    DEFAULT_INVOICE_TYPE_KEYS,
    DefaultInvoiceType
} from '../../stores/SettingsStore';

import BackendUtils from '../../utils/BackendUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';
import { TimePeriod, expirySecondsFromInput } from '../../utils/ExpiryUtils';

import Gear from '../../assets/images/SVG/Gear.svg';

interface InvoicesSettingsProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
}

interface InvoicesSettingsState {
    addressType: string;
    memo: string;
    receiverName: string;
    expiry: string;
    timePeriod: string;
    expirySeconds: string;
    routeHints: boolean;
    ampInvoice: boolean;
    blindedPaths: boolean;
    showCustomPreimageField: boolean;
    defaultInvoiceType: DefaultInvoiceType;
}

@inject('SettingsStore')
@observer
export default class InvoicesSettings extends React.Component<
    InvoicesSettingsProps,
    InvoicesSettingsState
> {
    state = {
        addressType: '0',
        memo: '',
        receiverName: '',
        expiry: '1',
        timePeriod: 'Hours',
        expirySeconds: '3600',
        routeHints: false,
        ampInvoice: false,
        blindedPaths: false,
        showCustomPreimageField: false,
        defaultInvoiceType: DefaultInvoiceType.Lightning
    };

    private focusListener: any = null;

    async componentDidMount() {
        const { navigation, SettingsStore } = this.props;
        const { getSettings } = SettingsStore;
        const settings = await getSettings();

        const resolvedAddressType = resolveConfiguredAddressType(
            settings?.invoices?.addressType
        );

        this.setState({
            addressType: resolvedAddressType,
            memo: settings?.invoices?.memo || '',
            receiverName: settings?.invoices?.receiverName || '',
            expiry: settings?.invoices?.expiry || '1',
            timePeriod: settings?.invoices?.timePeriod || 'Hours',
            expirySeconds: settings?.invoices?.expirySeconds || '3600',
            routeHints: settings?.invoices?.routeHints || false,
            ampInvoice: settings?.invoices?.ampInvoice || false,
            blindedPaths: settings?.invoices?.blindedPaths || false,
            showCustomPreimageField:
                settings?.invoices?.showCustomPreimageField || false,
            defaultInvoiceType:
                settings?.invoices?.defaultInvoiceType ||
                DefaultInvoiceType.Lightning
        });

        this.focusListener = navigation.addListener?.('focus', () => {
            const latest = resolveConfiguredAddressType(
                this.props.SettingsStore.settings?.invoices?.addressType
            );
            if (latest !== this.state.addressType) {
                this.setState({ addressType: latest });
            }
        });
    }

    componentWillUnmount() {
        if (this.focusListener) {
            this.focusListener();
        }
        // Persist a memo, name or expiry typed just before leaving
        this.props.SettingsStore.flushPendingSettings();
    }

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
            addressType,
            memo,
            receiverName,
            expiry,
            timePeriod,
            routeHints,
            ampInvoice,
            blindedPaths,
            showCustomPreimageField,
            defaultInvoiceType
        } = this.state;
        const { updateSettingsGroup, updateSettingsGroupDebounced } =
            SettingsStore;

        const SettingsButton = () => (
            <TouchableOpacity
                onPress={() =>
                    navigation.navigate('AddressTypeSettings', {
                        selectedAddressType: addressType,
                        persistToSettings: true
                    })
                }
            >
                <Gear
                    style={{ alignSelf: 'center' }}
                    fill={themeColor('text')}
                />
            </TouchableOpacity>
        );

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Settings.Invoices.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={
                        BackendUtils.supportsAddressTypeSelection() && (
                            <SettingsButton />
                        )
                    }
                    navigation={navigation}
                />
                <ScrollView
                    style={{
                        paddingHorizontal: 15,
                        marginTop: 5
                    }}
                >
                    <>
                        <Text
                            style={{
                                ...styles.secondaryText,
                                color: themeColor('secondaryText')
                            }}
                            infoModalText={localeString(
                                'views.Settings.Invoices.memoExplainer'
                            )}
                        >
                            {localeString('views.Receive.memo')}
                        </Text>
                        <TextInput
                            placeholder={localeString(
                                'views.Receive.memoPlaceholder'
                            )}
                            value={memo}
                            onChangeText={(text: string) => {
                                this.setState({ memo: text });
                                updateSettingsGroupDebounced('invoices', {
                                    memo: text
                                });
                            }}
                        />
                    </>

                    <>
                        <Text
                            style={{
                                ...styles.secondaryText,
                                color: themeColor('secondaryText')
                            }}
                            infoModalText={localeString(
                                'views.Settings.Invoices.receiverNameExplainer'
                            )}
                        >
                            {localeString('views.Invoice.receiverName')}
                        </Text>
                        <TextInput
                            placeholder="Satoshi"
                            value={receiverName}
                            onChangeText={(text: string) => {
                                this.setState({ receiverName: text });
                                updateSettingsGroupDebounced('invoices', {
                                    receiverName: text
                                });
                            }}
                        />
                    </>

                    {BackendUtils.supportsOnchainReceiving() && (
                        <>
                            <Text
                                style={{
                                    ...styles.secondaryText,
                                    color: themeColor('secondaryText'),
                                    paddingTop: 10
                                }}
                                infoModalText={localeString(
                                    'views.Settings.Invoices.defaultInvoiceType.explainer'
                                )}
                            >
                                {localeString(
                                    'views.Settings.Invoices.defaultInvoiceType'
                                )}
                            </Text>
                            <DropdownSetting
                                selectedValue={defaultInvoiceType}
                                values={DEFAULT_INVOICE_TYPE_KEYS}
                                onValueChange={async (value: string) => {
                                    this.setState({
                                        defaultInvoiceType:
                                            value as DefaultInvoiceType
                                    });
                                    await updateSettingsGroup('invoices', {
                                        defaultInvoiceType:
                                            value as DefaultInvoiceType
                                    });
                                }}
                            />
                        </>
                    )}

                    {BackendUtils.supportsSettingInvoiceExpiration() && (
                        <>
                            <Text
                                style={{
                                    ...styles.secondaryText,
                                    color: themeColor('secondaryText'),
                                    paddingTop: 10
                                }}
                            >
                                {localeString('views.Receive.expiration')}
                            </Text>
                            <Row style={{ width: '100%' }}>
                                <TextInput
                                    keyboardType="numeric"
                                    value={expiry}
                                    style={{
                                        width: '58%'
                                    }}
                                    onChangeText={(text: string) => {
                                        const digits = text.replace(
                                            /[^0-9]/g,
                                            ''
                                        );
                                        const expirySeconds =
                                            expirySecondsFromInput(
                                                digits,
                                                timePeriod as TimePeriod
                                            );

                                        this.setState({
                                            expiry: digits,
                                            expirySeconds
                                        });
                                        if (digits && Number(digits) > 0) {
                                            updateSettingsGroupDebounced(
                                                'invoices',
                                                {
                                                    expiry: digits,
                                                    expirySeconds
                                                }
                                            );
                                        }
                                    }}
                                />
                                <Spacer width={4} />
                                <View
                                    style={{
                                        flex: 1
                                    }}
                                >
                                    <DropdownSetting
                                        selectedValue={timePeriod}
                                        values={TIME_PERIOD_KEYS}
                                        onValueChange={async (
                                            value: string
                                        ) => {
                                            const expirySeconds =
                                                expirySecondsFromInput(
                                                    expiry,
                                                    value as TimePeriod
                                                );

                                            this.setState({
                                                timePeriod: value,
                                                expirySeconds
                                            });

                                            await updateSettingsGroup(
                                                'invoices',
                                                {
                                                    timePeriod: value,
                                                    expirySeconds
                                                }
                                            );
                                        }}
                                    />
                                </View>
                            </Row>
                        </>
                    )}

                    {BackendUtils.isLNDBased() && (
                        <View
                            style={{
                                flexDirection: 'row',
                                marginTop: 20
                            }}
                        >
                            <View style={{ flex: 1 }}>
                                <Text
                                    style={{
                                        ...styles.secondaryText,
                                        color: themeColor('secondaryText')
                                    }}
                                    infoModalText={[
                                        localeString(
                                            'views.Receive.routeHintSwitchExplainer1'
                                        ),
                                        localeString(
                                            'views.Receive.routeHintSwitchExplainer2'
                                        )
                                    ]}
                                >
                                    {localeString('views.Receive.routeHints')}
                                </Text>
                            </View>
                            <View
                                style={{ alignSelf: 'center', marginLeft: 5 }}
                            >
                                <Switch
                                    value={routeHints}
                                    onValueChange={async (value: boolean) => {
                                        this.setState({
                                            routeHints: value
                                        });
                                        await updateSettingsGroup('invoices', {
                                            routeHints: value
                                        });
                                    }}
                                    disabled={blindedPaths}
                                />
                            </View>
                        </View>
                    )}

                    {BackendUtils.supportsAMP() && (
                        <View
                            style={{
                                flexDirection: 'row',
                                marginTop: 20
                            }}
                        >
                            <View style={{ flex: 1 }}>
                                <Text
                                    style={{
                                        ...styles.secondaryText,
                                        color: themeColor('secondaryText')
                                    }}
                                    infoModalText={[
                                        localeString(
                                            'views.Receive.ampSwitchExplainer1'
                                        ),
                                        localeString(
                                            'views.Receive.ampSwitchExplainer2'
                                        )
                                    ]}
                                    infoModalLink="https://docs.lightning.engineering/lightning-network-tools/lnd/amp"
                                >
                                    {localeString('views.Receive.ampInvoice')}
                                </Text>
                            </View>
                            <View
                                style={{ alignSelf: 'center', marginLeft: 5 }}
                            >
                                <Switch
                                    value={ampInvoice}
                                    onValueChange={async (value: boolean) => {
                                        this.setState({
                                            ampInvoice: value
                                        });
                                        await updateSettingsGroup('invoices', {
                                            ampInvoice: value
                                        });
                                    }}
                                    disabled={blindedPaths}
                                />
                            </View>
                        </View>
                    )}

                    {BackendUtils.supportsBolt11BlindedRoutes() && (
                        <View
                            style={{
                                flexDirection: 'row',
                                marginTop: 20
                            }}
                        >
                            <View style={{ flex: 1 }}>
                                <Text
                                    style={{
                                        ...styles.secondaryText,
                                        color: themeColor('secondaryText')
                                    }}
                                    infoModalText={[
                                        localeString(
                                            'views.Receive.blindedPathsExplainer1'
                                        ),
                                        localeString(
                                            'views.Receive.blindedPathsExplainer2'
                                        )
                                    ]}
                                >
                                    {localeString('views.Receive.blindedPaths')}
                                </Text>
                            </View>
                            <View
                                style={{ alignSelf: 'center', marginLeft: 5 }}
                            >
                                <Switch
                                    value={blindedPaths}
                                    onValueChange={async (value: boolean) => {
                                        this.setState({
                                            blindedPaths: value,
                                            ampInvoice: false,
                                            routeHints: false
                                        });

                                        await updateSettingsGroup('invoices', {
                                            blindedPaths: value,
                                            routeHints: false,
                                            ampInvoice: false
                                        });
                                    }}
                                />
                            </View>
                        </View>
                    )}

                    {BackendUtils.supportsCustomPreimages() && (
                        <View
                            style={{
                                flexDirection: 'row',
                                marginTop: 20
                            }}
                        >
                            <View style={{ flex: 1 }}>
                                <Text
                                    style={{
                                        ...styles.secondaryText,
                                        color: themeColor('secondaryText')
                                    }}
                                >
                                    {localeString(
                                        'views.Settings.Invoices.showCustomPreimageField'
                                    )}
                                    {}
                                </Text>
                            </View>
                            <View
                                style={{ alignSelf: 'center', marginLeft: 5 }}
                            >
                                <Switch
                                    value={showCustomPreimageField}
                                    onValueChange={async (value: boolean) => {
                                        this.setState({
                                            showCustomPreimageField: value
                                        });
                                        await updateSettingsGroup('invoices', {
                                            showCustomPreimageField: value
                                        });
                                    }}
                                />
                            </View>
                        </View>
                    )}
                </ScrollView>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    secondaryText: {
        fontFamily: 'Roboto-Regular'
    }
});
