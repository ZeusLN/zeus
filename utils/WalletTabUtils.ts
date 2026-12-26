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
