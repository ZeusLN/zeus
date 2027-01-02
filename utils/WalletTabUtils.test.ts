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
    getNativeTabIcon,
    getNativeWalletTabScreenOptions,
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

describe('getNativeTabIcon', () => {
    it('returns filled/unfilled SF Symbols for focusable tabs', () => {
        expect(getNativeTabIcon('Balance', false)).toEqual({
            type: 'sfSymbol',
            name: 'building.columns'
        });
        expect(getNativeTabIcon('Balance', true)).toEqual({
            type: 'sfSymbol',
            name: 'building.columns.fill'
        });
        expect(getNativeTabIcon('Keypad', true)).toEqual({
            type: 'sfSymbol',
            name: 'bitcoinsign.circle.fill'
        });
        expect(getNativeTabIcon('Camera', false)).toEqual({
            type: 'sfSymbol',
            name: 'qrcode.viewfinder'
        });
        expect(getNativeTabIcon('Kanäle', false)).toEqual({
            type: 'sfSymbol',
            name: 'point.3.connected.trianglepath.dotted'
        });
    });
});

describe('getNativeWalletTabScreenOptions', () => {
    it('enables lazy mounting to avoid deferred renders of MobX observer panes', () => {
        mockSettingsStore.settings = { display: { theme: 'kyriaki' } };
        const options = getNativeWalletTabScreenOptions('Keypad', false);
        expect(options.lazy).toBe(true);
        expect(options.headerShown).toBe(false);
        expect(options.tabBarLabel).toBe('');
        expect(options.tabBarAccessibilityLabel).toBe(
            'localized:views.Settings.Display.DefaultView.keypad'
        );
        expect(options.tabBarMinimizeBehavior).toBe('onScrollDown');
        expect(options.tabBarIcon({ focused: true })).toEqual({
            type: 'sfSymbol',
            name: 'bitcoinsign.circle.fill'
        });
    });

    it('uses the error tint color when in an error state', () => {
        mockSettingsStore.settings = { display: { theme: 'kyriaki' } };
        const normal = getNativeWalletTabScreenOptions('Balance', false);
        const errored = getNativeWalletTabScreenOptions('Balance', true);
        expect(errored.tabBarActiveTintColor).toBe('#992600');
        expect(errored.tabBarActiveTintColor).not.toBe(
            normal.tabBarActiveTintColor
        );
    });
});
