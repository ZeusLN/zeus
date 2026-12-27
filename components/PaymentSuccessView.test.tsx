jest.mock('./PaidIndicator', () => 'PaidIndicator');
jest.mock('./SuccessAnimation', () => 'SuccessAnimation');
jest.mock('./Amount', () => 'Amount');
jest.mock('./layout/Row', () => ({
    Row: ({ children, style }: any) => {
        const { View } = require('react-native');
        return <View style={style}>{children}</View>;
    }
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#FFFFFF'
}));

import * as React from 'react';
import { render, screen } from '@testing-library/react-native';
import PaymentSuccessView from './PaymentSuccessView';

describe('PaymentSuccessView', () => {
    it('co-locates PaidIndicator inside the centered SuccessAnimation wrapper', async () => {
        await render(
            <PaymentSuccessView
                paymentAmount={1000}
                feeAmount={2}
                paymentDuration={0.42}
            />
        );

        const successNodes = screen.container.queryAll(
            (node) => node.type === 'SuccessAnimation'
        );
        const paidNodes = screen.container.queryAll(
            (node) => node.type === 'PaidIndicator'
        );

        expect(successNodes).toHaveLength(1);
        expect(paidNodes).toHaveLength(1);
        expect(paidNodes[0].parent).toBe(successNodes[0].parent);

        const stageStyle = successNodes[0].parent?.props.style;
        expect(stageStyle).toMatchObject({
            width: '100%',
            alignItems: 'center',
            justifyContent: 'center',
            overflow: 'visible'
        });

        expect(screen.getByText('views.SendingLightning.success')).toBeTruthy();
        expect(
            screen.getByText('views.SendingLightning.paymentSettled')
        ).toBeTruthy();
    });
});
