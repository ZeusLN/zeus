import * as React from 'react';
import {
    BackHandler,
    Dimensions,
    NativeEventSubscription,
    StyleSheet,
    Text,
    View
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { inject, observer } from 'mobx-react';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';

import LightningLoadingPattern from '../components/LightningLoadingPattern';
import SuccessAnimation from '../components/SuccessAnimation';
import Screen from '../components/Screen';
import CopyBox from '../components/CopyBox';
import PaidIndicator from '../components/PaidIndicator';
import Button from '../components/Button';
import { Row } from '../components/layout/Row';

import Storage from '../storage';

import { localeString } from '../utils/LocaleUtils';
import {
    SUCCESS_HERO_PADDING_TOP,
    SUCCESS_LABEL_PADDING_TOP,
    getSuccessWordmarkHeight,
    getSuccessWordmarkTopSpacing
} from '../utils/PaymentSuccessLayoutUtils';
import { themeColor } from '../utils/ThemeUtils';

import Wordmark from '../assets/images/SVG/wordmark-black.svg';
import ErrorIcon from '../assets/images/SVG/ErrorIcon.svg';

import InvoicesStore from '../stores/InvoicesStore';
import NotesStore from '../stores/NotesStore';

import WithdrawalRequest from '../models/WithdrawalRequest';

interface RedeemWithdrawalRequestProps {
    route: {
        params: {
            invreq: string;
            label: string;
        };
    };
    navigation: NativeStackNavigationProp<any, any>;
    InvoicesStore: InvoicesStore;
    NotesStore: NotesStore;
    invreq: string;
    label: string;
}

interface RedeemWithdrawalRequestState {
    loading: boolean;
    error: string | null;
    redemptionResult: WithdrawalRequest | null;
    storedNotes: string;
}

@inject('InvoicesStore', 'NotesStore')
@observer
export default class RedeemWithdrawalRequest extends React.Component<
    RedeemWithdrawalRequestProps,
    RedeemWithdrawalRequestState
> {
    private backPressSubscription: NativeEventSubscription;

    constructor(props: RedeemWithdrawalRequestProps) {
        super(props);
        this.state = {
            loading: true,
            error: null,
            redemptionResult: null,
            storedNotes: ''
        };
    }

    componentDidMount() {
        const { invreq, label } = this.props.route.params;
        const { navigation } = this.props;

        this.handleRedemption({ invreq, label });

        navigation.addListener('focus', () => {
            const noteKey = this.state.redemptionResult?.getNoteKey;
            if (!noteKey) return;
            Storage.getItem(noteKey)
                .then((storedNotes) => {
                    if (storedNotes) {
                        this.setState({ storedNotes });
                    }
                })
                .catch((error) => {
                    console.error('Error retrieving notes:', error);
                });
        });

        this.backPressSubscription = BackHandler.addEventListener(
            'hardwareBackPress',
            this.handleBackPress.bind(this)
        );
    }

    componentWillUnmount(): void {
        this.backPressSubscription?.remove();
    }

    private handleBackPress(): boolean {
        const { navigation } = this.props;
        const { error } = this.state;

        if (!error) {
            navigation.navigate('Wallet');
            return true;
        }

        return false;
    }

    private async handleRedemption({
        invreq,
        label
    }: {
        invreq: string;
        label: string;
    }) {
        try {
            const result =
                await this.props.InvoicesStore.redeemWithdrawalRequest({
                    invreq,
                    label
                });

            this.setState({
                loading: false,
                redemptionResult: result
            });
        } catch (error: any) {
            this.setState({
                loading: false,
                error:
                    error.message ||
                    localeString(
                        'stores.InvoicesStore.errorRedeemingWithdrawalRequest'
                    )
            });
        }
    }

    render() {
        const { error, loading, redemptionResult, storedNotes } = this.state;
        const windowSize = Dimensions.get('window');
        const { navigation } = this.props;
        const noteKey = redemptionResult?.getNoteKey;

        return (
            <Screen>
                {loading && (
                    <View
                        style={{
                            alignItems: 'center',
                            justifyContent: 'center',
                            height: '100%',
                            marginTop: 25
                        }}
                    >
                        <LightningLoadingPattern />
                        <Text
                            style={{
                                color: themeColor('text'),
                                fontFamily: 'Roboto-Regular',
                                paddingBottom: windowSize.height / 10,
                                fontSize:
                                    windowSize.width * windowSize.scale * 0.014
                            }}
                        >
                            {localeString(
                                'views.WithdrawalRedemption.redeeming'
                            )}
                        </Text>
                    </View>
                )}

                {!loading && (
                    <SafeAreaView edges={['top']} style={styles.content}>
                        {!!redemptionResult && !error && (
                            <>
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
                                <View
                                    style={{
                                        flex: 1,
                                        width: '100%',
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        paddingTop: SUCCESS_HERO_PADDING_TOP
                                    }}
                                >
                                    <View
                                        style={{
                                            width: '100%',
                                            alignItems: 'center',
                                            justifyContent: 'center',
                                            overflow: 'visible'
                                        }}
                                    >
                                        <SuccessAnimation />
                                        <PaidIndicator />
                                    </View>
                                    <Text
                                        style={{
                                            color: themeColor('text'),
                                            paddingTop:
                                                SUCCESS_LABEL_PADDING_TOP,
                                            fontFamily: 'Roboto-Regular',
                                            fontSize:
                                                windowSize.width *
                                                windowSize.scale *
                                                0.017
                                        }}
                                    >
                                        {localeString(
                                            'views.WithdrawalRedemption.success'
                                        )}
                                    </Text>
                                </View>
                                <View
                                    style={{ width: '90%', marginBottom: 16 }}
                                >
                                    <CopyBox
                                        heading={localeString(
                                            'views.Payment.paymentHash'
                                        )}
                                        headingCopied={localeString(
                                            'components.CopyButton.itemCopied',
                                            {
                                                item: localeString(
                                                    'views.Payment.paymentHash'
                                                )
                                            }
                                        )}
                                        theme="dark"
                                        URL={redemptionResult.payment_hash}
                                    />
                                </View>
                            </>
                        )}
                        {error && (
                            <View
                                style={{
                                    flex: 1,
                                    alignItems: 'center',
                                    justifyContent: 'center'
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
                                        marginTop: windowSize.height * 0.07
                                    }}
                                >
                                    {localeString('general.error')}
                                </Text>
                                <Text
                                    style={{
                                        color: themeColor('text'),
                                        fontFamily: 'Roboto-Regular',
                                        fontSize:
                                            windowSize.width *
                                            windowSize.scale *
                                            0.014,
                                        textAlign: 'center',
                                        marginTop: windowSize.height * 0.025,
                                        padding: 5
                                    }}
                                >
                                    {error}
                                </Text>
                            </View>
                        )}
                    </SafeAreaView>
                )}
                {!loading && (error || redemptionResult) && (
                    <>
                        <Row
                            align="flex-end"
                            style={{
                                marginBottom: 5,
                                bottom: 25,
                                alignSelf: 'center'
                            }}
                        >
                            {noteKey && !error && (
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

                        <View
                            style={[
                                styles.buttons,
                                !noteKey && { marginTop: 14 }
                            ]}
                        >
                            {!!error && (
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
                                        margin: 10
                                    }}
                                />
                            )}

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
                                    icon={{
                                        name: 'list',
                                        size: 25,
                                        color: themeColor('background')
                                    }}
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
                                        maxWidth: '100%'
                                    }}
                                />
                            </Row>
                        </View>
                    </>
                )}
            </Screen>
        );
    }
}

const styles = StyleSheet.create({
    content: {
        flex: 1,
        width: '100%',
        alignItems: 'center'
    },
    buttons: {
        width: '100%',
        justifyContent: 'space-between',
        gap: 15,
        bottom: 15
    }
});
