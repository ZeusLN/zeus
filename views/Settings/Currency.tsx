import * as React from 'react';
import { View } from 'react-native';
import { Icon, ListItem } from '@rneui/themed';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Screen from '../../components/Screen';
import Header from '../../components/Header';

import SettingsStore, {
    CURRENCY_KEYS,
    DEFAULT_FIAT,
    DEFAULT_FIAT_RATES_SOURCE,
    FIAT_RATES_SOURCE_KEYS
} from '../../stores/SettingsStore';

import UnitsStore from '../../stores/UnitsStore';
import FiatStore from '../../stores/FiatStore';

import { localeString } from '../../utils/LocaleUtils';
import { TEST_IDS } from '../../utils/TestIds';
import { themeColor } from '../../utils/ThemeUtils';
import DropdownSetting from '../../components/DropdownSetting';
import Switch from '../../components/Switch';

interface CurrencyProps {
    navigation: NativeStackNavigationProp<any, any>;
    SettingsStore: SettingsStore;
    UnitsStore: UnitsStore;
    FiatStore: FiatStore;
}

interface CurrencyState {
    fiatEnabled: boolean | undefined;
    selectedCurrency: string | undefined;
    fiatRatesSource: string;
}

@inject('SettingsStore', 'UnitsStore', 'FiatStore')
@observer
export default class Currency extends React.Component<
    CurrencyProps,
    CurrencyState
> {
    state = {
        fiatEnabled: this.props.SettingsStore.settings.fiatEnabled || false,
        selectedCurrency: this.props.SettingsStore.settings.fiat || '',
        fiatRatesSource:
            this.props.SettingsStore.settings.fiatRatesSource ??
            DEFAULT_FIAT_RATES_SOURCE
    };

    async componentDidUpdate(
        _prevProps: Readonly<CurrencyProps>,
        prevState: Readonly<CurrencyState>,
        _snapshot?: any
    ): Promise<void> {
        const { settings } = this.props.SettingsStore;
        if (prevState.selectedCurrency !== settings.fiat) {
            this.setState({
                selectedCurrency: settings.fiat
            });
        }
    }

    navigateToSelectCurrency = () => {
        this.props.navigation.navigate('SelectCurrency');
    };

    render() {
        const { navigation, SettingsStore, UnitsStore, FiatStore } = this.props;
        const { fiatEnabled, selectedCurrency, fiatRatesSource } = this.state;
        const { updateSettings }: any = SettingsStore;

        return (
            <Screen>
                <View style={{ flex: 1 }}>
                    <Header
                        leftComponent="Back"
                        centerComponent={{
                            text: localeString('views.Settings.Currency.title'),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        navigation={navigation}
                    />
                    <ListItem
                        containerStyle={{
                            borderBottomWidth: 0,
                            backgroundColor: 'transparent'
                        }}
                    >
                        <ListItem.Title
                            style={{
                                color: themeColor('secondaryText'),
                                fontFamily: 'Roboto-Regular'
                            }}
                        >
                            {localeString('general.enabled')}
                        </ListItem.Title>
                        <View
                            style={{
                                flex: 1,
                                flexDirection: 'row',
                                justifyContent: 'flex-end'
                            }}
                        >
                            <Switch
                                testID={TEST_IDS.currency.fiatSwitch}
                                value={fiatEnabled}
                                onValueChange={async () => {
                                    const newFiatEnabled = !fiatEnabled;
                                    this.setState({
                                        fiatEnabled: newFiatEnabled
                                    });
                                    await updateSettings({
                                        fiatEnabled: newFiatEnabled
                                    });
                                    if (newFiatEnabled) {
                                        // Nothing loads rates while fiat is
                                        // off, so load them now rather than
                                        // at the next wallet refresh. After
                                        // the save, so a failed save makes
                                        // no request.
                                        FiatStore.getFiatRates();
                                    } else if (UnitsStore.units === 'fiat') {
                                        // stored, unlike resetUnits(), so the
                                        // wallet does not come back in fiat
                                        // at the next start
                                        await UnitsStore.setUnits('sats');
                                    }
                                }}
                            />
                        </View>
                    </ListItem>
                    {fiatEnabled && (
                        <>
                            <View style={{ marginHorizontal: 16 }}>
                                <DropdownSetting
                                    testID={
                                        TEST_IDS.currency.ratesSourceDropdown
                                    }
                                    title={
                                        localeString(
                                            'views.Settings.Currency.source'
                                        ) + ':'
                                    }
                                    selectedValue={fiatRatesSource}
                                    onValueChange={async (value: string) => {
                                        this.setState({
                                            fiatRatesSource: value
                                        });
                                        const newSettings: any = {
                                            fiatRatesSource: value
                                        };
                                        if (
                                            !CURRENCY_KEYS.find(
                                                (c) =>
                                                    c.value === selectedCurrency
                                            )?.supportedSources.includes(value)
                                        ) {
                                            newSettings.fiat = DEFAULT_FIAT;
                                            this.setState({
                                                selectedCurrency: DEFAULT_FIAT
                                            });
                                        }
                                        await updateSettings(newSettings);
                                    }}
                                    values={FIAT_RATES_SOURCE_KEYS}
                                />
                            </View>
                            <ListItem
                                testID={TEST_IDS.currency.selectCurrencyRow}
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() => this.navigateToSelectCurrency()}
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        testID={
                                            TEST_IDS.currency
                                                .selectCurrencyLabel
                                        }
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.Currency.selectCurrency'
                                        ) + ` (${selectedCurrency})`}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                            <ListItem
                                containerStyle={{
                                    backgroundColor: 'transparent'
                                }}
                                onPress={() =>
                                    navigation.navigate('CurrencyConverter')
                                }
                            >
                                <ListItem.Content>
                                    <ListItem.Title
                                        style={{
                                            color: themeColor('secondaryText'),
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Settings.CurrencyConverter.title'
                                        )}
                                    </ListItem.Title>
                                </ListItem.Content>
                                <Icon
                                    name="keyboard-arrow-right"
                                    color={themeColor('secondaryText')}
                                />
                            </ListItem>
                        </>
                    )}
                </View>
            </Screen>
        );
    }
}
