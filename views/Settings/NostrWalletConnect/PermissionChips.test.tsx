import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import PermissionChips from './PermissionChips';

jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));
jest.mock('../../../utils/LocaleUtils', () => ({
    localeString: (key: string, values?: Record<string, unknown>) =>
        values ? `${key}:${values.count}/${values.total}` : key
}));
jest.mock('@rneui/themed', () => {
    const { Text } = require('react-native');
    return { Icon: ({ name }: any) => <Text>{`icon:${name}`}</Text> };
});
jest.mock('../../../utils/NostrConnectUtils', () => ({
    __esModule: true,
    default: {
        getAvailablePermissions: () =>
            ['get_info', 'get_balance', 'pay_invoice', 'sign_message'].map(
                (key) => ({ key, title: `title:${key}`, description: key })
            )
    }
}));

describe('PermissionChips', () => {
    it('counts the allowed permissions', async () => {
        await render(
            <PermissionChips permissions={['get_info', 'pay_invoice']} />
        );
        expect(
            screen.getByText(
                'views.Settings.NostrWalletConnect.permissionsCount:2/4'
            )
        ).toBeTruthy();
    });

    it('shows the allowed permissions first, each marked', async () => {
        await render(
            <PermissionChips permissions={['get_balance', 'sign_message']} />
        );
        const chips = screen.getAllByLabelText(/^title:/);
        expect(chips.map((chip) => chip.props.accessibilityLabel)).toEqual([
            'title:get_balance',
            'title:sign_message',
            'title:get_info',
            'title:pay_invoice'
        ]);
        expect(
            chips.map((chip) => chip.props.accessibilityState.checked)
        ).toEqual([true, true, false, false]);
    });

    it('marks allowed chips with a check and the others with a cross', async () => {
        await render(<PermissionChips permissions={['get_info']} />);
        expect(screen.getAllByText('icon:check')).toHaveLength(1);
        expect(screen.getAllByText('icon:close')).toHaveLength(3);
    });

    it('passes the tapped permission on, to explain it', async () => {
        const onPressPermission = jest.fn();
        await render(
            <PermissionChips
                permissions={['get_info']}
                onPressPermission={onPressPermission}
            />
        );
        await fireEvent.press(screen.getByLabelText('title:pay_invoice'));
        expect(onPressPermission).toHaveBeenCalledWith(
            expect.objectContaining({
                key: 'pay_invoice',
                description: 'pay_invoice'
            })
        );
    });
});
