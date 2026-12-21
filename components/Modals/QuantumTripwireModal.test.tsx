jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => {
        const map: Record<string, string> = {
            'views.Settings.PostQuantum.tripwire.switchNowCta':
                'Switch to SHRINCS settings',
            'views.Settings.PostQuantum.tripwire.confirmGoBack': 'Go back'
        };
        return map[key] || key;
    }
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../utils/TorUtils', () => ({
    doTorRequest: jest.fn(),
    RequestMethod: { GET: 'get' }
}));
jest.mock('../Button', () => {
    const ReactLib = require('react');
    const { TouchableOpacity, Text } = require('react-native');
    return (props: any) =>
        ReactLib.createElement(
            TouchableOpacity,
            { onPress: props.onPress, disabled: props.disabled },
            ReactLib.createElement(Text, null, props.title)
        );
});
jest.mock('../Text', () => {
    const ReactLib = require('react');
    const { Text } = require('react-native');
    return (props: any) => ReactLib.createElement(Text, props, props.children);
});

import React from 'react';
import { fireEvent, render } from '@testing-library/react-native';

import QuantumTripwireModal from './QuantumTripwireModal';
import { getTripwireSettingsDiff } from '../../utils/QuantumTripwireUtils';

jest.mock('../ModalBox', () => {
    const ReactLib = require('react');
    const { View } = require('react-native');
    return function MockModalBox({ isOpen, children }: any) {
        return isOpen ? ReactLib.createElement(View, null, children) : null;
    };
});

describe('QuantumTripwireModal', () => {
    const diff = getTripwireSettingsDiff({
        addressType: '0',
        p2mrSpendMode: 'ecc',
        pqChannelPolicy: 'hashstone_preferred'
    });

    it('shows Current vs Advised rows and invokes one-tap SHRINCS switch', async () => {
        const onApplyRecommended = jest.fn();
        const onConfirmKeepCurrent = jest.fn();

        const { getByTestId, getByText } = await render(
            <QuantumTripwireModal
                isOpen={true}
                reason="ECC weakened; switch to SHRINCS."
                rows={diff.rows}
                onApplyRecommended={onApplyRecommended}
                onConfirmKeepCurrent={onConfirmKeepCurrent}
            />
        );

        expect(getByTestId('tripwire-diff-addressType')).toBeTruthy();
        expect(getByTestId('tripwire-diff-p2mrSpendMode')).toBeTruthy();
        expect(getByTestId('tripwire-diff-pqChannelPolicy')).toBeTruthy();

        await fireEvent.press(getByText('Switch to SHRINCS settings'));
        expect(onApplyRecommended).toHaveBeenCalledTimes(1);
        expect(onConfirmKeepCurrent).not.toHaveBeenCalled();
    });

    it('requires Are you sure confirmation before keeping weakened settings', async () => {
        const onApplyRecommended = jest.fn();
        const onConfirmKeepCurrent = jest.fn();

        const { getByTestId, getByText, queryByTestId } = await render(
            <QuantumTripwireModal
                isOpen={true}
                reason="ECC weakened; switch to SHRINCS."
                rows={diff.rows}
                onApplyRecommended={onApplyRecommended}
                onConfirmKeepCurrent={onConfirmKeepCurrent}
            />
        );

        await fireEvent.press(
            getByText('views.Settings.PostQuantum.tripwire.keepCurrentCta')
        );
        expect(onConfirmKeepCurrent).not.toHaveBeenCalled();
        expect(getByTestId('tripwire-keep-confirm-modal')).toBeTruthy();

        // Cancel returns to the main prompt without dismissing
        await fireEvent.press(getByText('Go back'));
        expect(queryByTestId('tripwire-keep-confirm-modal')).toBeNull();
        expect(onConfirmKeepCurrent).not.toHaveBeenCalled();

        // Confirming proceeds
        await fireEvent.press(
            getByText('views.Settings.PostQuantum.tripwire.keepCurrentCta')
        );
        await fireEvent.press(
            getByText(
                'views.Settings.PostQuantum.tripwire.keepCurrentConfirmAction'
            )
        );
        expect(onConfirmKeepCurrent).toHaveBeenCalledTimes(1);
    });
});
