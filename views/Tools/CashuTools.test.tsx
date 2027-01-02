import React from 'react';
import { Alert, BackHandler } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));

jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});

jest.mock('../../components/Header', () => {
    const { Text } = require('react-native');
    return ({ leftComponent }: any) => (
        <Text>{`header-left:${leftComponent ?? 'none'}`}</Text>
    );
});

jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable
            accessibilityRole="button"
            accessibilityState={{ disabled }}
            onPress={disabled ? undefined : onPress}
        >
            <Text>{title}</Text>
        </Pressable>
    );
});

jest.mock('@rneui/themed', () => {
    const { Pressable, Text, View } = require('react-native');
    const ListItem: any = ({ children, onPress }: any) => (
        <Pressable onPress={onPress}>{children}</Pressable>
    );
    ListItem.Content = ({ children }: any) => <View>{children}</View>;
    ListItem.Title = ({ children }: any) => <Text>{children}</Text>;
    return {
        Icon: () => null,
        ListItem
    };
});

jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));

jest.mock('../../utils/NavigationUtils', () => ({
    reAuthNavigation: jest.fn()
}));

jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => key
}));

jest.mock('../../utils/UrlUtils', () => ({
    goToUrl: jest.fn()
}));

import CashuTools from './CashuTools';

describe('CashuTools BackHandler scoping', () => {
    const renderScreen = (deleteCashuData: jest.Mock) => {
        const navigation = {
            navigate: jest.fn(),
            setOptions: jest.fn(),
            isFocused: jest.fn().mockReturnValue(true)
        };
        const cashuStore = {
            seedVersion: 'v2-bip39',
            loading: false,
            deleteCashuData
        };
        const settingsStore = {
            implementation: 'embedded-lnd'
        };
        return {
            navigation,
            renderResult: render(
                <CashuTools
                    navigation={navigation as any}
                    CashuStore={cashuStore as any}
                    SettingsStore={settingsStore as any}
                />
            )
        };
    };

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('blocks hardware Back only while deleting and focused, releasing Back when covered by another screen', async () => {
        const remove = jest.fn();
        const addListener = jest
            .spyOn(BackHandler, 'addEventListener')
            .mockReturnValue({ remove } as any);
        const alertSpy = jest
            .spyOn(Alert, 'alert')
            .mockImplementation(() => {});

        let finishDelete: () => void = () => {};
        const deleteCashuData = jest.fn(
            () =>
                new Promise<void>((resolve) => {
                    finishDelete = resolve;
                })
        );

        const { navigation, renderResult } = renderScreen(deleteCashuData);
        const { unmount } = await renderResult;

        const onBack = addListener.mock.calls.find(
            ([event]) => event === 'hardwareBackPress'
        )![1] as () => boolean;

        // Before deletion starts, Back is not blocked
        expect(onBack()).toBe(false);
        expect(screen.getByText('header-left:Back')).toBeTruthy();

        // Trigger Delete Cashu data and confirm the alert
        await act(async () => {
            fireEvent.press(screen.getByText('views.Tools.cashu.deleteData'));
        });
        const buttons = alertSpy.mock.calls[0][2] as any[];
        const confirmDelete = buttons.find(
            (b) => b.text === 'general.delete'
        ).onPress;

        let deletePromise: Promise<void>;
        await act(async () => {
            deletePromise = confirmDelete();
        });

        expect(navigation.setOptions).toHaveBeenCalledWith({
            gestureEnabled: false
        });
        expect(screen.getByText('header-left:none')).toBeTruthy();

        // Focused during deletion: hardware Back is blocked
        navigation.isFocused.mockReturnValue(true);
        expect(onBack()).toBe(true);

        // Covered by another screen (e.g. recovery row or Lockscreen): hardware Back is released
        navigation.isFocused.mockReturnValue(false);
        expect(onBack()).toBe(false);

        // Once deletion finishes, gesture and header Back are restored and Back is no longer blocked
        navigation.isFocused.mockReturnValue(true);
        await act(async () => {
            finishDelete();
            await deletePromise!;
        });

        expect(navigation.setOptions).toHaveBeenCalledWith({
            gestureEnabled: true
        });
        expect(screen.getByText('header-left:Back')).toBeTruthy();
        expect(onBack()).toBe(false);

        await unmount();
        expect(remove).toHaveBeenCalledTimes(1);
    });
});
