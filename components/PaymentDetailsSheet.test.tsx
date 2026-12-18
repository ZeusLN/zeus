jest.mock('./Amount', () => 'Amount');
jest.mock('./KeyValue', () => 'KeyValue');
jest.mock('./Modal', () => {
    const { View } = require('react-native');
    return ({ visible, children }: any) =>
        visible ? <View>{children}</View> : null;
});
jest.mock('./layout/Row', () => ({ Row: 'Row' }));
jest.mock('./MintAvatar', () => 'MintAvatar');
jest.mock('../utils/AmountUtils', () => ({
    getFeePercentage: jest.fn(() => null)
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../utils/PhotoUtils', () => ({
    getPhoto: () => null
}));
jest.mock('../assets/images/SVG/Caret Right.svg', () => 'CaretRight');
jest.mock('../assets/images/SVG/Caret Up.svg', () => 'CaretUp');
jest.mock('../assets/images/SVG/Close.svg', () => 'CloseSvg');

import * as React from 'react';
import { render, screen } from '@testing-library/react-native';
import PaymentDetailsSheet from './PaymentDetailsSheet';

const keyValueRows = () =>
    screen.container.queryAll((n) => n.type === 'KeyValue').map((n) => n.props);

describe('PaymentDetailsSheet memo and note rows', () => {
    const baseProps = {
        isOpen: true,
        onOpen: jest.fn(),
        onClose: jest.fn(),
        navigation: { navigate: jest.fn() }
    };

    it('labels the invoice memo as Memo and the user note as Note', async () => {
        await render(
            <PaymentDetailsSheet
                {...baseProps}
                memo="coffee"
                note="paid back Alice"
            />
        );

        const rows = keyValueRows();
        expect(rows).toContainEqual(
            expect.objectContaining({
                keyValue: 'views.Invoice.memo',
                value: 'coffee'
            })
        );
        expect(rows).toContainEqual(
            expect.objectContaining({
                keyValue: 'general.note',
                value: 'paid back Alice',
                sensitive: true
            })
        );
    });

    it('renders only Note when there is a note and no invoice memo', async () => {
        await render(
            <PaymentDetailsSheet {...baseProps} note="private note" />
        );

        const rows = keyValueRows();
        expect(rows).toContainEqual(
            expect.objectContaining({
                keyValue: 'general.note',
                value: 'private note',
                sensitive: true
            })
        );
        expect(rows.some((r) => r.keyValue === 'views.Invoice.memo')).toBe(
            false
        );
    });

    it('omits the Note row when no note is provided', async () => {
        await render(<PaymentDetailsSheet {...baseProps} memo="coffee" />);

        const rows = keyValueRows();
        expect(rows.some((r) => r.keyValue === 'general.note')).toBe(false);
    });
});
