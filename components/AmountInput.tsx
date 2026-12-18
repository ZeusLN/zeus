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
}

interface AmountInputState {
    satAmount: string | number;
    // Track whether we had a usable fiat rate on last render
    // to detect when a rate becomes available (loads)
    hadFiatRate: boolean;
    // Track if user edited amount while no fiat rate was available
    // to prevent auto-convert when rate later loads
    editedWithoutRate: boolean;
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
    // converted from is kept here so a change back does not lose it. Any
    // edit to the digits replaces it, even when they convert to 0 sats.
    private unitChangeSats: string | number;

    constructor(props: any) {
        super(props);

        const { amount, onAmountChange } = props;
        let satAmount = '0';
        if (amount)
            satAmount = getSatAmount(amount, props.forceUnit).toString();

        onAmountChange(amount, satAmount);

        // Check initial fiat rate availability
        const { FiatStore, SettingsStore } = props;
        const { fiatRates } = FiatStore;
        const { settings } = SettingsStore;
        const { fiat } = settings;
        const fiatEntry =
            fiat && fiatRates
                ? fiatRates.find((entry: any) => entry.code === fiat)
                : null;
        const hadFiatRate =
            fiat && fiatRates && fiatEntry && fiatEntry.rate > 0;

        this.state = {
            satAmount,
            hadFiatRate,
            editedWithoutRate: false
        };
        this.amountUnits = this.getDisplayUnits();
        this.unitChangeSats = satAmount;
    }

    setSatAmount = (satAmount: string | number) => {
        this.unitChangeSats = satAmount;
        this.setState({ satAmount });
    };

    getDisplayUnits = (): string => {
        const { forceUnit, SettingsStore, UnitsStore } = this.props;
        const units = forceUnit || UnitsStore?.units || '';
        return units === 'fiat'
            ? `${units}-${SettingsStore?.settings?.fiat}`
            : units;
    };

    componentDidUpdate(prevProps: Readonly<AmountInputProps>): void {
        const { amount, forceUnit, onAmountChange } = this.props;
        const displayUnits = this.getDisplayUnits();
        const unitsChanged = displayUnits !== this.amountUnits;
        this.amountUnits = displayUnits;
        if (amount !== prevProps.amount || forceUnit !== prevProps.forceUnit) {
            if (forceUnit === 'sats' && forceUnit !== prevProps.forceUnit) {
                const currentSatAmount = getSatAmount(amount || '', forceUnit);
                this.setSatAmount(currentSatAmount);

                onAmountChange(currentSatAmount.toString(), currentSatAmount);
            } else {
                const satAmount = getSatAmount(amount || '', forceUnit);
                this.unitChangeSats = satAmount;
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
            const converted = getRawAmountFromSats(
                this.unitChangeSats,
                forceUnit
            );
            if (converted.error) {
                // with no fiat rate, keep the digits; they convert to 0
                // sats, but unitChangeSats keeps the amount to convert
                // from if the unit changes again
                const satAmount = getSatAmount(amount, forceUnit);
                onAmountChange(amount, satAmount);
                this.setState({ satAmount });
                return;
            }
            const satAmount = getSatAmount(converted.amount, forceUnit);
            onAmountChange(converted.amount, satAmount);
            this.setSatAmount(satAmount);
        } else if (
            // A fiat rate loaded while we're in fiat mode with a fiat
            // amount that previously couldn't be converted (satAmount=0).
            // Recalculate so the sat amount reflects the now-available rate.
            // Only trigger if prevProps had no usable rate for the current fiat.
            displayUnits.startsWith('fiat-') &&
            this.state.satAmount === 0 &&
            amount &&
            this.props.FiatStore?.fiatRates
        ) {
            const { FiatStore, SettingsStore } = this.props;
            const { fiatRates } = FiatStore!;
            const { settings } = SettingsStore!;
            const { fiat } = settings;

            // Current rate
            const fiatEntry =
                fiat && fiatRates
                    ? fiatRates.find((entry: any) => entry.code === fiat)
                    : null;
            const rate = fiat && fiatRates && fiatEntry ? fiatEntry.rate : 0;
            const hasFiatRate = rate > 0;

            // Only auto-convert if rate was missing before and now available
            // Check against tracked state (not prevProps which may be same reference)
            // Also don't auto-convert if user edited amount while rate was missing
            if (
                !this.state.hadFiatRate &&
                hasFiatRate &&
                !this.state.editedWithoutRate
            ) {
                const satAmount = getSatAmount(amount, forceUnit);
                if (satAmount !== 0) {
                    this.unitChangeSats = satAmount;
                    // Reset editedWithoutRate since rate is now available
                    this.setState({
                        satAmount,
                        hadFiatRate: true,
                        editedWithoutRate: false
                    });
                    onAmountChange(amount, satAmount);
                }
            } else if (this.state.hadFiatRate !== hasFiatRate) {
                // Rate status changed (e.g., rate lost), update tracking
                this.setState({ hadFiatRate: hasFiatRate });
            }
        }
    }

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
                    // Track if user edited amount in fiat mode without a rate
                    // Only mark editedWithoutRate if we had a prior valid conversion
                    // (unitChangeSats > 0). If unitChangeSats was 0, the user never
                    // had a valid amount before, so we should still auto-convert.
                    const { FiatStore, SettingsStore, UnitsStore } = this.props;
                    const { fiatRates } = FiatStore!;
                    const { settings } = SettingsStore!;
                    const { fiat } = settings;
                    const fiatEntry =
                        fiat && fiatRates
                            ? fiatRates.find(
                                  (entry: any) => entry.code === fiat
                              )
                            : null;
                    const hasFiatRate =
                        fiat && fiatRates && fiatEntry && fiatEntry.rate > 0;
                    const currentUnits = forceUnit || UnitsStore?.units || '';
                    const isFiatMode = currentUnits === 'fiat';

                    if (
                        isFiatMode &&
                        !hasFiatRate &&
                        (this.unitChangeSats as number) > 0
                    ) {
                        this.setState({ editedWithoutRate: true });
                    }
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
            fiatError
        } = this.props;
        const { units }: any = UnitsStore;
        const effectiveUnits = forceUnit || units;
        const { getRate }: any = FiatStore;
        const { settings }: any = SettingsStore;
        const { fiatEnabled } = settings;
        const displayValue = this.getDisplayValue();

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
                                backgroundColor: themeColor('secondary'),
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
