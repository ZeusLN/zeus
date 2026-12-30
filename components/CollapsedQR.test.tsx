import React from 'react';

import { act, fireEvent, render, screen } from '@testing-library/react-native';

// mobx-react's main entry asks react-dom for this one function
jest.mock(
    'react-dom',
    () => ({ unstable_batchedUpdates: (update: () => void) => update() }),
    { virtual: true }
);
jest.mock('../stores/Stores', () => {
    const { observable } = require('mobx');
    const settingsStore = observable({
        loggedIn: true,
        posStatus: 'unselected',
        loginRequired: () => !settingsStore.loggedIn,
        isPosEnabled: () => false
    });
    return { settingsStore };
});
// each QR code drawn shows its value as text
jest.mock('react-native-qrcode-svg', () => {
    const { Text } = require('react-native');
    return ({ value }: any) => <Text>{value}</Text>;
});
jest.mock('@rneui/themed', () => ({ ButtonGroup: 'ButtonGroup' }));
jest.mock('./QRSpeedButton', () => 'QRSpeedButton');
jest.mock('./Amount', () => 'Amount');
jest.mock('./Button', () => 'Button');
jest.mock('./CopyButton', () => 'CopyButton');
jest.mock('./ShareButton', () => 'ShareButton');
jest.mock('./NFCButton', () => 'NFCButton');
jest.mock('./Touchable', () => 'Touchable');
jest.mock('./Conversion', () => 'Conversion');
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));

import CollapsedQR from './CollapsedQR';
import { settingsStore } from '../stores/Stores';

// The background lock pushes the Lockscreen over the screen without
// unmounting it. On iOS the enlarged QR's Modal would stay above it.
describe('CollapsedQR enlarged view', () => {
    it('is hidden while login is required and back after the login', async () => {
        await render(<CollapsedQR value="zprv-secret" expanded hideText />);
        // the small code, then the enlarged one in its Modal
        const codesDrawn = () => screen.queryAllByText('zprv-secret').length;
        expect(codesDrawn()).toBe(1);
        await fireEvent.press(screen.getByText('zprv-secret'));
        expect(codesDrawn()).toBe(2);

        await act(() => {
            settingsStore.loggedIn = false;
        });
        expect(codesDrawn()).toBe(1);

        await act(() => {
            settingsStore.loggedIn = true;
        });
        expect(codesDrawn()).toBe(2);
    });
});

// The copy button copies a secret through copySensitive only when told
describe('CollapsedQR copy button', () => {
    const copyButton = () =>
        screen.container.queryAll((n: any) => n.type === 'CopyButton')[0];

    it('marks the copy sensitive when the QR holds a secret', async () => {
        await render(
            <CollapsedQR value="zprv-secret" expanded hideText sensitive />
        );

        expect(copyButton().props).toMatchObject({
            copyValue: 'zprv-secret',
            sensitive: true
        });
    });

    it('leaves an ordinary copy as it is', async () => {
        await render(<CollapsedQR value="lnbc1invoice" expanded hideText />);

        expect(copyButton().props.copyValue).toBe('lnbc1invoice');
        expect(copyButton().props.sensitive).toBeFalsy();
    });
});

describe('CollapsedQR displayValue', () => {
    it('shows displayValue as text while encoding value in the QR code', async () => {
        await render(
            <CollapsedQR
                value="B$2P0200ENCODEDFRAME"
                displayValue="cHNidP8BAOriginalPsbt"
                expanded
            />
        );
        expect(screen.getByText('cHNidP8BAOriginalPsbt')).toBeTruthy();
        // QRCode mock renders its value prop as text
        expect(screen.getByText('B$2P0200ENCODEDFRAME')).toBeTruthy();
    });

    it('shows displayValue when textBottom is set', async () => {
        await render(
            <CollapsedQR
                value="UR:CRYPTO-PSBT/1-2/ENCODED"
                displayValue="cHNidP8BAOriginalPsbt"
                expanded
                textBottom
            />
        );
        expect(screen.getByText('cHNidP8BAOriginalPsbt')).toBeTruthy();
        expect(screen.getByText('UR:CRYPTO-PSBT/1-2/ENCODED')).toBeTruthy();
    });

    it('falls back to value when displayValue is omitted', async () => {
        await render(<CollapsedQR value="bc1qaddress" expanded />);
        // rendered once in ValueText and once in the mocked QRCode
        expect(screen.queryAllByText('bc1qaddress')).toHaveLength(2);
    });

    it('hides Share QR when value is empty', async () => {
        await render(
            <CollapsedQR
                value=""
                displayValue="cHNidP8BANewPsbt"
                copyValue="cHNidP8BANewPsbt"
                expanded
            />
        );
        const shareButton = screen.container.queryAll(
            (n: any) => n.type === 'ShareButton'
        )[0];
        expect(shareButton.props.hideShareQR).toBe(true);
        expect(shareButton.props.value).toBe('cHNidP8BANewPsbt');
    });
});
