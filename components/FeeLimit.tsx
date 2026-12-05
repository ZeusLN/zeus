import * as React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { inject, observer } from 'mobx-react';

import Amount from './Amount';
import TextInput from './TextInput';

import { Row } from './layout/Row';

import SettingsStore from '../stores/SettingsStore';

import BackendUtils from '../utils/BackendUtils';
import FeeUtils from '../utils/FeeUtils';
import { getFeeLimitSatsFromPercent } from '../utils/AmountUtils';
import { localeString } from '../utils/LocaleUtils';
import { themeColor } from '../utils/ThemeUtils';

interface FeeLimitProps {
    onFeeLimitSatChange: (satAmount: string) => void;
    onMaxFeePercentChange?: (maxFeePercent: string) => void;
    onFeeOptionChange?: (feeOption: string) => void;
    satAmount?: string | number;
    SettingsStore: SettingsStore;
    feeOption?: string;
    // the route fee estimate of the payment the limit is for, if any
    feeEstimate?: number | null;
    displayFeeRecommendation?: boolean;
    // render but do not display so our calculations
    // are always done on PaymentRequest view
    hide?: boolean;
}

interface FeeLimitState {
    feeLimitSat: string;
    maxFeePercent: string;
    feeOption: string;
    percentAmount: string;
    satAmount: string;
}

// The fee limit that is reported: the percent amount in percent mode on a
// backend with a custom fee limit, otherwise the fixed limit. Both the
// reported limit and the fee estimate warning use it, so they stay the same.
// An empty limit is reported as is; PaymentRequest.sendPayment then sends the
// default routing fee, which feeRecommendation compares with instead.
const activeFeeLimit = (
    feeOption: string,
    percentAmount: string,
    feeLimitSat: string
) =>
    BackendUtils.supportsCustomFeeLimit() && feeOption === 'percent'
        ? percentAmount
        : feeLimitSat;

@inject('SettingsStore')
@observer
export default class FeeLimit extends React.Component<
    FeeLimitProps,
    FeeLimitState
> {
    constructor(props: any) {
        super(props);

        this.state = {
            feeOption: 'fixed',
            feeLimitSat: '100',
            maxFeePercent: '5.0',
            percentAmount: '0',
            satAmount: '0'
        };
    }

    async componentDidMount(): Promise<void> {
        const { SettingsStore } = this.props;
        const { getSettings } = SettingsStore;
        const settings = await getSettings();
        const { satAmount, onFeeLimitSatChange } = this.props;

        const feeLimitSat = settings?.payments?.defaultFeeFixed || '100';

        this.setState(
            {
                satAmount: satAmount !== '' ? JSON.stringify(satAmount) : '0',
                feeLimitSat,
                maxFeePercent: settings?.payments?.defaultFeePercentage || '5.0'
            },
            () => {
                const percentAmount = this.calculatePercentAmount(satAmount);

                this.setState({
                    percentAmount
                });

                const feeOption = this.props.feeOption;
                if (feeOption) {
                    this.setState(
                        {
                            feeOption
                        },
                        () => {
                            onFeeLimitSatChange(
                                activeFeeLimit(
                                    this.state.feeOption,
                                    percentAmount,
                                    feeLimitSat
                                )
                            );
                        }
                    );
                } else {
                    onFeeLimitSatChange(
                        activeFeeLimit(
                            this.state.feeOption,
                            percentAmount,
                            feeLimitSat
                        )
                    );
                }
            }
        );
    }

    componentDidUpdate(prevProps: any): void {
        const { satAmount, onFeeLimitSatChange } = this.props;
        const { feeLimitSat, feeOption } = this.state;

        const feeOptionChanged =
            this.props.feeOption !== prevProps.feeOption &&
            !!this.props.feeOption;
        if (feeOptionChanged) {
            const nextFeeOption = this.props.feeOption!;
            const percentAmount = this.calculatePercentAmount(satAmount);
            this.setState({ feeOption: nextFeeOption, percentAmount }, () => {
                onFeeLimitSatChange(
                    BackendUtils.supportsCustomFeeLimit() &&
                        nextFeeOption === 'percent'
                        ? percentAmount
                        : this.state.feeLimitSat
                );
            });
        } else if (satAmount !== prevProps.satAmount) {
            const percentAmount = this.calculatePercentAmount(satAmount);
            const percentUpdated = percentAmount !== this.state.percentAmount;

            const satAmountUpdated = satAmount !== this.state.satAmount;

            if (percentUpdated) {
                this.setState({
                    percentAmount
                });
            }

            if (satAmountUpdated) {
                this.setState({
                    satAmount:
                        satAmount !== '' ? JSON.stringify(satAmount) : '0'
                });
            }

            if (percentUpdated || satAmountUpdated) {
                onFeeLimitSatChange(
                    activeFeeLimit(feeOption, percentAmount, feeLimitSat)
                );
            }
        }
    }

    calculatePercentAmount = (satAmount?: string | number) => {
        const percentAmount = getFeeLimitSatsFromPercent(
            this.state.maxFeePercent,
            satAmount
        );
        // An empty or unusable percent falls back to the default fee limit,
        // so the amount shown is the cap that is sent on every payment path
        if (percentAmount || !(Number(satAmount) > 0)) return percentAmount;
        return FeeUtils.calculateDefaultRoutingFee(Number(satAmount));
    };

    feeRecommendation = () => {
        const { feeLimitSat, feeOption, percentAmount } = this.state;
        const { feeEstimate, satAmount } = this.props;
        // PaymentRequest.sendPayment sends the default routing fee when the
        // limit is empty, so compare with that
        const limit =
            activeFeeLimit(feeOption, percentAmount, feeLimitSat) ||
            (Number(satAmount) > 0
                ? FeeUtils.calculateDefaultRoutingFee(Number(satAmount))
                : '');

        if (feeEstimate && limit && Number(feeEstimate) > Number(limit)) {
            return (
                <Text
                    style={{
                        color: themeColor('error')
                    }}
                >
                    {localeString(
                        'views.PaymentRequest.feeEstimateExceedsLimit'
                    )}
                </Text>
            );
        }
        return null;
    };

    render() {
        const {
            onFeeLimitSatChange,
            onMaxFeePercentChange,
            onFeeOptionChange,
            displayFeeRecommendation,
            satAmount,
            hide
        } = this.props;
        const { feeOption, feeLimitSat, maxFeePercent, percentAmount } =
            this.state;

        const supportsCustomFeeLimit: boolean =
            BackendUtils.supportsCustomFeeLimit();

        if (hide) return;

        return (
            <React.Fragment>
                {supportsCustomFeeLimit && (
                    <>
                        <Row justify="space-between">
                            <Text
                                style={{
                                    ...styles.label,
                                    color: themeColor('text')
                                }}
                            >
                                {localeString('views.PaymentRequest.feeLimit')}
                            </Text>
                            <Text
                                style={{
                                    ...styles.label,
                                    color: themeColor('text'),
                                    opacity: feeOption == 'percent' ? 1 : 0.25
                                }}
                            >
                                <Amount sats={percentAmount || '0'} />
                            </Text>
                        </Row>
                        {displayFeeRecommendation && this.feeRecommendation()}
                        <View
                            style={{
                                flexDirection: 'row',
                                gap: 8
                            }}
                        >
                            <TextInput
                                style={{
                                    flex: 1,
                                    opacity: feeOption == 'fixed' ? 1 : 0.25
                                }}
                                keyboardType="numeric"
                                value={feeLimitSat}
                                suffix={localeString('general.sats')}
                                onChangeText={(text: string) => {
                                    this.setState({
                                        feeLimitSat: text
                                    });
                                    onFeeLimitSatChange(text);
                                }}
                                onPressIn={() => {
                                    this.setState({
                                        feeOption: 'fixed'
                                    });
                                    onFeeLimitSatChange(feeLimitSat);
                                    if (onFeeOptionChange)
                                        onFeeOptionChange('fixed');
                                }}
                            />
                            <TextInput
                                style={{
                                    flex: 1,
                                    opacity: feeOption == 'percent' ? 1 : 0.25
                                }}
                                keyboardType="numeric"
                                value={maxFeePercent}
                                suffix="%"
                                onChangeText={(text: string) => {
                                    this.setState(
                                        {
                                            maxFeePercent: text
                                        },
                                        () => {
                                            const percentAmount =
                                                this.calculatePercentAmount(
                                                    satAmount
                                                );

                                            this.setState({
                                                percentAmount
                                            });
                                            onFeeLimitSatChange(percentAmount);

                                            if (onMaxFeePercentChange)
                                                onMaxFeePercentChange(text);
                                        }
                                    );
                                }}
                                onPressIn={() => {
                                    this.setState({
                                        feeOption: 'percent'
                                    });
                                    onFeeLimitSatChange(percentAmount);
                                    if (onFeeOptionChange)
                                        onFeeOptionChange('percent');
                                }}
                            />
                        </View>
                    </>
                )}
            </React.Fragment>
        );
    }
}

const styles = StyleSheet.create({
    text: {
        fontFamily: 'Roboto-Regular'
    },
    label: {
        fontFamily: 'Roboto-Regular',
        paddingTop: 5
    }
});

export { FeeLimit };
