import * as React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import BigNumber from 'bignumber.js';

import Amount from './Amount';
import { Row } from './layout/Row';

import { themeColor } from '../utils/ThemeUtils';
import { getRawAmountFromSats, getSatAmount } from '../utils/AmountUtils';
import { SATS_PER_BTC } from '../utils/BitcoinConstants';
import { formatBitcoinWithSpaces, numberWithCommas } from '../utils/UnitsUtils';

import { fiatStore, settingsStore, unitsStore } from '../stores/Stores';
import FiatStore from '../stores/FiatStore';
import SettingsStore from '../stores/SettingsStore';
import UnitsStore from '../stores/UnitsStore';

import ExchangeBitcoinSVG from '../assets/images/SVG/ExchangeBitcoin.svg';
import ExchangeFiatSVG from '../assets/images/SVG/ExchangeFiat.svg';

import NavigationService from '../NavigationService';

interface AmountInputProps {
    onAmountChange: (amount: string, satAmount: string | number) => void;
    // called before the keypad screen opens, so the parent can tell that
    // navigation apart from the user leaving the screen
    onNavigateAway?: () => void;
    amount?: string;
    sats?: string;
    locked?: boolean;
    title?: string;
    hideConversion?: boolean;
    hideUnitChangeButton?: boolean;
    forceUnit?: 'sats' | 'BTC' | 'fiat';
    FiatStore?: FiatStore;
    SettingsStore?: SettingsStore;
    UnitsStore?: UnitsStore;
    prefix?: any;
    error?: boolean;
    // Why the amount could not be shown in fiat. Shown under the input in
    // place of the conversion rate.
    fiatError?: string;
    // Defaults to the theme's secondary color. Inside a card, which already
    // uses that color, pass the screen background instead.
    inputBackgroundColor?: string;
}

interface AmountInputState {
    satAmount: string | number;
}

const getAmount = (sats: string | number, forceUnit?: string) => {
    const { fiatRates } = fiatStore;
    const { settings } = settingsStore;
    const { fiat } = settings;
    const units = forceUnit || unitsStore.units;

    // replace , with . for unit separator
    const value = sats ? sats.toString().replace(/,/g, '.') : '';

    const fiatEntry =
        fiat && fiatRates
            ? fiatRates.find((entry: any) => entry.code === fiat)
            : null;

    const rate = fiat && fiatRates && fiatEntry ? fiatEntry.rate : 0;

    let amount: string = '';
    switch (units) {
        case 'sats':
            amount = value;
            break;
        case 'BTC':
            amount = new BigNumber(value || 0).div(SATS_PER_BTC).toString();
            break;
        case 'fiat':
            const { decimalPlaces } = fiatStore.getSymbol();
            const decimals = decimalPlaces !== undefined ? decimalPlaces : 2;
            amount = rate
                ? new BigNumber(value.toString().replace(/,/g, '.'))
                      .times(rate)
                      .div(SATS_PER_BTC)
                      .toNumber()
                      .toFixed(decimals)
                : '0';
            break;
    }

    return amount;
};

@inject('FiatStore', 'SettingsStore', 'UnitsStore')
@observer
export default class AmountInput extends React.Component<
    AmountInputProps,
    AmountInputState
> {
    // The unit (and fiat currency) the `amount` prop was last converted to
    // sats in. render() shows the digits in whatever unit UnitsStore holds,
    // so a unit change made outside of this input has to be caught here.
    private amountUnits: string;
    // The sats to convert from on the next outside unit change. Follows
    // state.satAmount, except when the digits were kept because there was
    // no fiat rate: their 0 sats are reported, but the amount they were
    // converted from is kept here so a change back, or a rate that loads,
    // does not lose it. Any edit to the digits replaces it, even when they
    // convert to 0 sats.
    // An outside unit change does not replace it either: fiat digits are
    // rounded to cents, and their sats would drift on every pass.
    private unitChangeSats: string | number;
    // The digits the last outside unit change reported, until the next
    // amount from the parent: if that is the same digits, it is the report
    // coming back, not an edit. Any later amount, even the same digits, is
    // a new one.
    private convertedAmount?: string;
    // The digits were kept by an outside unit change that had no fiat rate:
    // unitChangeSats, not the digits, is the amount. When a rate loads it is
    // converted, as that unit change would have done. Any edit to the
    // digits ends this.
    private digitsKept = false;
    // Whether the fiat currency had a rate on the last update
    private hadFiatRate: boolean;

    constructor(props: any) {
        super(props);

        const { amount, onAmountChange } = props;
        let satAmount = '0';
        if (amount)
            satAmount = getSatAmount(amount, props.forceUnit).toString();

        onAmountChange(amount, satAmount);
        this.state = {
            satAmount
        };
        this.amountUnits = this.getDisplayUnits();
        this.unitChangeSats = satAmount;
        this.hadFiatRate = this.hasFiatRate();
    }

    setSatAmount = (satAmount: string | number) => {
        this.unitChangeSats = satAmount;
        this.convertedAmount = undefined;
        this.digitsKept = false;
        this.setState({ satAmount });
    };

    getDisplayUnits = (): string => {
        const { forceUnit, SettingsStore, UnitsStore } = this.props;
        const units = forceUnit || UnitsStore?.units || '';
        return units === 'fiat'
            ? `${units}-${SettingsStore?.settings?.fiat}`
            : units;
    };

    // render() reads this too, so the input re-renders when a rate loads,
    // also when it shows no conversion rows
    hasFiatRate = (): boolean => {
        const { FiatStore, SettingsStore } = this.props;
        const fiat = SettingsStore?.settings?.fiat;
        return (
            !!fiat &&
            !!FiatStore?.fiatRates?.find((entry) => entry.code === fiat)?.rate
        );
    };

    componentDidUpdate(prevProps: Readonly<AmountInputProps>): void {
        const { amount, forceUnit, onAmountChange } = this.props;
        const displayUnits = this.getDisplayUnits();
        const unitsChanged = displayUnits !== this.amountUnits;
        this.amountUnits = displayUnits;
        const hasFiatRate = this.hasFiatRate();
        const fiatRateLoaded = hasFiatRate && !this.hadFiatRate;
        this.hadFiatRate = hasFiatRate;
        if (amount !== prevProps.amount || forceUnit !== prevProps.forceUnit) {
            // in another unit the same digits are another amount
            const isReport = amount === this.convertedAmount && !unitsChanged;
            this.convertedAmount = undefined;
            if (forceUnit === 'sats' && forceUnit !== prevProps.forceUnit) {
                const currentSatAmount = getSatAmount(amount || '', forceUnit);
                this.setSatAmount(currentSatAmount);

                onAmountChange(currentSatAmount.toString(), currentSatAmount);
            } else {
                const satAmount = getSatAmount(amount || '', forceUnit);
                if (!isReport) {
                    this.unitChangeSats = satAmount;
                    this.digitsKept = false;
                }
                if (satAmount !== this.state.satAmount) {
                    this.setState({ satAmount });
                }
            }
        } else if (unitsChanged && amount) {
            // The unit was changed elsewhere, such as by a toggleable
            // Amount. The digits are now shown in the new unit, so convert
            // the sat amount into it, or the field no longer matches what
            // the parent will use. A change made in the keypad has already
            // cleared the amount through onUnitsChange.
            this.convertUnitChangeSats(amount);
        } else if (fiatRateLoaded && amount) {
            if (this.digitsKept) {
                this.convertUnitChangeSats(amount);
            } else if (displayUnits.startsWith('fiat-')) {
                // fiat digits were 0 sats while there was no rate
                const satAmount = getSatAmount(amount, forceUnit);
                onAmountChange(amount, satAmount);
                this.setSatAmount(satAmount);
            }
        }
    }

    // Shows unitChangeSats in the display unit and reports it. With no fiat
    // rate the digits are kept: they convert to 0 sats, which is reported,
    // and unitChangeSats is converted once a rate loads or the unit changes
    // again.
    convertUnitChangeSats = (amount: string) => {
        const { forceUnit, onAmountChange } = this.props;
        const converted = getRawAmountFromSats(this.unitChangeSats, forceUnit);
        this.digitsKept = !!converted.error;
        // Digits that stay the same do not come back as a new amount. Clear
        // the marker then too, or one from an ignored report would be kept.
        this.convertedAmount =
            converted.error || converted.amount === amount
                ? undefined
                : converted.amount;
        if (converted.error) {
            const satAmount = getSatAmount(amount, forceUnit);
            onAmountChange(amount, satAmount);
            this.setState({ satAmount });
            return;
        }
        const satAmount = getSatAmount(converted.amount, forceUnit);
        onAmountChange(converted.amount, satAmount);
        this.setState({ satAmount });
    };

    onChangeUnits = () => {
        const { amount, onAmountChange, UnitsStore }: any = this.props;
        UnitsStore.changeUnits();
        this.amountUnits = this.getDisplayUnits();
        const satAmount = getSatAmount(amount, this.props.forceUnit);
        onAmountChange(amount, satAmount);
        this.setSatAmount(satAmount);
    };

    getDisplayValue = (): string => {
        const { amount, sats, forceUnit } = this.props;
        return amount !== undefined
            ? amount
            : sats
            ? getAmount(sats, forceUnit)
            : '0';
    };

    openKeypad = () => {
        if (!this.props.locked) {
            const { hideUnitChangeButton } = this.props;
            let displayValue = this.getDisplayValue();

            // Strip trailing zeros after decimal point so the keypad
            // doesn't think decimal places are already filled
            // e.g. "0.00" → "0", "50.20" → "50.2", "50.25" → "50.25"
            if (displayValue.includes('.')) {
                displayValue = displayValue
                    .replace(/0+$/, '')
                    .replace(/\.$/, '');
            }

            this.props.onNavigateAway?.();
            // Navigate to keypad view with callback
            NavigationService.navigate('AmountKeypad', {
                initialAmount: displayValue || '0',
                hideUnitChangeButton,
                forceUnit: this.props.forceUnit,
                onConfirm: (newAmount: string) => {
                    const { onAmountChange, forceUnit } = this.props;
                    // the keypad's digits are in the unit it was left in
                    this.amountUnits = this.getDisplayUnits();
                    const satAmount = getSatAmount(newAmount, forceUnit);
                    onAmountChange(newAmount, satAmount);
                    this.setSatAmount(satAmount);
                },
                // the keypad clears its digits when its unit changes, so
                // clear the field too: leaving the keypad with the back
                // arrow then shows the 0 the keypad showed
                onUnitsChange: () => {
                    this.props.onAmountChange('0', 0);
                    this.setSatAmount(0);
                }
            });
        }
    };

    render() {
        const { satAmount } = this.state;
        const {
            title,
            locked,
            hideConversion,
            hideUnitChangeButton,
            FiatStore,
            UnitsStore,
            SettingsStore,
            forceUnit,
            prefix,
            error,
            fiatError,
            inputBackgroundColor
        } = this.props;
        const { units }: any = UnitsStore;
        const effectiveUnits = forceUnit || units;
        const { getRate }: any = FiatStore;
        const { settings }: any = SettingsStore;
        const { fiatEnabled } = settings;
        const displayValue = this.getDisplayValue();
        // a rate that loads has to reach componentDidUpdate
        this.hasFiatRate();

        let formattedAmount: string;
        if (effectiveUnits === 'BTC') {
            formattedAmount = `₿${formatBitcoinWithSpaces(
                displayValue || '0'
            )}`;
        } else if (effectiveUnits === 'fiat') {
            formattedAmount = FiatStore!.formatAmountForDisplay(
                displayValue || '0'
            );
        } else {
            const isSingular = parseFloat(displayValue) === 1;
            formattedAmount = `${numberWithCommas(displayValue || '0')} ${
                isSingular ? 'sat' : 'sats'
            }`;
        }

        return (
            <React.Fragment>
                {title && (
                    <Text
                        style={{
                            fontFamily: 'Roboto-Regular',
                            color: themeColor('secondaryText'),
                            fontSize: 14,
                            marginBottom: 5
                        }}
                    >
                        {title}
                    </Text>
                )}
                <Row>
                    {prefix ? prefix : undefined}
                    <TouchableOpacity
                        onPress={this.openKeypad}
                        disabled={locked}
                        activeOpacity={0.7}
                        style={[
                            styles.amountDisplay,
                            {
                                backgroundColor:
                                    inputBackgroundColor ||
                                    themeColor('secondary'),
                                borderWidth: error ? 1 : 0,
                                borderColor: error
                                    ? themeColor('error')
                                    : undefined,
                                opacity: locked ? 0.8 : 1
                            }
                        ]}
                    >
                        <Text
                            style={[
                                styles.amountText,
                                {
                                    color:
                                        displayValue === '0' ||
                                        displayValue === ''
                                            ? themeColor('secondaryText')
                                            : themeColor('text')
                                }
                            ]}
                        >
                            {formattedAmount}
                        </Text>
                    </TouchableOpacity>
                    {!hideUnitChangeButton && !locked && (
                        <TouchableOpacity
                            onPress={() => this.onChangeUnits()}
                            style={{ marginLeft: 15 }}
                        >
                            {UnitsStore!.getNextUnit() === 'fiat' ? (
                                <ExchangeFiatSVG
                                    fill={themeColor('text')}
                                    width="35"
                                    height="35"
                                />
                            ) : (
                                <ExchangeBitcoinSVG
                                    fill={themeColor('text')}
                                    width="35"
                                    height="35"
                                />
                            )}
                        </TouchableOpacity>
                    )}
                </Row>
                {!hideConversion && (
                    <View style={{ marginBottom: 10 }}>
                        {fiatError ? (
                            <Text
                                style={{
                                    fontFamily: 'Roboto-Regular',
                                    color: themeColor('warning')
                                }}
                            >
                                {fiatError}
                            </Text>
                        ) : (
                            fiatEnabled && (
                                <Text
                                    style={{
                                        fontFamily: 'Roboto-Regular',
                                        color: themeColor('text')
                                    }}
                                >
                                    {getRate(effectiveUnits === 'sats')}
                                </Text>
                            )
                        )}
                        {fiatEnabled &&
                            !fiatError &&
                            effectiveUnits !== 'fiat' && (
                                <Amount sats={satAmount} fixedUnits="fiat" />
                            )}
                        {effectiveUnits !== 'BTC' && (
                            <Amount sats={satAmount} fixedUnits="BTC" />
                        )}
                        {effectiveUnits !== 'sats' && (
                            <Amount sats={satAmount} fixedUnits="sats" />
                        )}
                    </View>
                )}
            </React.Fragment>
        );
    }
}

export { getSatAmount };

const styles = StyleSheet.create({
    amountDisplay: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        height: 60,
        top: 10,
        borderRadius: 6,
        marginBottom: 20,
        paddingLeft: 10,
        paddingRight: 10,
        overflow: 'hidden'
    },
    amountText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 20
    }
});
