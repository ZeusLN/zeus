import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { reaction } from 'mobx';
import { inject, observer } from 'mobx-react';
import { Route } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import Amount from '../../components/Amount';
import Button from '../../components/Button';
import Header from '../../components/Header';
import KeyValue from '../../components/KeyValue';
import LoadingIndicator from '../../components/LoadingIndicator';
import Screen from '../../components/Screen';
import {
    SuccessMessage,
    WarningMessage,
    ErrorMessage
} from '../../components/SuccessErrorMessage';

import CashuStore from '../../stores/CashuStore';
import ModalStore from '../../stores/ModalStore';

import { payViaNfcTap } from '../../utils/NFCUtils';
import { localeString } from '../../utils/LocaleUtils';
import { themeColor } from '../../utils/ThemeUtils';

import {
    creqPaymentError,
    findCompatibleMint,
    CREQParams
} from '../../utils/CREQUtils';

interface CREQPaymentProps {
    navigation: NativeStackNavigationProp<any, any>;
    CashuStore: CashuStore;
    ModalStore: ModalStore;
    route: Route<
        'CREQPayment',
        {
            creqParams: CREQParams;
            creqString: string;
            /** the Lightning invoice the request came with, if any */
            invoice?: string;
        }
    >;
}

interface CREQPaymentState {
    loading: boolean;
    success: boolean;
    error: string;
    paidAmount?: number;
    previewLoading: boolean;
    offlineTotal?: number;
    offlineOverpay: number;
    previewError: string;
}

@inject('CashuStore', 'ModalStore')
@observer
export default class CREQPayment extends React.Component<
    CREQPaymentProps,
    CREQPaymentState
> {
    private unmounted = false;
    private previewRequestId = 0;
    private stopPreviewReaction?: () => void;

    state: CREQPaymentState = {
        loading: false,
        success: false,
        error: '',
        paidAmount: undefined,
        previewLoading: false,
        offlineTotal: undefined,
        offlineOverpay: 0,
        previewError: ''
    };

    componentDidMount() {
        this.refreshOfflinePreview();
        this.stopPreviewReaction = reaction(
            () => {
                const mint = this.getCompatibleMint();
                return [
                    this.props.CashuStore.isOffline,
                    mint,
                    mint
                        ? this.props.CashuStore.mintBalances?.[mint]
                        : undefined,
                    this.props.route.params.creqParams.amount
                ];
            },
            () => {
                this.refreshOfflinePreview();
            }
        );
    }

    componentWillUnmount() {
        this.unmounted = true;
        this.stopPreviewReaction?.();
    }

    refreshOfflinePreview = async () => {
        const { CashuStore } = this.props;
        const { creqParams } = this.props.route.params;
        const compatibleMint = this.getCompatibleMint();
        const requestError = creqPaymentError(creqParams);
        const reqId = ++this.previewRequestId;

        if (
            !CashuStore.isOffline ||
            !compatibleMint ||
            requestError ||
            creqParams.amount == null
        ) {
            this.setState({
                previewLoading: false,
                offlineTotal: undefined,
                offlineOverpay: 0,
                previewError: ''
            });
            return;
        }

        if (!CashuStore.previewSendForRequest) {
            this.setState({
                previewLoading: false,
                offlineTotal: undefined,
                offlineOverpay: 0,
                previewError: localeString(
                    'views.Cashu.CREQPayment.failedToCreateToken'
                )
            });
            return;
        }

        this.setState({ previewLoading: true, previewError: '' });
        try {
            const { total, overpay } = await CashuStore.previewSendForRequest(
                compatibleMint,
                creqParams.amount
            );
            if (this.unmounted || reqId !== this.previewRequestId) return;
            this.setState({
                previewLoading: false,
                offlineTotal: total,
                offlineOverpay: overpay,
                previewError: ''
            });
        } catch (e: any) {
            if (this.unmounted || reqId !== this.previewRequestId) return;
            this.setState({
                previewLoading: false,
                offlineTotal: undefined,
                offlineOverpay: 0,
                previewError:
                    e?.message ||
                    localeString('views.Cashu.CREQPayment.failedToCreateToken')
            });
        }
    };

    // One NFC session reads the tag, checks it still holds this request,
    // then creates the token and writes it back
    payViaNfc = async () => {
        const { CashuStore, ModalStore } = this.props;
        const { creqParams, invoice } = this.props.route.params;
        const maxAmount = CashuStore.isOffline
            ? this.state.offlineTotal ?? creqParams.amount
            : creqParams.amount;

        this.setState({ loading: true, error: '' });
        const result = await payViaNfcTap(ModalStore, CashuStore, {
            expected: creqParams,
            expectedInvoice: invoice,
            ...(maxAmount != null && { maxAmount })
        });

        if (result.status === 'paid') {
            this.setState({
                loading: false,
                success: true,
                paidAmount: result.amount
            });
        } else if (result.status === 'failed') {
            this.setState({ loading: false, error: result.error });
            this.refreshOfflinePreview();
        } else {
            this.setState({ loading: false });
        }
    };

    getCompatibleMint(): string | undefined {
        const { CashuStore } = this.props;
        const { creqParams } = this.props.route.params;
        return findCompatibleMint(
            creqParams,
            CashuStore.mintUrls,
            CashuStore.mintBalances,
            CashuStore.selectedMintUrl
        );
    }

    render() {
        const { CashuStore, navigation } = this.props;
        const { creqParams } = this.props.route.params;
        const {
            loading,
            success,
            error,
            paidAmount,
            previewLoading,
            offlineTotal,
            offlineOverpay,
            previewError
        } = this.state;

        const isOffline = Boolean(CashuStore.isOffline);
        const compatibleMint = this.getCompatibleMint();
        const requestError = creqPaymentError(creqParams);
        const errorMessage =
            error ||
            previewError ||
            (requestError ? localeString(requestError) : '');
        const displayAmount =
            isOffline && offlineTotal != null
                ? offlineTotal
                : creqParams.amount;
        const payDisabled =
            !compatibleMint ||
            !!requestError ||
            previewLoading ||
            (isOffline && offlineTotal == null);

        return (
            <Screen>
                <Header
                    leftComponent="Back"
                    centerComponent={{
                        text: localeString('views.Payment.title'),
                        style: {
                            color: themeColor('text'),
                            fontFamily: 'Roboto-Regular'
                        }
                    }}
                    navigation={navigation}
                />

                {loading && (
                    <View style={{ marginTop: 40 }}>
                        <LoadingIndicator />
                    </View>
                )}

                {!!errorMessage && (
                    <View style={styles.content}>
                        <ErrorMessage message={errorMessage} />
                    </View>
                )}

                {success && (
                    <View style={styles.content}>
                        <SuccessMessage
                            message={localeString('general.success')}
                        />
                        {paidAmount != null && (
                            <View style={styles.center}>
                                <Amount
                                    sats={paidAmount}
                                    jumboText
                                    toggleable
                                />
                            </View>
                        )}
                    </View>
                )}

                {!loading && !success && (
                    <View style={styles.content}>
                        {isOffline &&
                            offlineOverpay > 0 &&
                            offlineTotal != null && (
                                <WarningMessage
                                    message={localeString(
                                        'views.Cashu.CREQPayment.offlineOverpayWarning',
                                        {
                                            total: offlineTotal,
                                            overpay: offlineOverpay
                                        }
                                    )}
                                />
                            )}

                        {isOffline && offlineOverpay === 0 && (
                            <WarningMessage
                                message={localeString(
                                    'cashu.offlineSend.warning'
                                )}
                            />
                        )}

                        {displayAmount != null && (
                            <View style={styles.center}>
                                <Amount
                                    sats={displayAmount}
                                    jumboText
                                    toggleable
                                />
                            </View>
                        )}

                        {isOffline &&
                            offlineOverpay > 0 &&
                            creqParams.amount != null && (
                                <>
                                    <KeyValue
                                        keyValue={localeString(
                                            'views.Cashu.CREQPayment.requestedAmount'
                                        )}
                                        value={`${
                                            creqParams.amount
                                        } ${localeString('general.sats')}`}
                                    />
                                    <KeyValue
                                        keyValue={localeString(
                                            'cashu.offlineSend.overpayEstimate'
                                        )}
                                        value={`+${offlineOverpay} ${localeString(
                                            'general.sats'
                                        )}`}
                                    />
                                </>
                            )}

                        {!!creqParams.description && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.PaymentRequest.description'
                                )}
                                value={creqParams.description}
                            />
                        )}

                        {creqParams.mints && creqParams.mints.length > 0 && (
                            <KeyValue
                                keyValue={localeString('cashu.mint')}
                                value={creqParams.mints.join(', ')}
                            />
                        )}

                        {!!compatibleMint && (
                            <KeyValue
                                keyValue={localeString(
                                    'views.Cashu.CashuPaymentRequest.sendingFrom'
                                )}
                                value={compatibleMint}
                            />
                        )}

                        <View style={styles.button}>
                            <Button
                                title={localeString(
                                    'views.Cashu.CREQPayment.payViaNfc'
                                )}
                                icon={{ name: 'nfc', size: 25 }}
                                onPress={this.payViaNfc}
                                disabled={payDisabled}
                            />
                        </View>
                    </View>
                )}
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    content: {
        paddingHorizontal: 20,
        paddingTop: 10
    },
    center: {
        alignItems: 'center',
        marginTop: 25,
        marginBottom: 25
    },
    button: {
        paddingTop: 30,
        paddingBottom: 15
    }
});
