import * as React from 'react';
import { Dimensions, Text, View } from 'react-native';

import PaidIndicator from './PaidIndicator';
import SuccessAnimation from './SuccessAnimation';
import Amount from './Amount';
import { Row } from './layout/Row';

import { localeString } from '../utils/LocaleUtils';
import {
    SUCCESS_HERO_PADDING_TOP,
    SUCCESS_LABEL_PADDING_TOP
} from '../utils/PaymentSuccessLayoutUtils';
import { themeColor } from '../utils/ThemeUtils';

interface PaymentSuccessViewProps {
    paymentAmount?: string | number | null;
    feeAmount?: string | number | null;
    paymentDuration?: number | null;
}

export default function PaymentSuccessView({
    paymentAmount,
    feeAmount,
    paymentDuration
}: PaymentSuccessViewProps) {
    const windowSize = Dimensions.get('window');
    const amountFontSize = windowSize.width * windowSize.scale * 0.013;

    return (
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
                    paddingTop: SUCCESS_LABEL_PADDING_TOP,
                    fontFamily: 'Roboto-Regular',
                    fontSize: windowSize.width * windowSize.scale * 0.017
                }}
            >
                {localeString('views.SendingLightning.success')}
            </Text>
            {paymentAmount != null && (
                <Row
                    style={{
                        marginTop: 10,
                        alignItems: 'baseline'
                    }}
                >
                    <Amount
                        sats={paymentAmount}
                        sensitive
                        toggleable
                        fontSize={amountFontSize}
                    />
                    {feeAmount != null && (
                        <Row
                            style={{
                                alignItems: 'baseline'
                            }}
                        >
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontFamily: 'Roboto-Regular',
                                    fontSize: amountFontSize
                                }}
                            >
                                {' (+'}
                            </Text>
                            <Amount
                                sats={feeAmount}
                                sensitive
                                toggleable
                                fontSize={amountFontSize}
                            />
                            <Text
                                style={{
                                    color: themeColor('secondaryText'),
                                    fontFamily: 'Roboto-Regular',
                                    fontSize: amountFontSize
                                }}
                            >
                                {` ${localeString(
                                    'views.Payment.fee'
                                ).toLowerCase()})`}
                            </Text>
                        </Row>
                    )}
                </Row>
            )}
            {paymentDuration != null && (
                <Text
                    style={{
                        color: themeColor('secondaryText'),
                        marginTop: 10,
                        fontFamily: 'Roboto-Regular'
                    }}
                >
                    {localeString('views.SendingLightning.paymentSettled', {
                        seconds: paymentDuration.toFixed(2)
                    })}
                </Text>
            )}
        </View>
    );
}
