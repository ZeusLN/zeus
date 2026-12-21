import { localeString } from './LocaleUtils';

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
