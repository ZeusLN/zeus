const mockSettingsStore: { settings: any } = { settings: {} };

jest.mock('../stores/Stores', () => ({
    get settingsStore() {
        return mockSettingsStore;
    }
}));

jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => `localized:${key}`
}));

import {
    getWalletTabAccessibilityLabel,
    getWalletTabNavigationTheme
} from './WalletTabUtils';

describe('getWalletTabAccessibilityLabel', () => {
    it.each([
        ['Balance', 'localized:views.Settings.Display.DefaultView.balance'],
        ['Keypad', 'localized:views.Settings.Display.DefaultView.keypad'],
        ['Products', 'localized:views.Settings.POS.Products'],
        ['POS Keypad', 'localized:views.Settings.POS.Keypad'],
        ['Camera', 'localized:general.scan'],
        ['Channels', 'localized:views.Wallet.Wallet.channels'],
        ['Kanäle', 'localized:views.Wallet.Wallet.channels']
    ])('returns a localized accessibility label for %s', (route, expected) => {
        expect(getWalletTabAccessibilityLabel(route)).toBe(expected);
    });
});

describe('getWalletTabNavigationTheme', () => {
    it('sets dark: true for dark ZEUS themes', () => {
        mockSettingsStore.settings = { display: { theme: 'kyriaki' } };
        const theme = getWalletTabNavigationTheme(false);
        expect(theme.dark).toBe(true);
        expect(theme.colors.background).toBe('#1E2022');
        expect(theme.colors.card).toBe('#1E2022');
        expect(theme.colors.border).toBe('#1E2022');
    });

    it('sets dark: false for light ZEUS themes', () => {
        mockSettingsStore.settings = { display: { theme: 'light' } };
        const theme = getWalletTabNavigationTheme(false);
        expect(theme.dark).toBe(false);
        expect(theme.colors.background).toBe('#fff');
    });

    it('sets dark: true for bright-background white-text themes', () => {
        mockSettingsStore.settings = { display: { theme: 'popsicle' } };
        const theme = getWalletTabNavigationTheme(false);
        expect(theme.dark).toBe(true);
    });

    it('uses the error color for card and border when in an error state', () => {
        mockSettingsStore.settings = { display: { theme: 'kyriaki' } };
        const theme = getWalletTabNavigationTheme(true);
        expect(theme.dark).toBe(true);
        expect(theme.colors.background).toBe('#1E2022');
        expect(theme.colors.card).toBe('#992600');
        expect(theme.colors.border).toBe('#992600');
    });
});
