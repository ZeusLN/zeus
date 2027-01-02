import * as React from 'react';
import {
    BackHandler,
    Dimensions,
    NativeEventSubscription,
    Text,
    View
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { reaction } from 'mobx';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Route } from '@react-navigation/native';
import { getRouteStack } from '../NavigationService';

import { loadDonationLnurl } from '../utils/DonationUtils';

import LnurlPaySuccess from './LnurlPay/Success';

import Button from '../components/Button';
import Screen from '../components/Screen';
import { Row } from '../components/layout/Row';
import PaymentSuccessView from '../components/PaymentSuccessView';
import PaymentErrorView from '../components/PaymentErrorView';
import PendingAnimation from '../components/PendingAnimation';
import DonationInfoModal from '../components/DonationInfoModal';
import SendingLoadingView from '../components/SendingLoadingView';
import DonationGiftIcon from '../components/DonationGiftIcon';
import { sendingStyles } from '../components/sendingStyles';

import BalanceStore from '../stores/BalanceStore';
import ChannelsStore from '../stores/ChannelsStore';
import ContactStore from '../stores/ContactStore';
import LnurlPayStore from '../stores/LnurlPayStore';
import PaymentsStore from '../stores/PaymentsStore';
import TransactionsStore from '../stores/TransactionsStore';
import NodeInfoStore from '../stores/NodeInfoStore';

import Base64Utils from '../utils/Base64Utils';
import BackendUtils from '../utils/BackendUtils';
import ContactUtils from '../utils/ContactUtils';
import { localeString } from '../utils/LocaleUtils';
import {
    getSuccessWordmarkHeight,
    getSuccessWordmarkTopSpacing
} from '../utils/PaymentSuccessLayoutUtils';
import { themeColor } from '../utils/ThemeUtils';

import Storage from '../storage';

import Wordmark from '../assets/images/SVG/wordmark-black.svg';
import PaymentDetailsSheet from '../components/PaymentDetailsSheet';

import { getFeePercentage } from '../utils/AmountUtils';

// how long a payment may stay on the sending screen before the user is
// offered a way back to the wallet. A hold invoice can keep a payment
// pending for minutes or longer, well past the payment timeout.
export const PENDING_EXIT_DELAY_MS = 10000;

interface SendingLightningProps {
    navigation: NativeStackNavigationProp<any, any>;
    BalanceStore: BalanceStore;
    ChannelsStore: ChannelsStore;
    ContactStore: ContactStore;
    LnurlPayStore: LnurlPayStore;
    PaymentsStore: PaymentsStore;
    route: Route<
        'SendingLightning',
        {
            donationAmount?: string;
            enableDonations: boolean;
            // id TransactionsStore.sendPayment returned for this payment
            paymentSequence?: number | null;
        }
    >;
    TransactionsStore: TransactionsStore;
    NodeInfoStore: NodeInfoStore;
}

interface SendingLightningState {
    storedNotes: string;
    wasSuccessful: boolean;
    currentPayment: any;
    paymentType: string;
    payingDonation: boolean;
    showDonationInfo: boolean;
    donationHandled: boolean;
    donationPreimage: string;
    amountDonated: number | null;
    donationEnhancedPath: any;
    donationPathExists: boolean;
    donationFee: string;
    donationFeePercentage: string;
    showPaymentDetails: boolean;
    pendingExitOffered: boolean;
}

@inject(
    'BalanceStore',
    'ChannelsStore',
    'ContactStore',
    'LnurlPayStore',
    'PaymentsStore',
    'TransactionsStore',
    'NodeInfoStore'
)
@observer
export default class SendingLightning extends React.Component<
    SendingLightningProps,
    SendingLightningState
> {
    private backPressSubscription: NativeEventSubscription;

    private focusListener: (() => void) | undefined;

    // One attempt per screen: a failed attempt re-runs componentDidUpdate,
    // and TransactionsStore's status is shared with later payments.
    private donationAttempted = false;

    // The payment this screen shows, as identified by sendPayment. Null
    // when the in-flight guard dropped it. TransactionsStore's result is
    // for the latest payment, which can be a later one sent while this
    // screen is still mounted underneath.
    private readonly paymentSequence: number | null;

    private pendingExitTimer: ReturnType<typeof setTimeout> | undefined;

    private pendingExitDisposer: (() => void) | undefined;

    private noteReadSeq = 0;

    constructor(props: SendingLightningProps) {
        super(props);
        this.paymentSequence = props.route.params?.paymentSequence ?? null;
        this.state = {
            storedNotes: '',
            currentPayment: null,
            wasSuccessful: false,
            payingDonation: false,
            showDonationInfo: false,
            donationHandled: false,
            donationPreimage: '',
            amountDonated: null,
            paymentType: 'main',
            donationEnhancedPath: null,
            donationPathExists: false,
            donationFee: '',
            donationFeePercentage: '',
            showPaymentDetails: false,
            pendingExitOffered: false
        };
    }

    componentDidMount() {
        const { TransactionsStore, navigation } = this.props;

        this.focusListener = navigation.addListener('focus', () => {
            this.setState({ showDonationInfo: false });
            const readSeq = ++this.noteReadSeq;
            const noteKey: string = TransactionsStore.noteKey;
            if (!noteKey) {
                this.setState({ storedNotes: '' });
                return;
            }
            Storage.getItem(noteKey)
                .then((storedNotes) => {
                    if (readSeq !== this.noteReadSeq) return;
                    this.setState({ storedNotes: storedNotes || '' });
                })
                .catch((error) => {
                    console.error('Error retrieving notes:', error);
                    if (readSeq === this.noteReadSeq) {
                        this.setState({ storedNotes: '' });
                    }
                });
        });

        this.backPressSubscription = BackHandler.addEventListener(
            'hardwareBackPress',
            this.handleBackPress.bind(this)
        );

        // The delay counts from when the payment takes the send guard,
        // which can be after this screen opens: a payment held back by the
        // graph sync prompt is not dispatched until the prompt is answered.
        this.pendingExitDisposer = reaction(
            () => TransactionsStore.paymentInFlight,
            (paymentInFlight) => {
                clearTimeout(this.pendingExitTimer);
                if (this.state.pendingExitOffered) {
                    this.setState({ pendingExitOffered: false });
                }
                if (paymentInFlight) {
                    this.pendingExitTimer = setTimeout(
                        () => this.setState({ pendingExitOffered: true }),
                        PENDING_EXIT_DELAY_MS
                    );
                }
            },
            { fireImmediately: true }
        );
    }

    componentDidUpdate(_prevProps: SendingLightningProps) {
        const {
            TransactionsStore,
            BalanceStore,
            ChannelsStore,
            NodeInfoStore,
            route
        } = this.props;

        const wasSuccessful = this.successfullySent(TransactionsStore);
        const { donationAmount, enableDonations } = route.params || {};

        if (wasSuccessful && !this.state.wasSuccessful) {
            this.setState({ wasSuccessful: true }, () => {
                this.fetchPayments();
                BalanceStore.getCombinedBalance();
                if (BackendUtils.supportsChannelManagement()) {
                    ChannelsStore.getChannels();
                }
            });
        } else if (!wasSuccessful && this.state.wasSuccessful) {
            this.setState({ wasSuccessful: false });
        }

        if (
            NodeInfoStore!.nodeInfo.isMainNet &&
            wasSuccessful &&
            this.paymentSequence !== null &&
            TransactionsStore.lastPaymentSequence === this.paymentSequence &&
            enableDonations &&
            donationAmount &&
            !this.donationAttempted
        ) {
            this.donationAttempted = true;
            this.handleDonationPayment(donationAmount);
        }
    }

    handleDonationPayment = async (donationAmount: string) => {
        const { TransactionsStore, PaymentsStore } = this.props;

        this.setState({ payingDonation: true, paymentType: 'donation' });

        try {
            const paymentRequest = await loadDonationLnurl(donationAmount);
            if (!paymentRequest) {
                this.setState({
                    payingDonation: false,
                    amountDonated: parseFloat(donationAmount)
                });
                return;
            }

            const result = await TransactionsStore.sendPaymentSilently({
                payment_request: paymentRequest
            });
            const { payment_error, status } = result || {};

            if (
                (typeof status === 'string' && status === 'FAILED') ||
                (typeof payment_error === 'string' && payment_error !== '')
            ) {
                this.setState({
                    payingDonation: false,
                    amountDonated: parseFloat(donationAmount ?? '')
                });
                return;
            }

            // A payment still pending has not settled: record no amount or
            // preimage for it
            if (typeof status === 'string' && status === 'IN_FLIGHT') {
                this.setState({ payingDonation: false });
                return;
            }

            // NWC reports no amount; the donation invoice is for the
            // entered amount
            const amountDonated =
                result?.num_satoshis ||
                result?.value_sat ||
                result.amount_msat / 1000 ||
                parseFloat(donationAmount);
            let donationFee = '';

            if (result?.amount_msat && result?.amount_sent_msat) {
                const msatSent = +result.amount_sent_msat
                    .toString()
                    .replace('msat', '');
                const msat = +result.amount_msat.toString().replace('msat', '');
                donationFee = ((msatSent - msat) / 1000).toString();
            } else if (result?.fee_msat) {
                // NWC reports the fee only here: its payment list has
                // fees_paid, not fee_msat
                donationFee = (Number(result.fee_msat) / 1000).toString();
            }

            let payment_preimage = '';
            // NWC names it preimage
            const preimage = result?.payment_preimage ?? result?.preimage;
            if (preimage) {
                if (typeof preimage !== 'string' && preimage.data) {
                    payment_preimage = Base64Utils.bytesToHex(preimage.data);
                } else if (typeof preimage === 'string') {
                    payment_preimage = preimage;
                }
            }

            const payments = await PaymentsStore.getPayments({
                maxPayments: 1,
                reversed: true
            });
            const payment = payments?.[0];

            // getFee reads LNbits' negative fee_msat as positive. Only a
            // payment with fee_msat is used: on CLN payments[0] is not the
            // donation, so its fee comes from the result above
            if (payment?.fee_msat) {
                donationFee = payment.getFee;
            }

            const donationFeePercentage = getFeePercentage(
                donationFee,
                amountDonated
            );

            let donationEnhancedPath = null;
            let donationPathExists = false;
            if (BackendUtils.isLNDBased() && payment?.enhancedPath) {
                donationEnhancedPath = payment.enhancedPath;
                donationPathExists =
                    donationEnhancedPath?.length > 0 &&
                    donationEnhancedPath[0][0];
            }

            this.setState({
                payingDonation: false,
                donationHandled: true,
                donationPreimage: payment_preimage || '',
                amountDonated,
                donationEnhancedPath,
                donationPathExists,
                donationFee,
                donationFeePercentage
            });
        } catch (err) {
            console.error('Donation payment failed:', err);
            this.setState({
                payingDonation: false,
                amountDonated: parseFloat(donationAmount)
            });
        }
    };

    fetchPayments = async () => {
        const { PaymentsStore, TransactionsStore } = this.props;
        try {
            const payments = await PaymentsStore.getPayments({
                maxPayments: 5,
                reversed: true
            });
            // An empty preimage would match any unsettled payment
            const { payment_preimage } = TransactionsStore;
            const matchingPayment = payment_preimage
                ? payments.find(
                      (payment: any) =>
                          payment.payment_preimage === payment_preimage
                  )
                : undefined;
            this.setState({ currentPayment: matchingPayment });
        } catch (error) {
            this.setState({ currentPayment: null });
            console.error('Failed to fetch payments', error);
        }
    };

    private handleBackPress(): boolean {
        const { TransactionsStore, navigation } = this.props;
        if (!navigation.isFocused()) return false;
        if (this.offersPendingExit(TransactionsStore)) {
            navigation.popTo('Wallet');
            return true;
        }
        // Stay here until the payment has a result: going back to the
        // payment screen while it is pending allows a second payment
        if (TransactionsStore.loading) return true;
        if (
            !TransactionsStore.error &&
            (this.successfullySent(TransactionsStore) ||
                this.inTransit(TransactionsStore))
        ) {
            navigation.popTo('Wallet');
            return true;
        }
        return false;
    }

    componentWillUnmount(): void {
        this.noteReadSeq++;
        if (this.focusListener) {
            this.focusListener();
        }
        this.backPressSubscription?.remove();
        if (this.pendingExitDisposer) {
            this.pendingExitDisposer();
        }
        clearTimeout(this.pendingExitTimer);
    }

    // The payment has held the send guard for PENDING_EXIT_DELAY_MS. Leaving
    // this screen leaves the send guard and the payment's result handling
    // in TransactionsStore as they are.
    private offersPendingExit(transactionStore: TransactionsStore): boolean {
        return (
            this.state.pendingExitOffered &&
            transactionStore.loading &&
            transactionStore.paymentInFlight
        );
    }

    private successfullySent(transactionStore: TransactionsStore): boolean {
        if (this.inTransit(transactionStore)) return false;
        return (
            transactionStore.payment_route ||
            transactionStore.status === 'complete' ||
            transactionStore.status === 'SUCCEEDED' ||
            transactionStore.status === 2
        );
    }

    private inTransit(transactionStore: TransactionsStore): boolean {
        return (
            transactionStore.status === 'IN_FLIGHT' ||
            transactionStore.status === 1
        );
    }

    render() {
        const { TransactionsStore, ContactStore, LnurlPayStore, navigation } =
            this.props;
        const {
            loading,
            error,
            error_msg,
            payment_hash,
            payment_preimage,
            payment_fee,
            payment_error,
            paymentRejectedByRecipient,
            noteKey,
            paymentDuration,
            paymentOutcomeUnverified,
            paymentInFlight
        } = TransactionsStore;

        const {
            storedNotes,
            currentPayment,
            donationHandled,
            paymentType,
            payingDonation,
            showPaymentDetails
        } = this.state;

        const enhancedPath = currentPayment?.enhancedPath;
        const paymentAmount = currentPayment?.getAmount;
        const feeAmount = payment_fee || currentPayment?.getFee;

        // the address was looked up for one LNURL-pay invoice; don't show
        // it as the recipient of a different payment
        const lightningAddress =
            payment_hash && payment_hash === LnurlPayStore.paymentHash
                ? LnurlPayStore.lightningAddress
                : undefined;
        const matchedContact = ContactUtils.findContactByLightningAddress(
            lightningAddress,
            ContactStore?.contacts
        );

        const success = this.successfullySent(TransactionsStore);
        const inTransit = this.inTransit(TransactionsStore);
        const isNoRouteError =
            payment_error === 'FAILURE_REASON_NO_ROUTE' ||
            payment_error === localeString('error.failureReasonNoRoute');
        const isTimeoutError =
            payment_error === 'FAILURE_REASON_TIMEOUT' ||
            payment_error === localeString('error.failureReasonTimeout');
        const isEmbeddedLnd =
            BackendUtils.isLocalWallet() && BackendUtils.isLNDBased();
        const windowSize = Dimensions.get('window');

        const stack = getRouteStack();
        const isSwap = stack.filter((route) => route.name === 'SwapDetails')[0];

        return (
            <Screen>
                <DonationInfoModal
                    isOpen={this.state.showDonationInfo}
                    onClose={() => this.setState({ showDonationInfo: false })}
                    donationHandled={donationHandled}
                    amountDonated={this.state.amountDonated}
                    donationPreimage={this.state.donationPreimage}
                    donationFee={this.state.donationFee}
                    donationFeePercentage={this.state.donationFeePercentage}
                    donationEnhancedPath={this.state.donationEnhancedPath}
                    donationPathExists={this.state.donationPathExists}
                    navigation={navigation}
                />
                {loading && <SendingLoadingView />}
                {this.offersPendingExit(TransactionsStore) && (
                    // opaque so the loading animation does not run behind
                    // the text and the button
                    <SafeAreaView
                        edges={['bottom']}
                        style={{
                            position: 'absolute',
                            bottom: 0,
                            left: 0,
                            right: 0,
                            alignItems: 'center',
                            paddingTop: 10,
                            paddingBottom: 15,
                            backgroundColor: themeColor('background')
                        }}
                    >
                        <Text
                            style={{
                                textAlign: 'center',
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular',
                                padding: 20,
                                fontSize: 14
                            }}
                        >
                            {localeString(
                                'views.SendingLightning.stillPending'
                            )}
                        </Text>
                        <Button
                            title={localeString(
                                'views.SendingLightning.goToWallet'
                            )}
                            onPress={() => navigation.popTo('Wallet')}
                            buttonStyle={{ height: 40, width: '100%' }}
                            titleStyle={{ color: themeColor('background') }}
                            containerStyle={{ width: '100%', margin: 3 }}
                        />
                    </SafeAreaView>
                )}
                {paymentType === 'donation' && (
                    <DonationGiftIcon
                        payingDonation={payingDonation}
                        donationHandled={donationHandled}
                        onPress={() =>
                            this.setState({ showDonationInfo: true })
                        }
                    />
                )}

                {!loading && (
                    <>
                        <SafeAreaView
                            edges={['top']}
                            style={sendingStyles.content}
                        >
                            {(!!success || !!inTransit) && !error && (
                                <Wordmark
                                    height={getSuccessWordmarkHeight(
                                        windowSize
                                    )}
                                    width={windowSize.width}
                                    fill={themeColor('highlight')}
                                    style={{
                                        marginTop:
                                            getSuccessWordmarkTopSpacing(
                                                windowSize
                                            )
                                    }}
                                />
                            )}
                            {!!success && !error && (
                                <PaymentSuccessView
                                    paymentAmount={paymentAmount}
                                    feeAmount={feeAmount}
                                    paymentDuration={paymentDuration}
                                />
                            )}
                            {!!inTransit && !error && (
                                <View
                                    style={{
                                        flex: 1,
                                        justifyContent: 'center',
                                        padding: 20,
                                        marginTop: 10,
                                        marginBottom: 10,
                                        alignItems: 'center'
                                    }}
                                >
                                    <PendingAnimation />
                                    <Text
                                        style={{
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular',
                                            fontSize:
                                                windowSize.width *
                                                windowSize.scale *
                                                0.014,
                                            marginTop: windowSize.height * 0.03,
                                            textAlign: 'center'
                                        }}
                                    >
                                        {localeString(
                                            'views.SendingLightning.inTransit'
                                        )}
                                    </Text>
                                </View>
                            )}
                            {(!!error || !!payment_error) && (
                                <PaymentErrorView
                                    errorMessage={payment_error || error_msg}
                                    rejectedByRecipient={
                                        paymentRejectedByRecipient
                                    }
                                />
                            )}
                            {!!success &&
                                !error &&
                                payment_hash === LnurlPayStore.paymentHash &&
                                LnurlPayStore.successAction &&
                                // the preimage is only needed to decrypt
                                // LUD-10 aes success actions
                                (LnurlPayStore.successAction.tag !== 'aes' ||
                                    !!payment_preimage) && (
                                    <View
                                        style={{
                                            width: '90%',
                                            marginBottom: 8
                                        }}
                                    >
                                        <LnurlPaySuccess
                                            color="white"
                                            domain={LnurlPayStore.domain}
                                            successAction={
                                                LnurlPayStore.successAction
                                            }
                                            preimage={payment_preimage || ''}
                                            scrollable={true}
                                            maxHeight={windowSize.height * 0.15}
                                        />
                                    </View>
                                )}
                        </SafeAreaView>

                        {!!success && !error && !payment_error && (
                            <PaymentDetailsSheet
                                isOpen={showPaymentDetails}
                                onOpen={() =>
                                    this.setState({
                                        showPaymentDetails: true
                                    })
                                }
                                onClose={() =>
                                    this.setState({
                                        showPaymentDetails: false
                                    })
                                }
                                paymentAmount={paymentAmount}
                                feeAmount={feeAmount}
                                paymentDuration={paymentDuration}
                                memo={currentPayment?.getMemo}
                                note={storedNotes || undefined}
                                contact={matchedContact}
                                lightningAddress={lightningAddress}
                                paymentHash={payment_hash}
                                paymentPreimage={payment_preimage || undefined}
                                enhancedPath={enhancedPath}
                                navigation={navigation}
                            />
                        )}

                        <Row
                            align="flex-end"
                            style={{
                                marginTop: 10,
                                marginBottom: 15,
                                alignSelf: 'center'
                            }}
                        >
                            {noteKey && !error && !payment_error && (
                                <Button
                                    title={
                                        storedNotes
                                            ? localeString(
                                                  'views.SendingLightning.UpdateNote'
                                              )
                                            : localeString(
                                                  'views.SendingLightning.AddANote'
                                              )
                                    }
                                    onPress={() =>
                                        navigation.navigate('AddNotes', {
                                            noteKey
                                        })
                                    }
                                    secondary
                                    buttonStyle={{ height: 40, width: '100%' }}
                                    containerStyle={{
                                        maxWidth: '100%'
                                    }}
                                />
                            )}
                        </Row>

                        <SafeAreaView edges={['bottom']}>
                            <View
                                style={[
                                    sendingStyles.buttons,
                                    !noteKey && { marginTop: 14 }
                                ]}
                            >
                                {isNoRouteError && (
                                    <Text
                                        style={{
                                            textAlign: 'center',
                                            color: 'white',
                                            fontFamily: 'Roboto-Regular',
                                            padding: 20,
                                            fontSize: 14
                                        }}
                                    >
                                        {localeString(
                                            'views.SendingLightning.lowFeeLimitMessage'
                                        )}
                                    </Text>
                                )}
                                {isEmbeddedLnd &&
                                    (isNoRouteError || isTimeoutError) && (
                                        <Text
                                            style={{
                                                textAlign: 'center',
                                                color: themeColor('text'),
                                                fontFamily: 'Roboto-Regular',
                                                paddingHorizontal: 20,
                                                paddingTop: isNoRouteError
                                                    ? 0
                                                    : 20,
                                                paddingBottom: 15,
                                                fontSize: 14
                                            }}
                                        >
                                            {localeString(
                                                'views.SendingLightning.resetRoutingProfileHint'
                                            )}
                                        </Text>
                                    )}
                                {paymentOutcomeUnverified && (
                                    <Text
                                        style={{
                                            textAlign: 'center',
                                            color: themeColor('text'),
                                            fontFamily: 'Roboto-Regular',
                                            padding: 20,
                                            fontSize: 14
                                        }}
                                    >
                                        {localeString(
                                            'views.SendingLightning.trackingStopped'
                                        )}
                                    </Text>
                                )}
                                {(!!payment_error || !!error) &&
                                    !paymentRejectedByRecipient && (
                                        /* retrying an invoice the recipient
                                            rejected or canceled fails the
                                            same way. The send guard is still
                                            held while the node is checked for
                                            this payment, so a retry would be
                                            silently ignored */
                                        <Button
                                            title={localeString(
                                                paymentInFlight
                                                    ? 'views.SendingLightning.checkingPayment'
                                                    : 'views.SendingLightning.tryAgain'
                                            )}
                                            icon={{
                                                name: 'rotate-ccw',
                                                type: 'feather',
                                                size: 25
                                            }}
                                            disabled={paymentInFlight}
                                            onPress={() => navigation.goBack()}
                                            buttonStyle={{
                                                backgroundColor: 'white',
                                                height: 40
                                            }}
                                            containerStyle={{
                                                width: '100%',
                                                margin: 3
                                            }}
                                        />
                                    )}
                                {BackendUtils.isLocalWallet() &&
                                    (!!payment_error ||
                                        !!error ||
                                        !!inTransit ||
                                        paymentOutcomeUnverified) && (
                                        <Button
                                            title={localeString(
                                                'views.Settings.EmbeddedNode.Troubleshooting.title'
                                            )}
                                            icon={{
                                                name: 'life-buoy',
                                                type: 'feather',
                                                size: 25
                                            }}
                                            onPress={() => {
                                                navigation.navigate(
                                                    'EmbeddedNodeTroubleshooting'
                                                );
                                            }}
                                            containerStyle={{
                                                width: '100%',
                                                margin: 3
                                            }}
                                            secondary
                                        />
                                    )}

                                {(!!error ||
                                    !!payment_error ||
                                    !!success ||
                                    !!inTransit) && (
                                    <Row
                                        align="flex-end"
                                        style={{
                                            alignSelf: 'center'
                                        }}
                                    >
                                        <Button
                                            title={localeString(
                                                'views.SendingLightning.goToWallet'
                                            )}
                                            icon={
                                                isSwap
                                                    ? undefined
                                                    : {
                                                          name: 'list',
                                                          size: 25,
                                                          color: themeColor(
                                                              'background'
                                                          )
                                                      }
                                            }
                                            onPress={() => {
                                                navigation.popTo('Wallet');
                                            }}
                                            buttonStyle={{
                                                height: 40,
                                                width: '100%'
                                            }}
                                            titleStyle={{
                                                color: themeColor('background')
                                            }}
                                            containerStyle={{
                                                maxWidth: isSwap
                                                    ? '45%'
                                                    : '100%',
                                                paddingRight: isSwap ? 5 : 0,
                                                margin: 3
                                            }}
                                        />
                                        {isSwap && (
                                            <Button
                                                title={localeString(
                                                    'views.Sending.goToSwap'
                                                )}
                                                titleStyle={{
                                                    color: themeColor(
                                                        'background'
                                                    )
                                                }}
                                                containerStyle={{
                                                    maxWidth: '45%',
                                                    paddingLeft: isSwap ? 5 : 0
                                                }}
                                                onPress={() =>
                                                    navigation.popTo(
                                                        'SwapDetails',
                                                        { ...isSwap.params }
                                                    )
                                                }
                                                buttonStyle={{
                                                    height: 40,
                                                    width: '100%'
                                                }}
                                                tertiary
                                            />
                                        )}
                                    </Row>
                                )}
                            </View>
                        </SafeAreaView>
                    </>
                )}
            </Screen>
        );
    }
}
