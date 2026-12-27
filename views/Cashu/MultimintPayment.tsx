import * as React from 'react';
import {
    ActivityIndicator,
    Dimensions,
    FlatList,
    StyleSheet,
    Text,
    View,
    BackHandler,
    NativeEventSubscription
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import { Icon, ListItem } from '@rneui/themed';

import Amount from '../../components/Amount';
import Button from '../../components/Button';
import DonationGiftIcon from '../../components/DonationGiftIcon';
import DonationInfoModal from '../../components/DonationInfoModal';
import Header from '../../components/Header';
import MintAvatar from '../../components/MintAvatar';
import PaymentDetailsSheet from '../../components/PaymentDetailsSheet';
import PaymentSuccessView from '../../components/PaymentSuccessView';
import Screen from '../../components/Screen';
import { sendingStyles } from '../../components/sendingStyles';

import CashuStore, { CashuPaymentPlan } from '../../stores/CashuStore';

import {
    MintPaymentStatus,
    MintProgressInfo,
    MultinutPaymentStep
} from '../../utils/CashuUtils';
import {
    calculateTotalWithDonation,
    loadDonationLnurl
} from '../../utils/DonationUtils';
import { localeString } from '../../utils/LocaleUtils';
import {
    getSuccessWordmarkHeight,
    getSuccessWordmarkTopSpacing
} from '../../utils/PaymentSuccessLayoutUtils';
import { themeColor } from '../../utils/ThemeUtils';
import UrlUtils from '../../utils/UrlUtils';
import Storage from '../../storage';

import ErrorIcon from '../../assets/images/SVG/ErrorIcon.svg';
import Wordmark from '../../assets/images/SVG/wordmark-black.svg';

interface MultimintPaymentProps {
    navigation: NativeStackNavigationProp<any, any>;
    route: Route<
        'MultimintPayment',
        {
            paymentAmount?: string;
            // what CashuPaymentRequest reviewed: the invoice and the
            // quotes to pay it with
            paymentPlan?: CashuPaymentPlan;
            donationAmount?: string;
        }
    >;
    CashuStore?: CashuStore;
}

interface MultimintPaymentState {
    mints: MintProgressInfo[];
    totalSelectedBalance: number;
    step: MultinutPaymentStep;
    isProcessing: boolean;
    paymentStarted: boolean;
    error?: string;
    showPaymentDetails: boolean;
    storedNotes: string;
    paymentType: 'main' | 'donation';
    payingDonation: boolean;
    donationHandled: boolean;
    showDonationInfo: boolean;
    donationPreimage: string;
    amountDonated: number | null;
}

@inject('CashuStore')
@observer
export default class MultimintPayment extends React.Component<
    MultimintPaymentProps,
    MultimintPaymentState
> {
    private focusListener: (() => void) | undefined;
    private backPressSubscription: NativeEventSubscription | undefined;
    private paymentAmountSat: number = 0;
    private donationToSend: number = 0;
    private paymentHash?: string;
    private paymentMemo?: string;
    private noteReadSeq = 0;

    constructor(props: MultimintPaymentProps) {
        super(props);

        const { CashuStore, route } = props;
        const selectedMintUrls = CashuStore?.multiMintSelectedUrls || [];
        const selectedMintSet = new Set(selectedMintUrls);
        // the plan CashuPaymentRequest reviewed and handed over
        const plan = route.params?.paymentPlan;
        const availableMints =
            CashuStore?.getMultimintInfo(plan?.meltQuotes) || [];

        const selectedMints =
            selectedMintUrls.length > 0
                ? availableMints.filter((mint) =>
                      selectedMintSet.has(mint.mintUrl)
                  )
                : availableMints;
        const effectiveMints =
            selectedMints.length > 0 ? selectedMints : availableMints;

        const totalSelectedBalance = effectiveMints.reduce(
            (sum, mint) => sum + Number(mint.balance || 0),
            0
        );

        const requestAmount =
            plan?.payReq?.getRequestAmount ||
            Number(route.params?.paymentAmount || 0);
        const feeEstimate = Number(plan?.feeEstimate) || 0;
        // The donation is drawn from the same mints right after the invoice
        // is paid, so it has to be covered before the payment starts. It is
        // resolved once here and executePayment sends that same number, so
        // the coverage check and the send cannot disagree.
        this.donationToSend = Number(route.params?.donationAmount) || 0;
        const totalNeeded = calculateTotalWithDonation(
            requestAmount,
            feeEstimate,
            this.donationToSend
        );

        // The mints listed here are only the ones in the invoice's plan, and
        // the planner stops once the invoice is covered. getPayReq counted
        // every mint the invoice and the donation can be drawn from.
        const spendableBalance =
            Number(plan?.mintBalance) || totalSelectedBalance;

        const hasNoMintsSelected = effectiveMints.length === 0;
        const hasInsufficientBalance =
            totalNeeded > spendableBalance && spendableBalance > 0;

        this.paymentAmountSat = requestAmount;
        this.paymentHash = plan?.payReq?.payment_hash;
        this.paymentMemo = plan?.payReq?.getMemo;

        this.state = {
            mints: effectiveMints,
            totalSelectedBalance,
            step:
                hasNoMintsSelected || hasInsufficientBalance
                    ? MultinutPaymentStep.FAILED
                    : MultinutPaymentStep.PROCESSING,
            isProcessing: false,
            paymentStarted: false,
            error: hasNoMintsSelected
                ? localeString('views.Cashu.MultimintPayment.noMintsSelected')
                : hasInsufficientBalance
                ? (() => {
                      const selfSend = plan?.plannerSkips?.find(
                          (s) => s.reason === 'selfSend'
                      );
                      if (selfSend) {
                          return localeString(
                              'stores.CashuStore.notEnoughFundsSelfSend',
                              {
                                  mintName:
                                      CashuStore?.getMintName?.(
                                          selfSend.mintUrl
                                      ) || selfSend.mintUrl
                              }
                          );
                      }
                      return localeString('stores.CashuStore.notEnoughFunds');
                  })()
                : undefined,
            showPaymentDetails: false,
            storedNotes: '',
            paymentType: 'main',
            payingDonation: false,
            donationHandled: false,
            showDonationInfo: false,
            donationPreimage: '',
            amountDonated: null
        };
    }

    componentDidMount(): void {
        const { navigation, CashuStore } = this.props;

        this.focusListener = navigation.addListener('focus', () => {
            const readSeq = ++this.noteReadSeq;
            const noteKey = CashuStore?.noteKey;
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
            this.handleBackPress
        );

        if (this.state.step !== MultinutPaymentStep.FAILED) {
            this.executePayment();
        }
    }

    componentWillUnmount(): void {
        this.noteReadSeq++;
        if (this.focusListener) {
            this.focusListener();
        }
        this.backPressSubscription?.remove();
    }

    // The screen below is the review of the same invoice, which offers to
    // pay it again. Like the header, which has no back button once the
    // payment starts, keep this screen while the payment is in flight, and
    // go to the wallet once it has succeeded. A failed payment may go back.
    private handleBackPress = (): boolean => {
        const { step } = this.state;
        if (step === MultinutPaymentStep.COMPLETE) {
            this.props.navigation.popTo('Wallet');
            return true;
        }
        return step === MultinutPaymentStep.PROCESSING;
    };

    onProgressUpdate = (progressInfo: {
        step: MultinutPaymentStep;
        mints: MintProgressInfo[];
        totalSelectedBalance: number;
        isProcessing: boolean;
    }) => {
        this.setState((prev) => ({
            mints: prev.mints.map((mint) => {
                const updated = progressInfo.mints.find(
                    (item) => item.mintUrl === mint.mintUrl
                );
                return updated ? { ...mint, ...updated } : mint;
            }),
            totalSelectedBalance:
                progressInfo.totalSelectedBalance ?? prev.totalSelectedBalance,
            isProcessing: progressInfo.isProcessing ?? prev.isProcessing,
            step: progressInfo.step || prev.step,
            error:
                progressInfo.step === MultinutPaymentStep.FAILED
                    ? prev.error
                    : undefined
        }));
    };

    executePayment = async () => {
        const { CashuStore, route } = this.props;

        try {
            this.setState((prev) => ({
                step: MultinutPaymentStep.PROCESSING,
                isProcessing: true,
                paymentStarted: true,
                error: undefined,
                mints: prev.mints.map((mint) => ({
                    ...mint,
                    status: MintPaymentStatus.IDLE,
                    error: undefined
                }))
            }));

            const payment = await CashuStore!!.payLnInvoiceFromEcash({
                amount: route.params?.paymentAmount,
                plan: route.params?.paymentPlan,
                onProgress: this.onProgressUpdate
            });

            if (!payment) {
                this.setState({
                    step: MultinutPaymentStep.FAILED,
                    isProcessing: false,
                    error:
                        CashuStore!!.paymentErrorMsg ||
                        localeString('stores.CashuStore.errorPayingInvoice')
                });
                return;
            }

            this.setState({
                step: MultinutPaymentStep.COMPLETE,
                isProcessing: false,
                error: undefined
            });

            // Send exactly what the coverage check in the constructor
            // counted, rather than deciding again here: re-reading the
            // store could send a donation the balance was never checked
            // against.
            if (this.donationToSend > 0) {
                void this.handleDonationPayment(this.donationToSend.toString());
            }
        } catch (error: any) {
            this.setState({
                step: MultinutPaymentStep.FAILED,
                isProcessing: false,
                error:
                    error?.message ||
                    localeString('stores.CashuStore.errorPayingInvoice')
            });
        }
    };

    handleDonationPayment = async (donationAmount: string) => {
        const { CashuStore } = this.props;

        this.setState({ payingDonation: true, paymentType: 'donation' });

        try {
            const paymentRequest = await loadDonationLnurl(donationAmount);
            if (!paymentRequest) {
                this.setState({
                    donationHandled: false,
                    amountDonated: parseFloat(donationAmount)
                });
                return;
            }

            const isDonationPayment = true;
            const plan = await CashuStore?.getPayReq(paymentRequest);
            const donationPayment = await CashuStore?.payLnInvoiceFromEcash({
                amount: donationAmount,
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

            if (!payment || donationState !== 'PAID') {
                this.setState({
                    donationHandled: false,
                    amountDonated: parseFloat(donationAmount)
                });
                return;
            }

            this.setState({
                donationHandled: true,
                amountDonated:
                    Number(payment?.amount) || parseFloat(donationAmount),
                donationPreimage: payment?.payment_preimage || ''
            });
        } catch (error) {
            console.error('Failed to pay donation invoice:', error);
            this.setState({
                donationHandled: false,
                amountDonated: parseFloat(donationAmount)
            });
        } finally {
            this.setState({ payingDonation: false });
        }
    };

    renderSeparator = () => (
        <View
            style={{
                height: 0.4,
                backgroundColor: themeColor('separator')
            }}
        />
    );

    renderMintItem = ({ item }: { item: MintProgressInfo }) => {
        const { isProcessing } = this.state;

        const getSubtitle = () => {
            if (item.status === MintPaymentStatus.SUCCESS) {
                return `${localeString('general.success')} | ${item.mintUrl}`;
            }
            if (item.status === MintPaymentStatus.FAILED) {
                return `${localeString('general.failed')} | ${
                    item.error || item.mintUrl
                }`;
            }
            if (item.status === MintPaymentStatus.IN_FLIGHT) {
                return `${localeString(
                    'views.Cashu.MultimintPayment.inFlight'
                )} | ${item.mintUrl}`;
            }
            if (item.status === MintPaymentStatus.PAYING && isProcessing) {
                return `${localeString(
                    'views.Cashu.MultimintPayment.paying'
                )} | ${item.mintUrl}`;
            }
            if (item.status === MintPaymentStatus.REQUESTING && isProcessing) {
                return `${localeString(
                    'views.Cashu.MultimintPayment.requesting'
                )} | ${item.mintUrl}`;
            }
            return item.mintUrl;
        };

        return (
            <ListItem
                containerStyle={{
                    borderBottomWidth: 0,
                    backgroundColor: 'transparent'
                }}
            >
                {(item.status === MintPaymentStatus.PAYING ||
                    item.status === MintPaymentStatus.REQUESTING) && (
                    <ActivityIndicator
                        size="small"
                        color={themeColor('highlight')}
                        style={{ marginRight: 10 }}
                    />
                )}

                {item.status === MintPaymentStatus.SUCCESS && (
                    <Icon
                        name="check-circle"
                        color={themeColor('success')}
                        size={20}
                        style={{ marginRight: 10 }}
                    />
                )}

                {item.status === MintPaymentStatus.FAILED && (
                    <Icon
                        name="error"
                        color={themeColor('error')}
                        size={20}
                        style={{ marginRight: 10 }}
                    />
                )}

                {item.status === MintPaymentStatus.IN_FLIGHT && (
                    <Icon
                        name="schedule"
                        color={themeColor('warning')}
                        size={20}
                        style={{ marginRight: 10 }}
                    />
                )}

                <ListItem.Content>
                    <ListItem.Title
                        style={{
                            color: themeColor('text'),
                            fontSize: 18,
                            fontFamily: 'Roboto-Regular'
                        }}
                    >
                        {item.mintName}
                    </ListItem.Title>
                    <ListItem.Subtitle
                        style={{
                            color: themeColor('secondaryText'),
                            fontSize: 12,
                            fontFamily: 'Lato-Regular',
                            flexWrap: 'wrap',
                            flexShrink: 1
                        }}
                    >
                        {getSubtitle()}
                    </ListItem.Subtitle>
                </ListItem.Content>
                <Amount sats={item.allocatedAmount || item.balance} sensitive />
            </ListItem>
        );
    };

    renderMintIcons = () => {
        const { mints } = this.state;
        const { CashuStore } = this.props;
        const successMints = mints.filter(
            (m) => m.status === MintPaymentStatus.SUCCESS
        );
        const displayMints = successMints.slice(0, 3);
        const remainingCount = successMints.length - displayMints.length;

        return (
            <View style={styles.mintIconsContainer}>
                {displayMints.map((mint, index) => {
                    const mintInfo = CashuStore?.mintInfos[mint.mintUrl];
                    return (
                        <View
                            key={mint.mintUrl}
                            style={[
                                styles.mintIconWrapperLarge,
                                {
                                    // eslint-disable-next-line zeus/no-negative-layout-offset -- intentional: overlapping mint avatars
                                    marginLeft: index > 0 ? -16 : 0,
                                    zIndex: 3 - index
                                }
                            ]}
                        >
                            <MintAvatar
                                iconUrl={mintInfo?.icon_url}
                                name={mintInfo?.name || mint.mintName}
                                size="medium"
                            />
                        </View>
                    );
                })}
                {remainingCount > 0 && (
                    <Text
                        style={{
                            ...styles.moreMintsText,
                            color: themeColor('secondaryText')
                        }}
                    >
                        +{remainingCount}
                    </Text>
                )}
            </View>
        );
    };

    render() {
        const { navigation, CashuStore } = this.props;
        const {
            mints,
            totalSelectedBalance,
            step,
            error,
            showPaymentDetails,
            storedNotes,
            paymentType,
            payingDonation,
            donationHandled,
            paymentStarted
        } = this.state;
        const windowSize = Dimensions.get('window');

        const paymentAmount = this.paymentAmountSat;

        const hasError = step === MultinutPaymentStep.FAILED || !!error;
        const errorMessage =
            error ||
            (step === MultinutPaymentStep.FAILED
                ? CashuStore?.paymentErrorMsg
                : undefined);
        const isComplete = step === MultinutPaymentStep.COMPLETE;
        // The mint may still pay a part in flight, and with it the invoice:
        // paying again could pay it twice
        const mayStillSettle = mints.some(
            (m) => m.status === MintPaymentStatus.IN_FLIGHT
        );

        return (
            <Screen>
                <DonationInfoModal
                    isOpen={this.state.showDonationInfo}
                    onClose={() => this.setState({ showDonationInfo: false })}
                    donationHandled={donationHandled}
                    amountDonated={this.state.amountDonated}
                    donationPreimage={this.state.donationPreimage}
                />

                {isComplete && !hasError && paymentType === 'donation' && (
                    <DonationGiftIcon
                        payingDonation={payingDonation}
                        donationHandled={donationHandled}
                        onPress={() =>
                            this.setState({ showDonationInfo: true })
                        }
                    />
                )}

                {!isComplete && (
                    <Header
                        leftComponent={paymentStarted ? undefined : 'Back'}
                        centerComponent={{
                            text: localeString(
                                'views.SendingLightning.sending'
                            ),
                            style: {
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular'
                            }
                        }}
                        navigation={navigation}
                    />
                )}

                {isComplete && !hasError ? (
                    <>
                        <SafeAreaView
                            edges={['top']}
                            style={sendingStyles.content}
                        >
                            <Wordmark
                                height={getSuccessWordmarkHeight(windowSize)}
                                width={windowSize.width}
                                fill={themeColor('highlight')}
                                style={{
                                    marginTop:
                                        getSuccessWordmarkTopSpacing(windowSize)
                                }}
                            />
                            <PaymentSuccessView
                                paymentAmount={paymentAmount}
                                feeAmount={CashuStore?.paymentFee}
                                paymentDuration={CashuStore?.paymentDuration}
                            />
                            {this.renderMintIcons()}
                        </SafeAreaView>
                    </>
                ) : (
                    <View style={styles.container}>
                        {hasError ? (
                            <View
                                style={{
                                    ...styles.statusWrap,
                                    paddingTop: windowSize.height * 0.05
                                }}
                            >
                                <ErrorIcon
                                    width={windowSize.height * 0.13}
                                    height={windowSize.height * 0.13}
                                />
                                <Text
                                    style={{
                                        color: themeColor('warning'),
                                        fontFamily: 'Roboto-Regular',
                                        fontSize: 32,
                                        marginTop: 24
                                    }}
                                >
                                    {localeString('general.error')}
                                </Text>
                                {!!errorMessage && (
                                    <Text
                                        style={{
                                            color: themeColor('warning'),
                                            textAlign: 'center',
                                            fontFamily: 'Roboto-Regular',
                                            marginTop: 8,
                                            paddingHorizontal: 12
                                        }}
                                    >
                                        {errorMessage}
                                    </Text>
                                )}
                            </View>
                        ) : (
                            <View
                                style={{
                                    ...styles.statusWrap,
                                    paddingTop: windowSize.height * 0.05
                                }}
                            >
                                <View style={{ marginBottom: 8 }}>
                                    <Amount
                                        sats={paymentAmount}
                                        sensitive
                                        toggleable
                                        jumboText
                                    />
                                </View>

                                <View
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        marginTop: 8
                                    }}
                                >
                                    <Text
                                        style={{
                                            color: themeColor('secondaryText'),
                                            marginRight: 6,
                                            fontFamily: 'Roboto-Regular'
                                        }}
                                    >
                                        {localeString(
                                            'views.Cashu.MultimintPayment.totalAvailable'
                                        )}
                                    </Text>
                                    <Amount
                                        sats={totalSelectedBalance}
                                        sensitive
                                        color="secondaryText"
                                    />
                                </View>
                            </View>
                        )}

                        <FlatList
                            data={mints}
                            renderItem={this.renderMintItem}
                            keyExtractor={(item) => item.mintUrl}
                            style={styles.mintsList}
                            showsVerticalScrollIndicator={false}
                            ItemSeparatorComponent={this.renderSeparator}
                        />
                    </View>
                )}

                {isComplete && !hasError && (
                    <PaymentDetailsSheet
                        isOpen={showPaymentDetails}
                        onOpen={() =>
                            this.setState({ showPaymentDetails: true })
                        }
                        onClose={() =>
                            this.setState({ showPaymentDetails: false })
                        }
                        paymentAmount={paymentAmount}
                        feeAmount={CashuStore?.paymentFee}
                        paymentDuration={CashuStore?.paymentDuration}
                        memo={this.paymentMemo}
                        note={storedNotes || undefined}
                        paymentHash={this.paymentHash || undefined}
                        paymentPreimage={CashuStore?.paymentPreimage}
                        mintPayments={mints
                            .filter(
                                (m) => m.status === MintPaymentStatus.SUCCESS
                            )
                            .map((m) => {
                                const mintInfo =
                                    CashuStore?.mintInfos[m.mintUrl];
                                return {
                                    mintUrl: m.mintUrl,
                                    mintName: m.mintName,
                                    iconUrl: mintInfo?.icon_url,
                                    amount: m.allocatedAmount || 0,
                                    fee: m.feePaid
                                };
                            })}
                        navigation={navigation}
                    />
                )}

                <View
                    style={[
                        styles.bottomSection,
                        isComplete && { marginTop: 15 }
                    ]}
                >
                    {isComplete && !hasError && CashuStore?.noteKey && (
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
                                    noteKey: CashuStore.noteKey
                                })
                            }
                            secondary
                        />
                    )}

                    {hasError && (
                        <>
                            {!mayStillSettle && (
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
                                    secondary
                                />
                            )}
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
                                secondary
                            />
                        </>
                    )}

                    {step !== MultinutPaymentStep.PROCESSING && (
                        <Button
                            title={localeString(
                                'views.SendingLightning.goToWallet'
                            )}
                            icon={{
                                name: 'list',
                                size: 25,
                                color: themeColor('background')
                            }}
                            onPress={() => navigation.popTo('Wallet')}
                            buttonStyle={{ height: 40 }}
                            titleStyle={{ color: themeColor('background') }}
                        />
                    )}
                </View>
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        paddingHorizontal: 20
    },
    statusWrap: {
        alignItems: 'center',
        justifyContent: 'space-evenly'
    },
    mintsList: {
        flex: 1,
        marginBottom: 20,
        marginTop: 10
    },
    bottomSection: {
        width: '100%',
        justifyContent: 'space-between',
        gap: 15,
        bottom: 15
    },
    mintIconsContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        marginTop: 8,
        marginBottom: 8
    },
    mintIconWrapperLarge: {
        width: 42,
        height: 42,
        borderRadius: 21,
        overflow: 'hidden'
    },
    moreMintsText: {
        fontFamily: 'Roboto-Regular',
        fontSize: 15,
        marginLeft: 4
    }
});
