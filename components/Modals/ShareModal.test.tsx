import React from 'react';
import { Provider } from 'mobx-react';

import { render, screen } from '@testing-library/react-native';

// mobx-react's main entry asks react-dom for this one function
jest.mock(
    'react-dom',
    () => ({ unstable_batchedUpdates: (update: () => void) => update() }),
    { virtual: true }
);
jest.mock('../../storage', () => ({
    getItem: jest.fn(),
    setItem: jest.fn()
}));
jest.mock('../ModalBox', () => {
    const { View } = require('react-native');
    return ({ children, isOpen, style }: any) =>
        isOpen ? (
            <View testID="share-modal-box" style={style}>
                {children}
            </View>
        ) : null;
});
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (k: string) => k
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));
jest.mock('../../assets/images/SVG/QR.svg', () => 'QR');
jest.mock('../../assets/images/SVG/Text.svg', () => 'TextSVG');
jest.mock('../../assets/images/SVG/gift.svg', () => 'Gift');

import ModalStore from '../../stores/ModalStore';
import ShareModal from './ShareModal';

describe('ShareModal', () => {
    it('shows Text and Gift Link without QR when onShareQR is omitted', async () => {
        const modalStore = new ModalStore();
        modalStore.toggleShareModal({
            onShareText: jest.fn(),
            onShareGiftLink: jest.fn()
        });
        expect(modalStore.showShareModal).toBe(true);

        await render(
            <Provider ModalStore={modalStore}>
                <ShareModal ModalStore={modalStore} />
            </Provider>
        );

        expect(screen.queryByText('general.qr')).toBeNull();
        expect(screen.getByText('general.text')).toBeTruthy();
        expect(screen.getByText('general.giftLink')).toBeTruthy();
        expect(screen.getByTestId('share-modal-box').props.style.height).toBe(
            250
        );
    });

    it('shows QR, Text, and Gift Link when all three are provided', async () => {
        const modalStore = new ModalStore();
        modalStore.toggleShareModal({
            onShareQR: jest.fn(),
            onShareText: jest.fn(),
            onShareGiftLink: jest.fn()
        });

        await render(
            <Provider ModalStore={modalStore}>
                <ShareModal ModalStore={modalStore} />
            </Provider>
        );

        expect(screen.getByText('general.qr')).toBeTruthy();
        expect(screen.getByText('general.text')).toBeTruthy();
        expect(screen.getByText('general.giftLink')).toBeTruthy();
        expect(screen.getByTestId('share-modal-box').props.style.height).toBe(
            330
        );
    });

    it('closes when toggleShareModal is called with no handlers', () => {
        const modalStore = new ModalStore();
        modalStore.toggleShareModal({
            onShareText: jest.fn(),
            onShareGiftLink: jest.fn()
        });
        expect(modalStore.showShareModal).toBe(true);

        modalStore.toggleShareModal({});
        expect(modalStore.showShareModal).toBe(false);
    });
});
