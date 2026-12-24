jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('../../utils/SystemNavigationBarUtils', () => ({
    applySystemNavigationBarTheme: jest.fn()
}));
jest.mock('../../stores/SettingsStore', () => ({
    THEME_KEYS: [
        {
            key: 'Ember',
            translateKey: 'views.Settings.Theme.ember',
            value: 'ember'
        }
    ]
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `#${key}`
}));
jest.mock('../../components/ThemeTransition', () => ({
    switchThemeWithTransition: jest.fn(async (apply: () => Promise<void>) => {
        await apply();
    })
}));
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        ErrorMessage: ({ message }: any) => <Text>{message}</Text>
    };
});
let mockButtonOnPress: ((event?: any) => Promise<void>) | undefined;
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => {
        mockButtonOnPress = onPress;
        return (
            <Pressable
                onPress={onPress}
                disabled={disabled}
                accessibilityRole="button"
                accessibilityState={{ disabled }}
            >
                <Text>{title}</Text>
            </Pressable>
        );
    };
});
jest.mock('../../components/ThemePreview', () => {
    const { View } = require('react-native');
    const Preview = (props: any) => (
        <View testID={`preview-${props.view}`} {...props} />
    );
    return {
        __esModule: true,
        default: Preview,
        PREVIEW_ASPECT_RATIO: 2,
        THEME_PREVIEW_VIEWS: ['balance', 'keypad', 'channels', 'receive']
    };
});

import * as React from 'react';
import { StyleSheet } from 'react-native';
import { applySystemNavigationBarTheme } from '../../utils/SystemNavigationBarUtils';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { switchThemeWithTransition } from '../../components/ThemeTransition';
import ThemeDetails from './ThemeDetails';

const renderDetails = async ({
    selected = 'dark',
    settingsUpdateInProgress = false
} = {}) => {
    const calls: string[] = [];
    const navigation = {
        goBack: jest.fn(() => calls.push('goBack'))
    };
    const settings = { display: { theme: selected } };
    const SettingsStore = {
        settings,
        settingsUpdateInProgress,
        updateSettingsGroup: jest.fn(async (group: string, patch: any) => {
            calls.push('updateSettingsGroup');
            return {
                ...settings,
                [group]: {
                    ...(settings as any)[group],
                    ...patch
                }
            };
        })
    };
    const view = await render(
        <ThemeDetails
            {...({
                navigation,
                route: { params: { theme: 'ember' } },
                SettingsStore
            } as any)}
        />
    );
    const pager = screen.container.queryAll((node) =>
        Boolean(node.props.onLayout)
    )[0];
    await fireEvent(pager, 'layout', {
        nativeEvent: { layout: { width: 400, height: 640 } }
    });
    return { calls, navigation, SettingsStore, unmount: view.unmount };
};

const dotColors = () =>
    screen.container
        .queryAll(
            (node) =>
                node.type === 'View' &&
                StyleSheet.flatten(node.props.style)?.borderRadius === 4
        )
        .map((node) => StyleSheet.flatten(node.props.style).backgroundColor);

const scrollTo = (list: any, x: number) =>
    fireEvent.scroll(list, {
        nativeEvent: {
            contentOffset: { x, y: 0 },
            contentSize: { width: 1600, height: 640 },
            layoutMeasurement: { width: 400, height: 640 }
        }
    });

describe('ThemeDetails', () => {
    beforeEach(() => jest.clearAllMocks());

    it('pages through all four previews of the theme', async () => {
        await renderDetails();
        for (const view of ['balance', 'keypad', 'channels', 'receive']) {
            const preview = screen.getByTestId(`preview-${view}`);
            expect(preview).toHaveProp('theme', 'ember');
        }
        expect(screen.getByText('views.Receive.title')).toBeTruthy();
    });

    it('fits the preview and its caption in the page', async () => {
        await renderDetails();
        // Height limits it: (640 - 40 caption) / aspect ratio 2
        expect(screen.getByTestId('preview-balance')).toHaveProp('width', 300);
    });

    it('updates the page dot as soon as a swipe crosses the midpoint', async () => {
        await renderDetails();
        expect(dotColors()).toEqual([
            '#highlight',
            '#secondaryText',
            '#secondaryText',
            '#secondaryText'
        ]);
        const list = screen.container.queryAll((node) =>
            Boolean(node.props.onScroll)
        )[0];
        expect(list.props.scrollEventThrottle).toBe(16);

        await scrollTo(list, 199);
        expect(dotColors()).toEqual([
            '#highlight',
            '#secondaryText',
            '#secondaryText',
            '#secondaryText'
        ]);

        await scrollTo(list, 200);
        expect(dotColors()).toEqual([
            '#secondaryText',
            '#highlight',
            '#secondaryText',
            '#secondaryText'
        ]);

        await scrollTo(list, 800);
        expect(dotColors()).toEqual([
            '#secondaryText',
            '#secondaryText',
            '#highlight',
            '#secondaryText'
        ]);
    });

    it('clamps the page dot on overscroll', async () => {
        await renderDetails();
        const list = screen.container.queryAll((node) =>
            Boolean(node.props.onScroll)
        )[0];

        await scrollTo(list, -250);
        expect(dotColors()).toEqual([
            '#highlight',
            '#secondaryText',
            '#secondaryText',
            '#secondaryText'
        ]);

        await scrollTo(list, 1500);
        expect(dotColors()).toEqual([
            '#secondaryText',
            '#secondaryText',
            '#secondaryText',
            '#highlight'
        ]);
    });

    it('applies the theme, recolors the navigation bar and goes back', async () => {
        const { calls, SettingsStore } = await renderDetails();
        await fireEvent.press(screen.getByText('views.Settings.Theme.apply'));
        expect(SettingsStore.updateSettingsGroup).toHaveBeenCalledWith(
            'display',
            { theme: 'ember' }
        );
        expect(applySystemNavigationBarTheme).toHaveBeenCalled();
        // Back only after the setting is saved
        expect(calls).toEqual(['updateSettingsGroup', 'goBack']);
    });

    it('opens the new theme from where Apply was tapped', async () => {
        await renderDetails();
        await fireEvent.press(screen.getByText('views.Settings.Theme.apply'), {
            nativeEvent: { pageX: 180, pageY: 760 }
        });
        expect(switchThemeWithTransition).toHaveBeenCalledWith(
            expect.any(Function),
            { x: 180, y: 760 }
        );
    });

    it('goes back only after the transition has finished', async () => {
        const order: string[] = [];
        (switchThemeWithTransition as jest.Mock).mockImplementationOnce(
            async (apply: () => Promise<void>) => {
                await apply();
                order.push('transition');
            }
        );
        const { navigation } = await renderDetails();
        navigation.goBack.mockImplementation(() => order.push('goBack'));
        await fireEvent.press(screen.getByText('views.Settings.Theme.apply'));
        expect(order).toEqual(['transition', 'goBack']);
    });

    it('disables the button on the theme already in use', async () => {
        await renderDetails({ selected: 'ember' });
        expect(screen.queryByText('views.Settings.Theme.apply')).toBeNull();
        expect(screen.getByRole('button')).toBeDisabled();
        expect(screen.getByText('views.Settings.Theme.current')).toBeTruthy();
    });

    it('disables the button while settings are being saved', async () => {
        await renderDetails({ settingsUpdateInProgress: true });
        expect(screen.getByRole('button')).toBeDisabled();
    });

    it('guards against a second tap and disables Apply until the transition finishes', async () => {
        let resolveTransition!: () => void;
        let pendingApply!: () => Promise<void>;
        (switchThemeWithTransition as jest.Mock).mockImplementationOnce(
            (apply: () => Promise<void>) => {
                pendingApply = apply;
                return new Promise<void>((resolve) => {
                    resolveTransition = resolve;
                });
            }
        );

        const { navigation, SettingsStore } = await renderDetails();

        // Two calls before any re-render test the synchronous instance guard
        let firstCall!: Promise<void>;
        let secondCall!: Promise<void>;
        await act(async () => {
            firstCall = mockButtonOnPress!();
            secondCall = mockButtonOnPress!();
        });

        expect(screen.getByRole('button')).toBeDisabled();
        expect(switchThemeWithTransition).toHaveBeenCalledTimes(1);

        await fireEvent.press(screen.getByRole('button'));
        expect(switchThemeWithTransition).toHaveBeenCalledTimes(1);

        await act(async () => {
            await pendingApply();
            resolveTransition();
            await Promise.all([firstCall, secondCall]);
        });

        expect(SettingsStore.updateSettingsGroup).toHaveBeenCalledTimes(1);
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });

    it('shows an error, stays put and allows retry if saving the theme fails', async () => {
        const consoleError = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        try {
            const { navigation, SettingsStore } = await renderDetails();
            SettingsStore.updateSettingsGroup.mockRejectedValueOnce(
                new Error('keychain write failed')
            );

            await fireEvent.press(
                screen.getByText('views.Settings.Theme.apply')
            );

            expect(
                screen.getByText('views.Settings.Theme.saveFailed')
            ).toBeTruthy();
            expect(navigation.goBack).not.toHaveBeenCalled();
            expect(screen.getByRole('button')).not.toBeDisabled();

            await fireEvent.press(
                screen.getByText('views.Settings.Theme.apply')
            );

            expect(
                screen.queryByText('views.Settings.Theme.saveFailed')
            ).toBeNull();
            expect(SettingsStore.updateSettingsGroup).toHaveBeenCalledTimes(2);
            expect(applySystemNavigationBarTheme).toHaveBeenCalledTimes(1);
            expect(navigation.goBack).toHaveBeenCalledTimes(1);
        } finally {
            consoleError.mockRestore();
        }
    });

    it('shows an error, stays put and allows retry if the settings write is refused', async () => {
        const consoleError = jest
            .spyOn(console, 'error')
            .mockImplementation(() => {});
        try {
            const { navigation, SettingsStore } = await renderDetails();
            SettingsStore.updateSettingsGroup.mockResolvedValueOnce({
                display: { theme: 'dark' }
            });

            await fireEvent.press(
                screen.getByText('views.Settings.Theme.apply')
            );

            expect(
                screen.getByText('views.Settings.Theme.saveFailed')
            ).toBeTruthy();
            expect(applySystemNavigationBarTheme).not.toHaveBeenCalled();
            expect(navigation.goBack).not.toHaveBeenCalled();
            expect(screen.getByRole('button')).not.toBeDisabled();

            await fireEvent.press(
                screen.getByText('views.Settings.Theme.apply')
            );

            expect(
                screen.queryByText('views.Settings.Theme.saveFailed')
            ).toBeNull();
            expect(SettingsStore.updateSettingsGroup).toHaveBeenCalledTimes(2);
            expect(applySystemNavigationBarTheme).toHaveBeenCalledTimes(1);
            expect(navigation.goBack).toHaveBeenCalledTimes(1);
        } finally {
            consoleError.mockRestore();
        }
    });

    it('does not go back if unmounted before the transition finishes', async () => {
        let resolveTransition!: () => void;
        (switchThemeWithTransition as jest.Mock).mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resolveTransition = resolve;
                })
        );

        const { navigation, unmount } = await renderDetails();

        let call!: Promise<void>;
        await act(async () => {
            call = mockButtonOnPress!();
        });
        await unmount();
        await act(async () => {
            resolveTransition();
            await call;
        });

        expect(navigation.goBack).not.toHaveBeenCalled();
    });
});
