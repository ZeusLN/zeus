import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Header', () => ({ rightComponent }: any) => (
    <>{rightComponent}</>
));
jest.mock('../../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    // Like the real Button, press does not wait for the handler's promise
    return ({ title, onPress, disabled }: any) => (
        <Pressable
            role="button"
            onPress={() => {
                onPress?.();
            }}
            disabled={disabled}
        >
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});
jest.mock('../../../components/TextInput', () => {
    const { TextInput } = require('react-native');
    return ({ value, onChangeText, placeholder }: any) => (
        <TextInput
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
        />
    );
});
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => <Text>{`error: ${message}`}</Text>
    };
});
jest.mock('../../../assets/images/SVG/Scan.svg', () => 'Scan');
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/BackendUtils', () => ({
    addWatchtower: jest.fn()
}));

import BackendUtils from '../../../utils/BackendUtils';
import AddWatchtower from './AddWatchtower';

const addWatchtower = BackendUtils.addWatchtower as jest.Mock;

const PUBKEY =
    '03864ef025fde8fb587d989186ce6a4a186895ee44a926bfc370e2c366597a3f8f';
const OTHER_PUBKEY =
    '02aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

const pubkeyInput = () => screen.getByPlaceholderText('02abc...');
const hostInput = () =>
    screen.getByPlaceholderText('views.OpenChannel.hostPort');
const addButton = () =>
    screen.getByRole('button', { name: 'views.Tools.addWatchtower' });

const deferred = () => {
    let resolve: (value: any) => void = () => undefined;
    const promise = new Promise((res) => {
        resolve = res;
    });
    return { promise, resolve };
};

const renderAdd = async () => {
    const navigation = {
        navigate: jest.fn(),
        goBack: jest.fn(),
        isFocused: jest.fn(() => true)
    };
    const view = await render(
        <AddWatchtower navigation={navigation as any} route={{} as any} />
    );
    await act(async () => undefined);
    const returnScan = async (scannedUri: string) => {
        await view.rerender(
            <AddWatchtower
                navigation={navigation as any}
                route={{ params: { scannedUri } } as any}
            />
        );
        await act(async () => undefined);
    };
    return { navigation, returnScan, view };
};

describe('AddWatchtower', () => {
    beforeEach(() => {
        addWatchtower.mockReset();
    });

    it('splits a URI pasted into the pubkey field', async () => {
        await renderAdd();

        await fireEvent.changeText(
            pubkeyInput(),
            `${PUBKEY}@tower.example.com:9911`
        );

        expect(pubkeyInput().props.value).toBe(PUBKEY);
        expect(hostInput().props.value).toBe('tower.example.com:9911');
    });

    it('opens the watchtower scan mode instead of the generic scanner', async () => {
        const { navigation } = await renderAdd();

        await fireEvent.press(screen.getByLabelText('general.scan'));

        expect(navigation.navigate).toHaveBeenCalledWith('NodeQRCodeScanner', {
            mode: 'watchtower'
        });
    });

    it('fills the form from a scan and leaves submission to the user', async () => {
        const { returnScan } = await renderAdd();

        await returnScan(`${PUBKEY.toUpperCase()}@tower.example.com:9911`);

        expect(pubkeyInput().props.value).toBe(PUBKEY);
        expect(hostInput().props.value).toBe('tower.example.com:9911');
        expect(addWatchtower).not.toHaveBeenCalled();
    });

    it('keeps the entered values when a scan is invalid', async () => {
        const { returnScan } = await renderAdd();
        await fireEvent.changeText(pubkeyInput(), OTHER_PUBKEY);
        await fireEvent.changeText(hostInput(), 'mine.example.com:9911');

        await returnScan('lnbc1notatower');

        expect(pubkeyInput().props.value).toBe(OTHER_PUBKEY);
        expect(hostInput().props.value).toBe('mine.example.com:9911');
        expect(
            screen.getByText(
                'error: views.Tools.watchtowers.addWatchtower.invalidFormat'
            )
        ).toBeTruthy();
    });

    it('adds the tower and goes back once the RPC succeeds', async () => {
        addWatchtower.mockResolvedValueOnce({});
        const { navigation } = await renderAdd();
        await fireEvent.changeText(pubkeyInput(), PUBKEY);
        await fireEvent.changeText(hostInput(), ' tower.example.com:9911 ');

        await fireEvent.press(addButton());
        await act(async () => undefined);

        expect(addWatchtower).toHaveBeenCalledWith({
            pubkey: PUBKEY,
            address: 'tower.example.com:9911'
        });
        expect(navigation.goBack).toHaveBeenCalled();
    });

    it('shows a failure when the backend cannot add towers', async () => {
        addWatchtower.mockReturnValueOnce(false);
        const { navigation } = await renderAdd();
        await fireEvent.changeText(pubkeyInput(), PUBKEY);
        await fireEvent.changeText(hostInput(), 'tower.example.com:9911');

        await fireEvent.press(addButton());
        await act(async () => undefined);

        expect(
            screen.getByText(
                'error: views.Tools.watchtowers.operationUnsupported'
            )
        ).toBeTruthy();
        expect(navigation.goBack).not.toHaveBeenCalled();
    });
    it('does not navigate when the add succeeds after leaving', async () => {
        const pending = deferred();
        addWatchtower.mockReturnValueOnce(pending.promise);
        const { navigation, view } = await renderAdd();
        await fireEvent.changeText(pubkeyInput(), PUBKEY);
        await fireEvent.changeText(hostInput(), 'tower.example.com:9911');

        await fireEvent.press(addButton());
        await view.unmount();
        await act(async () => pending.resolve({}));

        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it('does not navigate when the screen lost focus', async () => {
        const pending = deferred();
        addWatchtower.mockReturnValueOnce(pending.promise);
        const { navigation } = await renderAdd();
        await fireEvent.changeText(pubkeyInput(), PUBKEY);
        await fireEvent.changeText(hostInput(), 'tower.example.com:9911');

        await fireEvent.press(addButton());
        navigation.isFocused.mockReturnValue(false);
        await act(async () => pending.resolve({}));

        expect(navigation.goBack).not.toHaveBeenCalled();
    });
});

// The tests above mock navigation, so check the screen names the
// watchtower flow navigates to against the stack registered in App.tsx
describe('watchtower scan routes', () => {
    const appSource = require('fs').readFileSync(
        require('path').resolve(__dirname, '../../../App.tsx'),
        'utf8'
    );
    const registered = (name: string) =>
        new RegExp(`name="${name}"`).test(appSource);

    it('registers the scanner and the form it returns to', () => {
        expect(registered('NodeQRCodeScanner')).toBe(true);
        expect(registered('AddWatchtower')).toBe(true);
    });
});
