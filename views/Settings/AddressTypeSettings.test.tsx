jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('../../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: { GET: 'get' }
}));
jest.mock('../../components/ModalBox', () => {
    const ReactLib = require('react');
    const { View } = require('react-native');
    return function MockModalBox({ isOpen, children }: any) {
        return isOpen ? ReactLib.createElement(View, null, children) : null;
    };
});
jest.mock('../../components/Button', () => {
    const ReactLib = require('react');
    const { TouchableOpacity, Text } = require('react-native');
    return (props: any) =>
        ReactLib.createElement(
            TouchableOpacity,
            { onPress: props.onPress },
            ReactLib.createElement(Text, null, props.title)
        );
});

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

import AddressTypeSettings, {
    getAddressTypeOptions
} from './AddressTypeSettings';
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
            'views.Settings.PostQuantum.discouragedBadge': 'Discouraged',
            'views.Channels.protection.recommended': 'Recommended',
            'views.Receive.addressType': 'Choose address type',
            'views.Receive.p2wkhKey': 'SegWit (P2WKH)',
            'views.Receive.p2wkhDescription':
                'A more modern address type that saves on fees.',
            'views.Receive.p2wkhTestPeriodNote':
                'Available during the test period only. This option will be disabled upon release.',
            'views.Receive.p2mrKey': 'Double protection (P2MR)',
            'views.Receive.p2mrDescription':
                "Everyday spends use Bitcoin's current signature plus a much stronger one (secp256k1 + P-521). Adds SHRINCS as a fallback when needed.",
            'views.Receive.p2mrLowestFeeKey': 'Single protection (P2MR)',
            'views.Receive.p2mrLowestFeeDescription':
                "Everyday spends use Bitcoin's current signature only (secp256k1). Adds P-521, then SHRINCS, as fallbacks when needed. About 25% lower fee.",
            'views.Receive.p2mrTripleKey': 'Triple protection (P2MR)',
            'views.Receive.p2mrTripleDescription':
                'Every spend uses all three (secp256k1 + P-521 + SHRINCS), from day one.'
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

    it('renders all 4 SHRINCSnet address options with Double protection selected by default and SegWit marked Discouraged', async () => {
        const navigation: any = { goBack: jest.fn(), navigate: jest.fn() };
        const settingsStore: any = {
            settings: { invoices: { addressType: '0' }, postQuantum: {} },
            updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
        };

        const { getByTestId, getByText } = await render(
            <AddressTypeSettings
                navigation={navigation}
                SettingsStore={settingsStore}
            />
        );

        expect(getByText('Choose address type')).toBeTruthy();
        expect(getAddressTypeOptions(false).map((o) => o.value)).toEqual([
            '5',
            '6',
            '7',
            '0'
        ]);
        expect(getByTestId('address-type-option-5')).toBeTruthy();
        expect(getByTestId('address-type-option-6')).toBeTruthy();
        expect(getByTestId('address-type-option-7')).toBeTruthy();
        expect(getByTestId('address-type-option-0')).toBeTruthy();
        expect(getByText('Recommended')).toBeTruthy();
        expect(getByText('Discouraged')).toBeTruthy();
        expect(
            getByText(
                'Available during the test period only. This option will be disabled upon release.'
            )
        ).toBeTruthy();
        expect(
            getByTestId('address-type-option-5').props.accessibilityState
        ).toEqual({ checked: true });
    });

    it('persists SHRINCSnet address type to postQuantum settings when opened from InvoicesSettings', async () => {
        const navigation: any = { goBack: jest.fn(), navigate: jest.fn() };
        const settingsStore: any = {
            settings: {
                invoices: { addressType: '0' },
                postQuantum: { addressType: '5' }
            },
            updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
        };

        const { getByTestId } = await render(
            <AddressTypeSettings
                navigation={navigation}
                route={{
                    key: 'AddressTypeSettings',
                    name: 'AddressTypeSettings',
                    params: {
                        selectedAddressType: '5',
                        persistToSettings: true
                    }
                }}
                SettingsStore={settingsStore}
            />
        );

        fireEvent.press(getByTestId('address-type-option-6'));

        await waitFor(() => {
            expect(settingsStore.updateSettingsGroup).toHaveBeenCalledWith(
                'postQuantum',
                { addressType: '6' }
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

    it('shifts Recommended to Triple protection and prompts Are you sure for weakened address types when tripwire is active', async () => {
        const navigation: any = { goBack: jest.fn(), navigate: jest.fn() };
        const settingsStore: any = {
            settings: {
                invoices: { addressType: '0' },
                postQuantum: {
                    addressType: '6',
                    tripwireEnabled: true,
                    tripwireSimulatedActive: true
                }
            },
            updateSettingsGroup: jest.fn().mockResolvedValue(undefined)
        };

        const { getByTestId, getByText, queryByTestId } = await render(
            <AddressTypeSettings
                navigation={navigation}
                route={{
                    key: 'AddressTypeSettings',
                    name: 'AddressTypeSettings',
                    params: {}
                }}
                SettingsStore={settingsStore}
            />
        );

        expect(getByTestId('address-security-cue-6')).toBeTruthy();

        await fireEvent.press(getByTestId('address-type-option-0'));
        expect(settingsStore.updateSettingsGroup).not.toHaveBeenCalled();
        expect(getByTestId('address-weakened-confirm-modal')).toBeTruthy();

        await fireEvent.press(
            getByText(
                'views.Settings.PostQuantum.tripwire.confirmProceedAnyway'
            )
        );
        await waitFor(() => {
            expect(settingsStore.updateSettingsGroup).toHaveBeenCalledWith(
                'postQuantum',
                { addressType: '0' }
            );
            expect(queryByTestId('address-weakened-confirm-modal')).toBeNull();
        });
    });
});
