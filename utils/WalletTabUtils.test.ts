jest.mock('./LocaleUtils', () => ({
    localeString: (key: string) => `localized:${key}`
}));

import { getWalletTabAccessibilityLabel } from './WalletTabUtils';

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
