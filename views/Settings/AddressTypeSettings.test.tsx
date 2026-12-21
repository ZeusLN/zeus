import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react-native';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));

jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsNestedSegWit: jest.fn(() => false),
        supportsTaproot: jest.fn(() => false),
        supportsP2mr: jest.fn(() => true)
    }
}));

import AddressTypeSettings from './AddressTypeSettings';
import BackendUtils from '../../utils/BackendUtils';

jest.mock('../../components/Header', () => {
    const React = require('react');
    const { Text } = require('react-native');
    return (props: any) =>
        React.createElement(Text, null, props.centerComponent?.text || '');
});

jest.mock('../../components/Screen', () => {
    const React = require('react');
    const { View } = require('react-native');
    return ({ children }: any) => React.createElement(View, null, children);
});

jest.mock('../../components/Text', () => {
    const React = require('react');
    const { Text } = require('react-native');
    return (props: any) => React.createElement(Text, props, props.children);
});

jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#ffffff'
}));

jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => {
        const map: Record<string, string> = {
            'views.Send.p2mrSpendLeaf.defaultBadge': 'Default',
            'views.Channels.protection.recommended': 'Recommended',
            'views.Receive.addressType': 'Choose address type',
            'views.Receive.p2wkhKey': 'SegWit (P2WKH)',
            'views.Receive.p2wkhDescription':
                'A more modern address type that saves on fees.',
            'views.Receive.p2mrKey': 'Double protection (P2MR)',
            'views.Receive.p2mrDescription':
                '(secp256k1 + P-521) OR SHRINCS (BIP 360 P2MR).',
            'views.Receive.p2mrLowestFeeKey': 'Lowest fee (P2MR)',
            'views.Receive.p2mrLowestFeeDescription':
                'secp256k1 OR SHRINCS (BIP 360 P2MR).',
            'views.Receive.p2mrTripleKey': 'Always SHRINCS (P2MR)',
            'views.Receive.p2mrTripleDescription':
                'secp256k1 + P-521 + SHRINCS (BIP 360 P2MR).'
        };
        return map[key] || key;
    }
}));

describe('AddressTypeSettings', () => {
    beforeEach(() => {
        (BackendUtils.supportsNestedSegWit as jest.Mock).mockReturnValue(false);
        (BackendUtils.supportsTaproot as jest.Mock).mockReturnValue(false);
        (BackendUtils.supportsP2mr as jest.Mock).mockReturnValue(true);
    });

    afterEach(() => {
        jest.clearAllMocks();
    });

    it('renders all 4 SHRINCSnet address options with SegWit selected by default', async () => {
        const navigation: any = { goBack: jest.fn(), navigate: jest.fn() };
        const settingsStore: any = {
            settings: { invoices: { addressType: '0' } },
            updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
        };

        const { getByTestId, getByText } = await render(
            <AddressTypeSettings
                navigation={navigation}
                SettingsStore={settingsStore}
            />
        );

        expect(getByText('Choose address type')).toBeTruthy();
        expect(getByTestId('address-type-option-0')).toBeTruthy();
        expect(getByTestId('address-type-option-5')).toBeTruthy();
        expect(getByTestId('address-type-option-7')).toBeTruthy();
        expect(getByTestId('address-type-option-6')).toBeTruthy();
        expect(
            getByTestId('address-type-option-0').props.accessibilityState
        ).toEqual({ checked: true });
    });

    it('persists default address type when opened from InvoicesSettings', async () => {
        const navigation: any = { goBack: jest.fn(), navigate: jest.fn() };
        const settingsStore: any = {
            settings: { invoices: { addressType: '0' } },
            updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
        };

        const { getByTestId } = await render(
            <AddressTypeSettings
                navigation={navigation}
                route={{
                    key: 'AddressTypeSettings',
                    name: 'AddressTypeSettings',
                    params: {
                        selectedAddressType: '0',
                        persistToSettings: true
                    }
                }}
                SettingsStore={settingsStore}
            />
        );

        fireEvent.press(getByTestId('address-type-option-5'));

        await waitFor(() => {
            expect(settingsStore.updateSettingsGroup).toHaveBeenCalledWith(
                'invoices',
                { addressType: '5' }
            );
            expect(navigation.goBack).toHaveBeenCalledTimes(1);
        });
    });

    it('returns selected address type to Receive without overwriting global settings', async () => {
        const navigation: any = { goBack: jest.fn(), navigate: jest.fn() };
        const settingsStore: any = {
            settings: { invoices: { addressType: '0' } },
            updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
        };

        const { getByTestId } = await render(
            <AddressTypeSettings
                navigation={navigation}
                route={{
                    key: 'AddressTypeSettings',
                    name: 'AddressTypeSettings',
                    params: {
                        selectedAddressType: '0',
                        persistToSettings: false,
                        returnTo: 'Receive'
                    }
                }}
                SettingsStore={settingsStore}
            />
        );

        fireEvent.press(getByTestId('address-type-option-7'));

        await waitFor(() => {
            expect(settingsStore.updateSettingsGroup).not.toHaveBeenCalled();
            expect(navigation.goBack).toHaveBeenCalledTimes(1);
            expect(navigation.navigate).toHaveBeenCalledWith({
                name: 'Receive',
                params: { selectedAddressType: '7' },
                merge: true
            });
        });
    });
});
