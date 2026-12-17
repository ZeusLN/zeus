jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../stores/CashuStore', () => ({}));
jest.mock('../../stores/ContactStore', () => ({}));
jest.mock('../../models/CashuToken', () => ({}));
jest.mock('../../cashu-cdk', () => ({ __esModule: true, default: {} }));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../components/AmountInput', () => {
    const React = require('react');
    // reports a valid amount as soon as it mounts
    const AmountInput = ({ onAmountChange }: any) => {
        React.useEffect(() => onAmountChange('100', '100'), []);
        return null;
    };
    return { __esModule: true, default: AmountInput, getSatAmount: jest.fn() };
});
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" disabled={disabled} onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/EcashMintPicker', () => 'EcashMintPicker');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage',
    WarningMessage: 'WarningMessage'
}));
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});
jest.mock('../../components/TextInput', () => 'TextInput');

import * as React from 'react';
import { Alert } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import SendEcash from './SendEcash';

const PUBKEY =
    '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

// Opens the screen, comes back from Lock Settings with `lockParams`, and
// presses Send
const sendWith = async (lockParams: any) => {
    let focus: () => void = () => {};
    const mintToken = jest.fn(() => new Promise(() => {}));
    await render(
        <SendEcash
            {...({
                exitSetup: jest.fn(),
                navigation: {
                    addListener: (_event: string, handler: any) => {
                        focus = handler;
                        return jest.fn();
                    },
                    setParams: jest.fn(),
                    navigate: jest.fn()
                },
                route: {
                    params: { fromLockSettings: true, ...lockParams }
                },
                CashuStore: {
                    mintToken,
                    clearToken: jest.fn(),
                    error_msg: ''
                },
                ContactStore: {}
            } as any)}
        />
    );
    await act(async () => {
        focus();
    });
    await fireEvent.press(screen.getByText('cashu.sendEcash'));
    return mintToken;
};

describe('SendEcash lock', () => {
    beforeEach(() => jest.restoreAllMocks());

    it('expires the lock after the seconds it was sent with', async () => {
        const before = Math.floor(Date.now() / 1000);
        const mintToken = await sendWith({
            pubkey: PUBKEY,
            duration: '3 Stunden',
            locktime: 10800
        });

        const { lockTime } = (mintToken.mock.calls[0] as any[])[0];
        expect(lockTime).toBeGreaterThanOrEqual(before + 10800);
        expect(lockTime).toBeLessThanOrEqual(before + 10800 + 5);
    });

    it('sets no expiry for forever, which is sent as 0', async () => {
        const mintToken = await sendWith({
            pubkey: PUBKEY,
            duration: 'Unbegrenzt',
            locktime: 0
        });

        const params = (mintToken.mock.calls[0] as any[])[0];
        expect(params.pubkey).toBe(PUBKEY);
        expect(params.lockTime).toBeUndefined();
    });

    // a route with a pubkey and a duration but no seconds must not become a
    // lock that never expires
    it('does not mint a lock that has no seconds', async () => {
        const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => {});

        const mintToken = await sendWith({
            pubkey: PUBKEY,
            duration: '1 Day'
        });

        expect(mintToken).not.toHaveBeenCalled();
        expect(alert).toHaveBeenCalledWith(
            'general.error',
            'cashu.durationRequired'
        );
    });
});
