import * as React from 'react';
import { StyleSheet, View, ScrollView, TouchableOpacity } from 'react-native';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Route } from '@react-navigation/native';

import { AdditionalOutput } from '../models/TransactionRequest';

import Screen from '../components/Screen';
import Header from '../components/Header';
import KeyValue from '../components/KeyValue';
import Amount from '../components/Amount';
import LoadingIndicator from '../components/LoadingIndicator';
import SwipeButton from '../components/SwipeButton';
import Button from '../components/Button';
import OnchainSendInFlightNotice from '../components/OnchainSendInFlightNotice';
import Text from '../components/Text';

import BackendUtils from '../utils/BackendUtils';
import { isWholeSatPerVbyte } from '../utils/FeeUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

import TransactionsStore from '../stores/TransactionsStore';
import SettingsStore from '../stores/SettingsStore';

import QR from '../assets/images/SVG/QR.svg';

interface VerifyOnChainParams {
    destination: string;
    fee: string;
    satAmount: string | number;
    amount: string;
    utxos: string[];
    account: string;
    additionalOutputs: AdditionalOutput[];
    fundMax: boolean;
}

interface VerifyOnChainProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<'VerifyOnChain', VerifyOnChainParams>;
    TransactionsStore: TransactionsStore;
    SettingsStore: SettingsStore;
}

interface VerifyOnChainState {
    bitcoinUnits: 'sats' | 'BTC';
    slideToPayThreshold: number;
    estimatedFee: number | null;
    loadingFeeEstimate: boolean;
}

@inject('TransactionsStore', 'SettingsStore')
@observer
export default class VerifyOnChain extends React.Component<VerifyOnChainProps> {
    state: VerifyOnChainState = {
        bitcoinUnits: 'sats',
        slideToPayThreshold: 10000,
        estimatedFee: null,
        loadingFeeEstimate: false
    };

    // set by the first confirmation on each visit to this screen. The
    // store's guard ends when the send answers, which a local node (LDK
    // Node, embedded LND) can do before SendingOnChain covers this
    // screen, so a second tap would start a second send. Try Again comes
    // back here, and the focus event re-arms the button.
    private confirmed = false;
    private focusListener: (() => void) | undefined;

    async componentDidMount() {
        const { navigation, SettingsStore } = this.props;
        this.focusListener = navigation.addListener('focus', () => {
            this.confirmed = false;
        });
        const settings = await SettingsStore.getSettings();
        this.setState({
            slideToPayThreshold: settings?.payments?.slideToPayThreshold
        });
        this.fetchFeeEstimate();
    }

    componentWillUnmount() {
        if (this.focusListener) {
            this.focusListener();
        }
    }

    fetchFeeEstimate = async () => {
        const { route } = this.props;
        const {
            destination,
            fee,
            satAmount,
            amount,
            utxos,
            account,
            additionalOutputs,
            fundMax
        } = route?.params || {};

        if (!BackendUtils.supportsOnchainFeeEstimation()) return;
        // the dry-run coin selection behind the estimate can't be
        // constrained to manually selected UTXOs, a non-default account,
        // or a send-max spend, so an estimate would mislead there
        if (fundMax) return;
        if (Array.isArray(utxos) && utxos.length > 0) return;
        if (account && account !== 'default') return;

        // LND backends only accept whole sat/vB >= 1; skip estimation if a
        // fractional or sub-1 rate reaches this screen so it never diverges
        // from what the wallet would submit
        if (!isWholeSatPerVbyte(fee)) return;
        const userRate = Number(fee);
        const primaryAmount = Number(satAmount || amount || 0);
        if (!destination || !(primaryAmount > 0)) return;

        const addr_to_amount: { [address: string]: string } = {
            [destination]: primaryAmount.toString()
        };
        if (Array.isArray(additionalOutputs)) {
            for (const output of additionalOutputs) {
                const outputAmount = Number(
                    output?.satAmount || output?.amount || 0
                );
                if (!output?.address || !(outputAmount > 0)) return;
                addr_to_amount[output.address] = (
                    Number(addr_to_amount[output.address] || 0) + outputAmount
                ).toString();
            }
        }

        this.setState({ loadingFeeEstimate: true });
        try {
            const result = await BackendUtils.estimateOnchainFee({
                addr_to_amount,
                target_conf: 6,
                spend_unconfirmed: true
            });
            const feeSat = Number(String(result?.fee_sat ?? ''));
            const hasNodeRate =
                result?.sat_per_vbyte != null &&
                String(result.sat_per_vbyte) !== '';
            const nodeRate = Number(String(result?.sat_per_vbyte ?? ''));
            const satPerKw = Number(String(result?.sat_per_kw ?? ''));
            const useSatPerKw =
                Number.isFinite(satPerKw) &&
                satPerKw > 0 &&
                (!hasNodeRate ||
                    (Number.isFinite(nodeRate) &&
                        Math.floor((satPerKw * 4) / 1000) === nodeRate));

            if (Number.isFinite(feeSat) && feeSat > 0 && useSatPerKw) {
                // WalletKit.EstimateFee provides the exact sat/kw rate LND
                // used for fee_sat (Lightning.EstimateFee truncates
                // sat_per_vbyte to a whole number); multiply before dividing
                // to avoid floating-point overshoot on exact multiples
                this.setState({
                    estimatedFee: Math.ceil(
                        (feeSat * userRate * 1000) / (satPerKw * 4)
                    ),
                    loadingFeeEstimate: false
                });
            } else if (
                Number.isFinite(feeSat) &&
                feeSat > 0 &&
                Number.isFinite(nodeRate) &&
                nodeRate > 0
            ) {
                // Fallback when sat_per_kw is unavailable or changed between
                // calls; multiply before dividing to avoid floating-point drift
                this.setState({
                    estimatedFee: Math.ceil((feeSat * userRate) / nodeRate),
                    loadingFeeEstimate: false
                });
            } else {
                this.setState({ loadingFeeEstimate: false });
            }
        } catch (e) {
            this.setState({ loadingFeeEstimate: false });
        }
    };

    toggleBitcoinUnits = () => {
        this.setState((prevState: VerifyOnChainState) => ({
            bitcoinUnits: prevState.bitcoinUnits === 'sats' ? 'BTC' : 'sats'
        }));
    };

    getTotalAmount = () => {
        const { route } = this.props;
        const { satAmount, amount, additionalOutputs } = route?.params || {};

        const primary = satAmount || amount || '0';
        let total = Number(primary || 0);
        if (Array.isArray(additionalOutputs)) {
            additionalOutputs.forEach((o) => {
                total += Number(o?.satAmount || o?.amount || 0);
            });
        }
        return total;
    };

    renderProminentAmount = () => {
        const total = this.getTotalAmount();

        return (
            <View style={styles.center}>
                <Amount
                    sats={total.toString()}
                    sensitive
                    jumboText
                    toggleable
                />
            </View>
        );
    };

    renderTransactionSummary = () => {
        const { route } = this.props;
        const { additionalOutputs, utxos } = route?.params || {};
        const addresses = this.getDestinationAddresses();
        const utxoCount = Array.isArray(utxos) ? utxos.length : 0;
        const hasMultipleOutputs =
            Array.isArray(additionalOutputs) && additionalOutputs.length > 0;

        return (
            <View style={styles.summary}>
                <Text
                    style={{
                        fontSize: 14,
                        color: themeColor('secondaryText'),
                        textAlign: 'center'
                    }}
                >
                    {`${addresses.length} ${localeString(
                        hasMultipleOutputs
                            ? 'general.destinations'
                            : 'general.destination'
                    )}`}
                </Text>

                {utxoCount > 0 && (
                    <Text
                        style={{
                            fontSize: 14,
                            color: themeColor('secondaryText'),
                            textAlign: 'center',
                            marginTop: 5
                        }}
                    >
                        {`${utxoCount} ${
                            utxoCount === 1
                                ? localeString('general.utxo')
                                : localeString('general.utxos')
                        }`}
                    </Text>
                )}
            </View>
        );
    };

    onConfirm = () => {
        const { navigation, TransactionsStore, SettingsStore, route } =
            this.props;

        // an earlier send still holds the store's guard, so sendCoins would
        // refuse this one and SendingOnChain would show the earlier send's
        // outcome as this one's
        if (this.confirmed || TransactionsStore.onchainSendInFlight) return;
        this.confirmed = true;

        const {
            destination,
            fee,
            satAmount,
            amount,
            utxos,
            account,
            additionalOutputs,
            fundMax
        } = route?.params || {};

        const request: any = {
            addr: destination,
            sat_per_vbyte: fee,
            amount: (satAmount || amount)?.toString(),
            spend_unconfirmed: true,
            additional_outputs: additionalOutputs,
            account
        };
        if (utxos && utxos.length > 0) request.utxos = utxos;

        if (fundMax) {
            if (SettingsStore.implementation === 'cln-rest') {
                request.amount = 'all';
            } else {
                if (request.amount) delete request.amount;
                request.send_all = true;
            }
        }

        TransactionsStore.sendCoins(request);
        navigation.navigate('SendingOnChain');
    };

    renderOutputs = (destination: string, primaryAmount: string | number) => {
        const { route } = this.props;
        const { bitcoinUnits } = this.state;
        const { additionalOutputs } = route?.params || {};
        const hasAdditional =
            Array.isArray(additionalOutputs) && additionalOutputs.length > 0;
        return (
            <View style={{ marginTop: 10 }}>
                <View style={{ marginTop: 10 }}>
                    <KeyValue
                        keyValue={
                            hasAdditional
                                ? `${localeString('general.destination')} #1`
                                : localeString('general.destination')
                        }
                        value={destination}
                        showCopyIcon
                    />
                    {hasAdditional && (
                        <TouchableOpacity onPress={this.toggleBitcoinUnits}>
                            <KeyValue
                                keyValue={localeString('general.amount')}
                                value={
                                    bitcoinUnits === 'sats' ? (
                                        <Amount
                                            fixedUnits="sats"
                                            sats={primaryAmount}
                                        />
                                    ) : (
                                        <Amount
                                            fixedUnits="BTC"
                                            sats={primaryAmount}
                                        />
                                    )
                                }
                                disableCopy
                            />
                        </TouchableOpacity>
                    )}
                </View>
                {Array.isArray(additionalOutputs) &&
                    additionalOutputs.map((o: any, idx: number) => (
                        <View key={`output-${idx}`} style={{ marginTop: 10 }}>
                            <KeyValue
                                keyValue={`${localeString(
                                    'general.destination'
                                )} #${idx + 2}`}
                                value={o?.address}
                                showCopyIcon
                            />
                            <TouchableOpacity onPress={this.toggleBitcoinUnits}>
                                <KeyValue
                                    keyValue={localeString('general.amount')}
                                    value={
                                        bitcoinUnits === 'sats' ? (
                                            <Amount
                                                fixedUnits="sats"
                                                sats={
                                                    o?.satAmount ||
                                                    o?.amount ||
                                                    '0'
                                                }
                                            />
                                        ) : (
                                            <Amount
                                                fixedUnits="BTC"
                                                sats={
                                                    o?.satAmount ||
                                                    o?.amount ||
                                                    '0'
                                                }
                                            />
                                        )
                                    }
                                    disableCopy
                                />
                            </TouchableOpacity>
                        </View>
                    ))}
            </View>
        );
    };

    renderInputs = () => {
        const { route } = this.props;
        const { utxos } = route?.params || {};
        if (!Array.isArray(utxos) || utxos.length === 0) return null;
        return (
            <View style={{ marginTop: 10 }}>
                <KeyValue
                    keyValue={localeString('general.utxos')}
                    value={utxos.length}
                />
                {utxos.map((u: string, idx: number) => (
                    <KeyValue
                        key={`utxo-${idx}`}
                        keyValue={`${localeString('views.PSBT.input')} #${
                            idx + 1
                        }`}
                        value={u}
                        showCopyIcon
                    />
                ))}
            </View>
        );
    };

    getDestinationAddresses = () => {
        const { route } = this.props;
        const { destination, additionalOutputs } = route?.params || {};

        const addresses: string[] = [];
        if (destination) {
            addresses.push(destination);
        }
        if (Array.isArray(additionalOutputs)) {
            additionalOutputs.forEach((output) => {
                if (output?.address) {
                    addresses.push(output.address);
                }
            });
        }
        return addresses;
    };

    renderQRButton = () => {
        const { navigation } = this.props;
        const addresses = this.getDestinationAddresses();

        if (!addresses || addresses.length === 0) {
            return <View />;
        }

        const addPrefixToAddresses = (addresses: string[], prefix: string) =>
            addresses.filter(Boolean).map((address) => `${prefix}${address}`);

        return (
            <TouchableOpacity
                onPress={() => {
                    navigation.navigate('MultiQR', {
                        addressData: addPrefixToAddresses(addresses, 'bitcoin:')
                    });
                }}
            >
                <QR fill={themeColor('text')} style={{ alignSelf: 'center' }} />
            </TouchableOpacity>
        );
    };

    render() {
        const { navigation, route, TransactionsStore } = this.props;
        const { destination, fee, satAmount, amount, account, fundMax } =
            route?.params;
        const {
            bitcoinUnits,
            slideToPayThreshold,
            estimatedFee,
            loadingFeeEstimate
        } = this.state;

        const totalAmount = this.getTotalAmount();
        const shouldUseSwipeButton = totalAmount >= slideToPayThreshold;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.VerifyOnChain.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    rightComponent={this.renderQRButton()}
                    navigation={navigation}
                />

                {this.renderProminentAmount()}
                {this.renderTransactionSummary()}

                <ScrollView contentContainerStyle={styles.content}>
                    {this.renderOutputs(
                        destination,
                        fundMax ? '0' : satAmount || amount || '0'
                    )}

                    {!!fee && (
                        <KeyValue
                            keyValue={localeString('views.Send.feeSatsVbyte')}
                            value={fee}
                        />
                    )}

                    {loadingFeeEstimate && (
                        <View style={{ marginTop: 10 }}>
                            <LoadingIndicator size={30} />
                        </View>
                    )}

                    {estimatedFee !== null && (
                        <>
                            <TouchableOpacity onPress={this.toggleBitcoinUnits}>
                                <KeyValue
                                    keyValue={localeString(
                                        'views.PaymentRequest.feeEstimate'
                                    )}
                                    value={
                                        <Amount
                                            fixedUnits={bitcoinUnits}
                                            sats={estimatedFee}
                                            sensitive
                                        />
                                    }
                                    infoModalText={localeString(
                                        'views.VerifyOnChain.feeEstimateInfo'
                                    )}
                                    disableCopy
                                />
                            </TouchableOpacity>
                            <TouchableOpacity onPress={this.toggleBitcoinUnits}>
                                <KeyValue
                                    keyValue={localeString(
                                        'general.totalAmount'
                                    )}
                                    value={
                                        <Amount
                                            fixedUnits={bitcoinUnits}
                                            sats={totalAmount + estimatedFee}
                                            sensitive
                                        />
                                    }
                                    disableCopy
                                />
                            </TouchableOpacity>
                        </>
                    )}

                    {this.renderInputs()}

                    {account && account !== 'default' && (
                        <KeyValue
                            keyValue={localeString('general.account')}
                            value={account}
                        />
                    )}
                </ScrollView>
                <View style={{ bottom: 10 }}>
                    <OnchainSendInFlightNotice
                        TransactionsStore={TransactionsStore}
                    />
                    {shouldUseSwipeButton ? (
                        <SwipeButton
                            onSwipeSuccess={this.onConfirm}
                            disabled={TransactionsStore.onchainSendInFlight}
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
                                title={localeString('views.Send.sendCoins')}
                                icon={{
                                    name: 'send',
                                    size: 25
                                }}
                                onPress={this.onConfirm}
                                disabled={TransactionsStore.onchainSendInFlight}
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
        paddingHorizontal: 15
    },
    button: {
        paddingHorizontal: 20
    },
    center: {
        alignItems: 'center',
        paddingVertical: 15
    },
    summary: {
        alignItems: 'center',
        paddingHorizontal: 20,
        paddingBottom: 15
    }
});
