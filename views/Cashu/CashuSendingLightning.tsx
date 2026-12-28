import * as React from 'react';
import {
    BackHandler,
    Dimensions,
    NativeEventSubscription,
    Text,
    View
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Route } from '@react-navigation/native';
import { loadDonationLnurl } from '../../utils/DonationUtils';

import LnurlPaySuccess from '../LnurlPay/Success';

import Button from '../../components/Button';
import Screen from '../../components/Screen';
import { Row } from '../../components/layout/Row';
import PaymentSuccessView from '../../components/PaymentSuccessView';
import PaymentErrorView from '../../components/PaymentErrorView';
import DonationInfoModal from '../../components/DonationInfoModal';
import DonationGiftIcon from '../../components/DonationGiftIcon';
import SendingLoadingView from '../../components/SendingLoadingView';
import { sendingStyles } from '../../components/sendingStyles';

import CashuStore, { CashuPaymentPlan } from '../../stores/CashuStore';
import ContactStore from '../../stores/ContactStore';
import LnurlPayStore from '../../stores/LnurlPayStore';

import ContactUtils from '../../utils/ContactUtils';
import { localeString } from '../../utils/LocaleUtils';
import {
    getSuccessWordmarkHeight,
    getSuccessWordmarkTopSpacing
} from '../../utils/PaymentSuccessLayoutUtils';
import { runWhenIdle } from '../../utils/SchedulingUtils';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';

import Storage from '../../storage';

import Clock from '../../assets/images/SVG/Clock.svg';
import Wordmark from '../../assets/images/SVG/wordmark-black.svg';

import PaymentDetailsSheet from '../../components/PaymentDetailsSheet';

interface CashuSendingLightningProps {
    navigation: NativeStackNavigationProp<any, any>;
    CashuStore: CashuStore;
    ContactStore: ContactStore;
    LnurlPayStore: LnurlPayStore;
    route: Route<
        'CashuSendingLightning',
        {
            donationAmount?: string;
            paymentAmount?: string;
            // what CashuPaymentRequest reviewed: the invoice and the
            // quotes to pay it with
            paymentPlan?: CashuPaymentPlan;
        }
    >;
}

interface CashuSendingLightningState {
    storedNotes: string;
    paymentType: string;
    payingDonation: boolean;
    showDonationInfo: boolean;
    donationHandled: boolean;
    donationPreimage: string;
    amountDonated: number | null;
    showPaymentDetails: boolean;
}

@inject('CashuStore', 'ContactStore', 'LnurlPayStore')
@observer
export default class CashuSendingLightning extends React.Component<
    CashuSendingLightningProps,
    CashuSendingLightningState
> {
    private backPressSubscription: NativeEventSubscription;

    private focusListener: (() => void) | undefined;

    private cancelPaymentKickoff: (() => void) | undefined;

    // One attempt per screen: CashuStore.paymentSuccess is shared with
    // later payments made while this screen stays mounted.
    private donationAttempted = false;

    // Whether the payment this screen started was paid, from its own
    // result. CashuStore.paymentSuccess is shared with every other payment,
    // including NWC payments made while this one fails or is still in
    // flight, so it can't decide whether to donate.
    private ownPaymentPaid = false;

    private mounted = false;

    private noteReadSeq = 0;

    constructor(props: CashuSendingLightningProps) {
        super(props);
        this.state = {
            storedNotes: '',
            payingDonation: false,
            showDonationInfo: false,
            donationHandled: false,
            donationPreimage: '',
            amountDonated: null,
            paymentType: 'main',
            showPaymentDetails: false
        };
    }

    componentDidMount() {
        const { CashuStore, navigation, route } = this.props;
        const { paymentAmount, paymentPlan } = route.params || {};

        // Reset payment state and start the payment once the JS thread is
        // free, so the melt does not jank the navigation transition. The
        // short timeout keeps the wait bounded on a busy thread; the kickoff
        // is cancelled on unmount so a screen the user has already left never
        // starts a payment.
        this.mounted = true;
        CashuStore.resetPaymentState();
        this.cancelPaymentKickoff = runWhenIdle(
            () =>
                CashuStore.payLnInvoiceFromEcash({
                    amount: paymentAmount,
                    plan: paymentPlan
                }).then((result) => {
                    // both success paths return the payment; every failure
                    // and the in-flight guard return undefined
                    this.ownPaymentPaid = !!result;
                    this.maybeSendDonation();
                }),
            500
        );

        this.focusListener = navigation.addListener('focus', () => {
            const readSeq = ++this.noteReadSeq;
            const noteKey = CashuStore.noteKey;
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
    }

    private maybeSendDonation = () => {
        // donationAmount is only set when CashuPaymentRequest resolved a
        // donation to send, against the same balance check it showed the
        // user. Deciding again here could send one that was never counted.
        const { donationAmount } = this.props.route.params || {};
        if (
            this.mounted &&
            this.ownPaymentPaid &&
            donationAmount &&
            !this.donationAttempted
        ) {
            this.donationAttempted = true;
            this.handleDonationPayment(donationAmount);
        }
    };

    handleDonationPayment = async (donationAmount: string) => {
        const { CashuStore } = this.props;
        this.setState({ payingDonation: true, paymentType: 'donation' });

        try {
            const paymentRequest = await loadDonationLnurl(donationAmount);
            if (!paymentRequest) {
                this.setState({ payingDonation: false });
                return;
            }

            if (__DEV__) {
                console.log(
                    'Initiating donation payment with amount:',
                    donationAmount
                );
            }
            const isDonationPayment = true;
            const plan = await CashuStore.getPayReq(paymentRequest);

            const donationPayment = await CashuStore.payLnInvoiceFromEcash({
                amount: donationAmount.toString(),
                plan,
                isDonationPayment
            });

            const payment = Array.isArray(donationPayment)
                ? donationPayment[0]
                : donationPayment;

            const donationState = (
                payment?.meltResponse?.quote?.state ||
                payment?.meltResponse?.state
            )
                ?.toString()
                ?.toUpperCase();
            const donationPaid =
                !!payment?.payment_preimage || donationState === 'PAID';

            if (!payment || !donationPaid) {
                console.log('Donation payment failed.');
                this.setState({ donationHandled: false });
                return;
            }

            const amountDonated = payment?.amount;
            const paymentPreimage = payment?.payment_preimage;

            this.setState({
                donationHandled: true,
                amountDonated: parseFloat(amountDonated?.toString() || '0'),
                donationPreimage: paymentPreimage || ''
            });
        } catch (error) {
            console.error('Failed to pay donation invoice:', error);
            this.setState({ donationHandled: false });
        } finally {
            this.setState({ payingDonation: false });
        }
    };

    private handleBackPress(): boolean {
        const { CashuStore, navigation } = this.props;
        if (
            !CashuStore.error &&
            (this.successfullySent(CashuStore) || this.inTransit(CashuStore))
        ) {
            navigation.popTo('Wallet');
            return true;
        }
        return false;
    }

    componentWillUnmount(): void {
        this.mounted = false;
        this.noteReadSeq++;
        this.cancelPaymentKickoff?.();
        if (this.focusListener) {
            this.focusListener();
        }
        this.backPressSubscription?.remove();
    }

    private successfullySent(cashuStore: CashuStore): boolean {
        return !!cashuStore.paymentSuccess;
    }

    // The mint took the melt for this screen's invoice but has not settled
    // it: payLnInvoiceFromEcash reports that as a paymentError, yet the
    // payment may still complete. inFlightPayment is shared with other
    // payments (NWC), so it only counts for the invoice paid here.
    private inTransit(cashuStore: CashuStore): boolean {
        const paymentRequest =
            this.props.route.params?.paymentPlan?.paymentRequest;
        const inFlight = cashuStore.inFlightPayment;
        return (
            !!cashuStore.paymentError &&
            !!paymentRequest &&
            !!inFlight?.isInTransit &&
            inFlight.bolt11 === paymentRequest
        );
    }

    render() {
        const { CashuStore, ContactStore, LnurlPayStore, navigation, route } =
            this.props;
        const amountFromRoute = Number(route.params?.paymentAmount);
        const {
            loading,
            paymentSuccess,
            error_msg,
            paymentPreimage,
            noteKey,
            paymentDuration,
            paymentFee
        } = CashuStore;
        // the invoice CashuPaymentRequest reviewed and handed over
        const payReq = route.params?.paymentPlan?.payReq;
        const payment_hash = payReq && payReq.payment_hash;
        const paymentAmount =
            amountFromRoute > 0 ? amountFromRoute : payReq?.getRequestAmount;
        const {
            storedNotes,
            donationHandled,
            paymentType,
            payingDonation,
            showPaymentDetails
        } = this.state;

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

        const success = this.successfullySent(CashuStore);
        const inTransit = this.inTransit(CashuStore);
        // an in-flight melt is not a failure: show it as pending instead
        const paymentError = !inTransit && CashuStore.paymentError;
        const paymentErrorMsg = inTransit ? '' : CashuStore.paymentErrorMsg;
        const windowSize = Dimensions.get('window');

        // Show loading animation until we have a result (success, in
        // flight or error)
        const showLoading = !paymentSuccess && !CashuStore.paymentError;

        if (showLoading) {
            return (
                <Screen>
                    <SendingLoadingView />
                </Screen>
            );
        }

        return (
            <Screen>
                <DonationInfoModal
                    isOpen={this.state.showDonationInfo}
                    onClose={() => this.setState({ showDonationInfo: false })}
                    donationHandled={donationHandled}
                    amountDonated={this.state.amountDonated}
                    donationPreimage={this.state.donationPreimage}
                />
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
                            {!paymentError && (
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
                            {!paymentError && !inTransit && (
                                <PaymentSuccessView
                                    paymentAmount={paymentAmount}
                                    feeAmount={paymentFee}
                                    paymentDuration={paymentDuration}
                                />
                            )}
                            {inTransit && (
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
                                    <Clock
                                        color={themeColor('bitcoin')}
                                        width={windowSize.height * 0.16}
                                        height={windowSize.height * 0.16}
                                    />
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
                            {(!!paymentError || !!paymentErrorMsg) && (
                                <PaymentErrorView
                                    errorMessage={paymentErrorMsg || error_msg}
                                />
                            )}
                            {!paymentError &&
                                !inTransit &&
                                payment_hash === LnurlPayStore.paymentHash &&
                                LnurlPayStore.successAction &&
                                // the preimage is only needed to decrypt
                                // LUD-10 aes success actions
                                (LnurlPayStore.successAction.tag !== 'aes' ||
                                    !!paymentPreimage) && (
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
                                            preimage={paymentPreimage || ''}
                                            scrollable={true}
                                            maxHeight={windowSize.height * 0.15}
                                        />
                                    </View>
                                )}
                        </SafeAreaView>

                        {!!success && !paymentError && !paymentErrorMsg && (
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
                                feeAmount={paymentFee}
                                paymentDuration={paymentDuration}
                                memo={payReq?.getMemo}
                                note={storedNotes || undefined}
                                contact={matchedContact}
                                lightningAddress={lightningAddress}
                                paymentHash={payment_hash}
                                paymentPreimage={paymentPreimage}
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
                            {noteKey && !paymentError && !paymentErrorMsg && (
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
                                {(paymentErrorMsg ==
                                    'FAILURE_REASON_NO_ROUTE' ||
                                    paymentErrorMsg ==
                                        localeString(
                                            'error.failureReasonNoRoute'
                                        )) && (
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
                                {(!!paymentErrorMsg || !!paymentError) && (
                                    <>
                                        <Button
                                            title={localeString(
                                                'views.SendingLightning.tryAgain'
                                            )}
                                            icon={{
                                                name: 'rotate-ccw',
                                                type: 'feather',
                                                size: 25
                                            }}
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
                                        <Button
                                            title={localeString(
                                                'views.Settings.Ecash.cashuTroubleshooting'
                                            )}
                                            icon={{
                                                name: 'life-buoy',
                                                type: 'feather',
                                                size: 25
                                            }}
                                            onPress={() => {
                                                UrlUtils.goToUrl(
                                                    'https://docs.zeusln.com/cashu#i-get-an-error-saying-outputs-have-already-been-signed-before-or-already-spent-what-should-i-do'
                                                );
                                            }}
                                            containerStyle={{
                                                width: '100%',
                                                margin: 3
                                            }}
                                            secondary
                                        />
                                    </>
                                )}

                                <Button
                                    title={localeString(
                                        'views.SendingLightning.goToWallet'
                                    )}
                                    icon={{
                                        name: 'list',
                                        size: 25,
                                        color: themeColor('background')
                                    }}
                                    onPress={() => {
                                        navigation.popTo('Wallet');
                                    }}
                                    buttonStyle={{ height: 40 }}
                                    titleStyle={{
                                        color: themeColor('background')
                                    }}
                                    containerStyle={{
                                        width: '100%',
                                        margin: 3
                                    }}
                                />
                            </View>
                        </SafeAreaView>
                    </>
                )}
            </Screen>
        );
    }
}
