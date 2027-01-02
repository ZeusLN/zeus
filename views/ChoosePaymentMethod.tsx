import * as React from 'react';
import { Route } from '@react-navigation/native';
import { StyleSheet, Text, View } from 'react-native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { LNURLWithdrawParams } from 'js-lnurl';
import { inject, observer } from 'mobx-react';
import Bolt11Utils from '../utils/Bolt11Utils';
import { CREQParams } from '../utils/CREQUtils';

import Header from '../components/Header';
import PaymentMethodList from '../components/LayerBalances/PaymentMethodList';
import Screen from '../components/Screen';
import Amount from '../components/Amount';
import {
    ErrorMessage,
    WarningMessage
} from '../components/SuccessErrorMessage';
import SyncingStatus from '../components/SyncingStatus';
import RecoveryStatus from '../components/RecoveryStatus';
import RescanStatus from '../components/RescanStatus';
import FeeEstimate from '../components/FeeEstimate';

import BalanceStore from '../stores/BalanceStore';
import ChannelsStore from '../stores/ChannelsStore';
import CashuStore from '../stores/CashuStore';
import UTXOsStore from '../stores/UTXOsStore';
import InvoicesStore from '../stores/InvoicesStore';

import { feeStore, settingsStore } from '../stores/Stores';

import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';
import BackendUtils from '../utils/BackendUtils';
import Invoice from '../models/Invoice';

interface RouteParams {
    value: string;
    satAmount: string;
    amountUnreadable?: boolean;
    lightning: string;
    lightningAddress: string;
    offer: string;
    clinkNoffer: string;
    creqParams: CREQParams | undefined;
    creqString: string | undefined;
    lnurlParams: LNURLWithdrawParams | undefined;
}

interface ChoosePaymentMethodProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<'ChoosePaymentMethod', RouteParams>;
    BalanceStore?: BalanceStore;
    ChannelsStore?: ChannelsStore;
    CashuStore?: CashuStore;
    UTXOsStore?: UTXOsStore;
    InvoicesStore?: InvoicesStore;
}

interface ChoosePaymentMethodState {
    value: string;
    satAmount: string;
    amountUnreadable: boolean;
    lightning: string;
    lightningAddress: string;
    offer: string;
    clinkNoffer: string;
    creqParams: CREQParams | undefined;
    creqString: string | undefined;
    lnurlParams: LNURLWithdrawParams | undefined;
    feeRate: string;
    // the Lightning route fee estimate for the invoice, queried by this
    // screen from its own decode
    lightningFee?: number;
    lightningFeeLoading: boolean;
    // the ecash melt fee for the invoice, from this screen's own quote
    ecashFee?: number;
    ecashFeeLoading: boolean;
    amountMismatch: boolean;
}

@inject(
    'BalanceStore',
    'ChannelsStore',
    'CashuStore',
    'UTXOsStore',
    'InvoicesStore'
)
@observer
export default class ChoosePaymentMethod extends React.Component<
    ChoosePaymentMethodProps,
    ChoosePaymentMethodState
> {
    private focusUnsubscribe?: () => void;
    private blurUnsubscribe?: () => void;
    private hasNavigatedAway = false;
    // bumped by every Lightning fee estimate, so an answer can tell whether
    // a newer one was started
    private lightningFeeRequestId = 0;
    private ecashFeeRequestId = 0;

    state: ChoosePaymentMethodState = {
        value: '',
        satAmount: '',
        amountUnreadable: false,
        lightning: '',
        lightningAddress: '',
        offer: '',
        clinkNoffer: '',
        creqParams: undefined,
        creqString: undefined,
        lnurlParams: undefined,
        feeRate: '',
        lightningFee: undefined,
        lightningFeeLoading: false,
        ecashFee: undefined,
        ecashFeeLoading: false,
        amountMismatch: false
    };

    componentDidMount() {
        const { route, navigation } = this.props;
        const params = route.params ?? {};
        this.initFromParams(params);
        this.blurUnsubscribe = navigation.addListener('blur', () => {
            this.hasNavigatedAway = true;
        });
        this.focusUnsubscribe = navigation.addListener('focus', () => {
            if (!this.hasNavigatedAway) return;
            this.hasNavigatedAway = false;
            const { lightning, lnurlParams, value } = this.state;
            this.fetchFeeEstimates({
                lightning,
                lnurlParams
            });
            this.fetchOnchainFees(value);
        });
    }

    componentWillUnmount() {
        this.focusUnsubscribe?.();
        this.blurUnsubscribe?.();
    }

    private decodeSatAmount(lightning: string): string | undefined {
        try {
            const decoded = Bolt11Utils.decode(lightning);
            const invoice = new Invoice(decoded);
            return invoice?.getRequestAmount?.toString() ?? undefined;
        } catch {
            return undefined;
        }
    }

    private initFromParams(params: Partial<RouteParams>) {
        const {
            value,
            satAmount,
            amountUnreadable,
            lightning,
            lightningAddress,
            offer,
            clinkNoffer,
            creqParams,
            creqString,
            lnurlParams
        } = params ?? {};

        const invoiceSatAmount = lightning
            ? this.decodeSatAmount(lightning)
            : undefined;
        const resolvedSatAmount =
            !satAmount && lightning ? invoiceSatAmount : satAmount;
        // a BIP 21 URI can carry an amount that differs from the amount
        // of its lightning invoice; the amount shown here is the former.
        // amount= holds whole sats, so a sub-sat invoice amount matches
        // when amount= is within 1 sat of it (rounded down or up). An
        // amount of 0 is not shown, so it is not compared either
        const amountMismatch =
            !!satAmount &&
            Number(satAmount) > 0 &&
            !!invoiceSatAmount &&
            Number(invoiceSatAmount) > 0 &&
            Math.abs(Number(invoiceSatAmount) - Number(satAmount)) >= 1;

        const stateUpdate: Partial<ChoosePaymentMethodState> = {
            ...(value && { value }),
            ...(resolvedSatAmount &&
                resolvedSatAmount !== '0' && { satAmount: resolvedSatAmount }),
            ...(amountUnreadable && { amountUnreadable: true }),
            ...(lightning && { lightning }),
            ...(lightningAddress && { lightningAddress }),
            ...(offer && { offer }),
            ...(clinkNoffer && { clinkNoffer }),
            ...(creqParams && { creqParams }),
            ...(creqString && { creqString }),
            ...(lnurlParams && { lnurlParams }),
            ...(amountMismatch && { amountMismatch })
        };
        if (Object.keys(stateUpdate).length > 0) {
            this.setState((prev) => ({ ...prev, ...stateUpdate }));
        }

        this.fetchFeeEstimates({ lightning, lnurlParams });
        this.fetchOnchainFees(value);
    }
    fetchOnchainFees = (value?: string) => {
        if (
            !value ||
            !BackendUtils.supportsOnchainReceiving() ||
            !settingsStore?.settings?.privacy?.enableMempoolRates
        ) {
            return;
        }
        feeStore.getOnchainFeesviaMempool();
    };

    private fetchFeeEstimates = async (override?: {
        lightning?: string;
        lnurlParams?: LNURLWithdrawParams;
    }) => {
        const lightning = override?.lightning ?? this.state.lightning;
        const lnurlParams = override?.lnurlParams ?? this.state.lnurlParams;
        const { InvoicesStore, CashuStore } = this.props;
        // for withdraws, lightning holds the raw LNURL, not a bolt11
        if (!lightning || lnurlParams?.tag === 'withdrawRequest') return;
        const tasks: Promise<void>[] = [];
        if (InvoicesStore) {
            tasks.push(this.fetchLightningFee(lightning));
        }
        if (BackendUtils.supportsCashuWallet() && CashuStore) {
            tasks.push(this.fetchEcashFee(lightning));
        }
        await Promise.all(tasks);
    };

    // Decodes the invoice for this screen's own fee row. The decode stays
    // here: a PaymentRequest that is open lower in the stack keeps the
    // invoice it is reviewing
    private fetchLightningFee = async (lightning: string) => {
        const { InvoicesStore } = this.props;
        const requestId = ++this.lightningFeeRequestId;
        this.setState({ lightningFee: undefined, lightningFeeLoading: true });

        let lightningFee: number | undefined;
        try {
            const pay_req = await InvoicesStore!.getPayReq(lightning);
            const { feeEstimate } = await InvoicesStore!.getRouteEstimate(
                pay_req
            );
            lightningFee = feeEstimate ?? undefined;
        } catch {
            // no estimate for a request the backend can't decode
        }

        // a newer estimate was started (the screen regained focus)
        if (requestId !== this.lightningFeeRequestId) return;
        this.setState({ lightningFee, lightningFeeLoading: false });
    };

    // Quotes the invoice for this screen's own fee row. The quote stays
    // here: a CashuPaymentRequest that is open lower in the stack keeps
    // the invoice and quotes it is reviewing
    private fetchEcashFee = async (lightning: string) => {
        const { CashuStore } = this.props;
        const requestId = ++this.ecashFeeRequestId;
        this.setState({ ecashFee: undefined, ecashFeeLoading: true });

        const { feeEstimate } = await CashuStore!.getPayReq(lightning);

        // a newer quote was started (the screen regained focus)
        if (requestId !== this.ecashFeeRequestId) return;
        this.setState({ ecashFee: feeEstimate, ecashFeeLoading: false });
    };

    get usesSendingCapacity() {
        // LND Accounts (litd) report a virtual balance via ChannelBalance while
        // ListChannels returns an empty list, so only substitute channel-derived
        // sending capacity when open channels are actually present.
        return (
            this.state.lnurlParams?.tag !== 'withdrawRequest' &&
            BackendUtils.supportsChannelManagement() &&
            !!this.props.ChannelsStore?.hasChannelData &&
            (this.props.ChannelsStore?.channels?.length ?? 0) > 0
        );
    }

    /**
     * What the wallet can route right now, and what gets displayed under the
     * "Available to send" label. Excludes channels whose peer is currently
     * disconnected.
     */
    get lightningPaymentBalance() {
        return this.usesSendingCapacity
            ? this.props.ChannelsStore!.totalOutbound
            : this.props.BalanceStore!.lightningBalance;
    }

    /**
     * What the wallet could route once every channel is connected. Used for
     * eligibility rather than display: a peer that is offline for a few
     * seconds after foregrounding should not turn into "not enough funds"
     * for a payment the wallet can actually afford.
     */
    get lightningSpendableBalance() {
        if (!this.usesSendingCapacity)
            return this.props.BalanceStore!.lightningBalance;
        const { totalOutbound, totalOutboundOffline } =
            this.props.ChannelsStore!;
        return totalOutbound + totalOutboundOffline;
    }

    /**
     * True when the payment only fits if offline channels come back. The row
     * stays selectable in that case, but the user is told why the payment may
     * not go through yet.
     */
    get hasOfflineCapacityGap() {
        if (!this.usesSendingCapacity) return false;
        const { totalOutbound, totalOutboundOffline } =
            this.props.ChannelsStore!;
        if (totalOutboundOffline <= 0) return false;
        if (totalOutbound === 0) return true;
        const satAmount = Number(this.state.satAmount);
        return !isNaN(satAmount) && satAmount > totalOutbound;
    }

    hasInsufficientFunds = () => {
        const { BalanceStore, CashuStore } = this.props;
        const { totalBlockchainBalance } = BalanceStore!;
        const { spendableBalanceSats: ecashBalance } = CashuStore!;
        const {
            value,
            lightning,
            lightningAddress,
            offer,
            clinkNoffer,
            lnurlParams
        } = this.state;

        // LNURL withdraws bring funds into the wallet;
        // no local balance is required to redeem them
        if (lnurlParams?.tag === 'withdrawRequest') return false;

        const satAmount = Number(this.state.satAmount);

        const onchain = Number(totalBlockchainBalance);
        const lightning_ = Number(this.lightningSpendableBalance);
        const ecash = Number(ecashBalance);
        const total = onchain + lightning_ + ecash;

        if (total === 0) return true;
        if (isNaN(satAmount) || satAmount <= 0) return false;

        const hasOnchain = onchain >= satAmount;
        const hasLightning = lightning_ >= satAmount;
        const hasEcash = ecash >= satAmount;

        const hasLightningPayment = !!(
            lightning ||
            lnurlParams ||
            lightningAddress ||
            offer ||
            clinkNoffer
        );
        const hasOnchainPayment =
            !!value && BackendUtils.supportsOnchainReceiving();

        if (!value && hasLightningPayment) return !hasLightning && !hasEcash;
        if (hasOnchainPayment && !hasLightningPayment) return !hasOnchain;

        if (
            hasOnchainPayment &&
            hasLightningPayment &&
            BackendUtils.supportsCashuWallet()
        ) {
            return !hasOnchain && !hasLightning && !hasEcash;
        }

        return total < satAmount;
    };

    render() {
        const { navigation, BalanceStore, CashuStore, UTXOsStore } = this.props;
        const {
            value,
            satAmount,
            amountUnreadable,
            lightning,
            lightningAddress,
            offer,
            clinkNoffer,
            creqParams,
            creqString,
            lnurlParams,
            feeRate,
            lightningFee,
            lightningFeeLoading,
            ecashFee,
            ecashFeeLoading,
            amountMismatch
        } = this.state;

        const { accounts } = UTXOsStore!;
        const { totalBlockchainBalance } = BalanceStore!;
        const { spendableBalanceSats } = CashuStore!;

        const isWithdraw = lnurlParams?.tag === 'withdrawRequest';
        // only fixed-amount withdraws (min === max) have a single
        // knowable amount before the redemption flow
        const withdrawSatAmount =
            isWithdraw &&
            lnurlParams &&
            lnurlParams.minWithdrawable === lnurlParams.maxWithdrawable
                ? Math.floor(lnurlParams.maxWithdrawable / 1000)
                : undefined;

        const hasInsufficientFunds = this.hasInsufficientFunds();
        const hasLightningPayment = !!(
            lightning ||
            lnurlParams ||
            lightningAddress ||
            offer ||
            clinkNoffer
        );
        const hasOnchainPayment =
            !!value && BackendUtils.supportsOnchainReceiving();
        const showFees =
            !!satAmount && (hasLightningPayment || hasOnchainPayment);
        const showAmountUnreadable = amountUnreadable && !satAmount;
        const showOnchainFeeInput =
            hasOnchainPayment &&
            BackendUtils.supportsOnchainSendFeeRate() &&
            !hasInsufficientFunds &&
            showFees &&
            !!settingsStore?.settings?.privacy?.enableMempoolRates;

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: isWithdraw
                            ? localeString(
                                  'views.ChoosePaymentMethod.selectReceiveMethod'
                              )
                            : localeString('views.Accounts.select'),
                        style: { color: themeColor('text') }
                    }}
                    navigation={navigation}
                />

                <RecoveryStatus navigation={navigation} />
                <RescanStatus navigation={navigation} />
                <SyncingStatus navigation={navigation} />

                {(!!satAmount || !!withdrawSatAmount) && (
                    <View style={styles.amountSection}>
                        <Text
                            style={[
                                styles.amountLabel,
                                {
                                    color: themeColor('secondaryText')
                                }
                            ]}
                        >
                            {isWithdraw
                                ? localeString('general.amount')
                                : localeString('views.Payment.paymentAmount')}
                        </Text>
                        <Amount
                            sats={satAmount || withdrawSatAmount}
                            sensitive
                            jumboText
                            toggleable
                        />
                    </View>
                )}
                {showAmountUnreadable && (
                    <View style={styles.errorSection}>
                        <WarningMessage
                            message={localeString('general.qrAmountUnreadable')}
                        />
                    </View>
                )}
                {amountMismatch && (
                    <View style={styles.errorSection}>
                        <WarningMessage
                            message={localeString(
                                'views.ChoosePaymentMethod.amountMismatch'
                            )}
                        />
                    </View>
                )}
                {hasInsufficientFunds && (
                    <View style={styles.errorSection}>
                        <ErrorMessage
                            message={localeString(
                                'stores.CashuStore.notEnoughFunds'
                            )}
                        />
                    </View>
                )}
                {!hasInsufficientFunds && this.hasOfflineCapacityGap && (
                    <View style={styles.errorSection}>
                        <WarningMessage
                            message={localeString(
                                'views.ChoosePaymentMethod.channelsOffline'
                            )}
                        />
                    </View>
                )}

                <PaymentMethodList
                    navigation={navigation}
                    // for payment method selection
                    value={value}
                    satAmount={satAmount}
                    amountUnreadable={showAmountUnreadable}
                    feeRate={this.state.feeRate}
                    lightning={lightning}
                    lightningAddress={lightningAddress}
                    offer={offer}
                    clinkNoffer={clinkNoffer}
                    creqParams={creqParams}
                    creqString={creqString}
                    lnurlParams={lnurlParams}
                    // balance data
                    lightningBalance={this.lightningPaymentBalance}
                    lightningEligibilityBalance={this.lightningSpendableBalance}
                    lightningBalanceLabel={
                        this.usesSendingCapacity
                            ? localeString(
                                  'views.ChoosePaymentMethod.availableToSend'
                              )
                            : undefined
                    }
                    onchainBalance={totalBlockchainBalance}
                    ecashBalance={spendableBalanceSats}
                    accounts={accounts}
                />

                <FeeEstimate
                    satAmount={satAmount}
                    lightning={lightning}
                    lnurlParams={lnurlParams}
                    lightningFee={lightningFee}
                    lightningFeeLoading={lightningFeeLoading}
                    ecashFee={ecashFee}
                    ecashFeeLoading={ecashFeeLoading}
                    visible={showFees && !hasInsufficientFunds}
                    showOnchainFeeInput={showOnchainFeeInput}
                    feeRate={feeRate}
                    onFeeChange={(fee) => this.setState({ feeRate: fee })}
                    navigation={navigation}
                />
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    amountSection: {
        paddingVertical: 15,
        alignItems: 'center'
    },
    amountLabel: {
        fontSize: 12,
        fontFamily: 'Roboto-Medium',
        textTransform: 'uppercase',
        letterSpacing: 1,
        marginBottom: 8
    },
    errorSection: {
        alignItems: 'center',
        paddingHorizontal: 20
    }
});
