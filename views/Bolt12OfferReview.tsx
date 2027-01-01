import * as React from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Amount from '../components/Amount';
import Button from '../components/Button';
import PaymentInFlightNotice from '../components/PaymentInFlightNotice';
import Conversion from '../components/Conversion';
import Header from '../components/Header';
import KeyValue from '../components/KeyValue';
import Screen from '../components/Screen';
import SwipeButton from '../components/SwipeButton';
import { ErrorMessage } from '../components/SuccessErrorMessage';

import FiatStore from '../stores/FiatStore';
import SettingsStore, {
    DEFAULT_SLIDE_TO_PAY_THRESHOLD
} from '../stores/SettingsStore';
import TransactionsStore from '../stores/TransactionsStore';

import type { DecodedOffer } from '../ldknode/LdkNodeInjection';

import { feeLimitSatsToMaxRoutingFeeMsat } from '../utils/AmountUtils';
import { getOfferPayBlockers } from '../utils/Bolt12OfferUtils';
import DateTimeUtils from '../utils/DateTimeUtils';
import FeeUtils from '../utils/FeeUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';
import { numberWithCommas } from '../utils/UnitsUtils';

interface Bolt12OfferReviewProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<
        'Bolt12OfferReview',
        {
            offer: string;
            decodedOffer: DecodedOffer;
            satAmount: string;
            timeoutSeconds?: string;
            feeLimitSat?: string;
        }
    >;
    FiatStore: FiatStore;
    SettingsStore: SettingsStore;
    TransactionsStore: TransactionsStore;
}

interface Bolt12OfferReviewState {
    swipeButtonKey: number;
}

@inject('FiatStore', 'SettingsStore', 'TransactionsStore')
@observer
export default class Bolt12OfferReview extends React.Component<
    Bolt12OfferReviewProps,
    Bolt12OfferReviewState
> {
    private focusListener: any;

    state = {
        swipeButtonKey: 0
    };

    componentDidMount() {
        // Reset the slide-to-pay slider position when the screen regains
        // focus, e.g. after backing out of a failed payment to retry
        const { navigation } = this.props;
        this.focusListener = navigation.addListener('focus', () => {
            this.setState({
                swipeButtonKey: this.state.swipeButtonKey + 1
            });
        });
    }

    componentWillUnmount() {
        if (this.focusListener) this.focusListener();
    }

    getFeeLimitSat = (): string => {
        const { route } = this.props;
        const { feeLimitSat, satAmount } = route.params;
        return (
            feeLimitSat ||
            FeeUtils.calculateDefaultRoutingFee(Number(satAmount)).toString()
        );
    };

    // The limit arrives as the text typed into FeeLimit. Text that can't be
    // turned into a cap ('1,000', '0,5', '-1') must not be shown and confirmed
    // here as if it applied
    hasUsableFeeLimit = (): boolean =>
        feeLimitSatsToMaxRoutingFeeMsat(this.getFeeLimitSat()) !== undefined;

    payOffer = () => {
        const { TransactionsStore, navigation, route } = this.props;
        const { offer, decodedOffer, satAmount, timeoutSeconds } = route.params;

        // The pay controls are disabled when the offer can't be paid, but
        // re-check here in case the handler fires through another path or the
        // offer expired after the last render
        if (getOfferPayBlockers(decodedOffer, satAmount).cannotPay) return;
        if (!this.hasUsableFeeLimit()) return;

        // Guard against double-submission: bail if a payment is already in
        // flight so a rapid double-tap or re-fired swipe can't dispatch twice
        if (TransactionsStore.paymentInFlight) return;

        TransactionsStore.sendPayment({
            offer,
            amount: satAmount,
            fee_limit_sat: this.getFeeLimitSat(),
            timeout_seconds: timeoutSeconds
        });

        navigation.navigate('SendingLightning');
    };

    // BOLT 12 amounts are quoted in the currency's minor unit (ISO 4217
    // exponent), so a $2.50 offer arrives as 250. Render it in the major
    // unit, falling back to two decimals for codes we don't carry rules for
    formatCurrencyAmount = (): string => {
        const { FiatStore, route } = this.props;
        const { currencyAmount, iso4217Code } = route.params.decodedOffer;

        if (currencyAmount == null) return '';

        const decimalPlaces =
            FiatStore.symbolLookup(iso4217Code || '')?.decimalPlaces ?? 2;

        const majorUnits = (
            currencyAmount / Math.pow(10, decimalPlaces)
        ).toFixed(decimalPlaces);

        return `(${majorUnits}${iso4217Code ? ` ${iso4217Code}` : ''})`;
    };

    render() {
        const { navigation, route, SettingsStore, TransactionsStore } =
            this.props;
        const { decodedOffer, satAmount } = route.params;
        const { settings } = SettingsStore;

        const slideToPayThreshold =
            settings?.payments?.slideToPayThreshold ??
            DEFAULT_SLIDE_TO_PAY_THRESHOLD;

        const {
            isExpired,
            isFiatDenominated,
            expectsQuantity,
            isUnderpaying,
            isMissingAmount,
            isFractionalAmount,
            offerAmountSats,
            cannotPay: cannotPayOffer
        } = getOfferPayBlockers(decodedOffer, satAmount);

        const hasUsableFeeLimit = this.hasUsableFeeLimit();
        const cannotPay = cannotPayOffer || !hasUsableFeeLimit;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Bolt12OfferReview.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />
                <ScrollView style={styles.content}>
                    {isExpired && (
                        <ErrorMessage
                            message={localeString(
                                'views.Bolt12OfferReview.expired'
                            )}
                        />
                    )}
                    {expectsQuantity && (
                        <ErrorMessage
                            message={localeString(
                                'views.Bolt12OfferReview.expectsQuantity'
                            )}
                        />
                    )}
                    {isFiatDenominated && (
                        <ErrorMessage
                            message={[
                                localeString(
                                    'views.Bolt12OfferReview.currencyDenominated'
                                ),
                                this.formatCurrencyAmount()
                            ]
                                .filter(Boolean)
                                .join(' ')}
                        />
                    )}
                    {isMissingAmount && !isFiatDenominated && (
                        <ErrorMessage
                            message={localeString(
                                'views.Send.payBolt12.specifyAmount'
                            )}
                        />
                    )}
                    {isFractionalAmount && !isFiatDenominated && (
                        <ErrorMessage
                            message={localeString(
                                'stores.TransactionsStore.wholeSats'
                            )}
                        />
                    )}
                    {isUnderpaying && (
                        <ErrorMessage
                            message={localeString(
                                'views.Bolt12OfferReview.belowOfferAmount'
                            ).replace(
                                '{amount}',
                                `${numberWithCommas(
                                    offerAmountSats || 0
                                )} ${localeString('general.sats')}`
                            )}
                        />
                    )}
                    {!hasUsableFeeLimit && (
                        <ErrorMessage
                            message={localeString(
                                'views.PaymentRequest.invalidFeeLimit'
                            )}
                        />
                    )}
                    <View style={styles.center}>
                        <Amount sats={satAmount} jumboText toggleable />
                        <View style={{ top: 10 }}>
                            <Conversion sats={satAmount} />
                        </View>
                    </View>
                    <View style={{ marginTop: 20 }}>
                        {decodedOffer.description && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.PaymentRequest.description'
                                )}
                                value={decodedOffer.description}
                            />
                        )}
                        {decodedOffer.issuer && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Bolt12OfferReview.issuer'
                                )}
                                value={decodedOffer.issuer}
                            />
                        )}
                        {decodedOffer.issuerSigningPubkey && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Bolt12OfferReview.issuerId'
                                )}
                                value={decodedOffer.issuerSigningPubkey}
                                sensitive
                            />
                        )}
                        {offerAmountSats && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Bolt12OfferReview.offerAmount'
                                )}
                                value={
                                    <Amount sats={offerAmountSats} toggleable />
                                }
                            />
                        )}
                        {decodedOffer.absoluteExpirySeconds && (
                            <KeyValue
                                keyValue={localeString('general.expiresOn')}
                                value={DateTimeUtils.listFormattedDate(
                                    decodedOffer.absoluteExpirySeconds
                                )}
                            />
                        )}
                        <KeyValue
                            keyValue={`${localeString(
                                'views.PaymentRequest.feeLimit'
                            )} (${localeString('general.sats')})`}
                            value={this.getFeeLimitSat()}
                        />
                    </View>
                </ScrollView>
                <View style={{ bottom: 10 }}>
                    <PaymentInFlightNotice
                        TransactionsStore={TransactionsStore}
                    />
                    {Number(satAmount) >= slideToPayThreshold ? (
                        <SwipeButton
                            key={this.state.swipeButtonKey}
                            onSwipeSuccess={this.payOffer}
                            disabled={
                                cannotPay || TransactionsStore.paymentInFlight
                            }
                            instructionText={localeString(
                                'views.PaymentRequest.slideToPay'
                            )}
                            containerStyle={{
                                backgroundColor: themeColor('secondaryText')
                            }}
                            swipeButtonStyle={{
                                backgroundColor: themeColor('text')
                            }}
                        />
                    ) : (
                        <View style={styles.button}>
                            <Button
                                title={localeString(
                                    'views.Bolt12OfferReview.payOffer'
                                )}
                                icon={{
                                    name: 'send',
                                    size: 25
                                }}
                                onPress={this.payOffer}
                                disabled={
                                    cannotPay ||
                                    TransactionsStore.paymentInFlight
                                }
                            />
                        </View>
                    )}
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    content: {
        paddingHorizontal: 20
    },
    center: {
        alignItems: 'center',
        marginTop: 20
    },
    button: {
        paddingTop: 15,
        paddingBottom: 15
    }
});
