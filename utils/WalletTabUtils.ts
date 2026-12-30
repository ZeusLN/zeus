import { DarkTheme, DefaultTheme, Theme } from '@react-navigation/native';

import { getLiquidGlassColorScheme } from './LiquidGlassUtils';
import { localeString } from './LocaleUtils';
import { themeColor } from './ThemeUtils';

// Localized accessibility label for each main Wallet tab, preserving
// VoiceOver announcements when tabs render icon-only (tabBarLabel: '' on
// native tabs, tabBarShowLabel: false on JS tabs).
export const getWalletTabAccessibilityLabel = (routeName: string): string => {
    switch (routeName) {
        case 'Balance':
            return localeString('views.Settings.Display.DefaultView.balance');
        case 'Keypad':
            return localeString('views.Settings.Display.DefaultView.keypad');
        case 'Products':
            return localeString('views.Settings.POS.Products');
        case 'POS Keypad':
            return localeString('views.Settings.POS.Keypad');
        case 'Camera':
            return localeString('general.scan');
        default:
            // Channels (route name is already localized)
            return localeString('views.Wallet.Wallet.channels');
    }
};

// Navigation theme for Wallet's nested tab container. NativeBottomTabView
// derives Tabs.Host's colorScheme (UIUserInterfaceStyle) and the iOS < 26
// tabBarBlurEffect from theme.dark, so it must follow the active ZEUS theme
// rather than hardcoding DefaultTheme (dark: false).
export const getWalletTabNavigationTheme = (error: boolean): Theme => {
    const baseTheme =
        getLiquidGlassColorScheme() === 'light' ? DefaultTheme : DarkTheme;

    return {
        ...baseTheme,
        colors: {
            ...baseTheme.colors,
            background: themeColor('background'),
            card: error ? themeColor('error') : themeColor('background'),
            border: error ? themeColor('error') : themeColor('background')
        }
    };
};

export const getNativeTabIcon = (
    routeName: string,
    focused: boolean
): { type: 'sfSymbol'; name: string } => {
    switch (routeName) {
        case 'Keypad':
        case 'POS Keypad':
            return {
                type: 'sfSymbol',
                name: focused ? 'bitcoinsign.circle.fill' : 'bitcoinsign.circle'
            };
        case 'Balance':
            return {
                type: 'sfSymbol',
                name: focused ? 'building.columns.fill' : 'building.columns'
            };
        case 'Products':
            return {
                type: 'sfSymbol',
                name: focused ? 'cart.fill' : 'cart'
            };
        case 'Camera':
            return { type: 'sfSymbol', name: 'qrcode.viewfinder' };
        default:
            // Channels (route name is localized)
            return {
                type: 'sfSymbol',
                name: 'point.3.connected.trianglepath.dotted'
            };
    }
};

// Screen options for Wallet's native iOS tab navigator.
// NativeBottomTabView defaults `lazy` to false and pre-renders inactive tabs
// inside React.useDeferredValue; MobX class @observer panes register their
// reaction during render before mount, so store resets while a deferred tab
// is uncommitted trigger React's "state update on a component that hasn't
// mounted yet" error. Matching the JS tab navigator's `lazy: true` default
// avoids deferred background renders of inactive tabs.
export const getNativeWalletTabScreenOptions = (
    routeName: string,
    error: boolean
) => ({
    headerShown: false,
    lazy: true,
    tabBarActiveTintColor: error ? themeColor('error') : themeColor('text'),
    tabBarLabel: '',
    tabBarAccessibilityLabel: getWalletTabAccessibilityLabel(routeName),
    tabBarIcon: ({ focused }: { focused: boolean }) =>
        getNativeTabIcon(routeName, focused),
    tabBarMinimizeBehavior: 'onScrollDown' as const
});
