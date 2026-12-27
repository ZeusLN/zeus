jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@react-native-clipboard/clipboard', () => ({
    __esModule: true,
    default: { setString: jest.fn(), getString: jest.fn() }
}));
jest.mock('./CopiedToast', () => ({
    showCopiedToast: jest.fn()
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../utils/PrivacyUtils', () => ({
    __esModule: true,
    default: { sensitiveValue: ({ input }: { input: any }) => input }
}));
jest.mock('../assets/images/SVG/Copy.svg', () => 'CopyIcon');
jest.mock('../assets/images/SVG/Info.svg', () => 'InfoIcon');

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';

import KeyValue from './KeyValue';

const makeStores = () => ({
    ModalStore: { toggleInfoModal: jest.fn() } as any,
    SettingsStore: { settings: { privacy: { lurkerMode: false } } } as any
});

describe('KeyValue', () => {
    beforeEach(() => {
        jest.clearAllMocks();
    });

    it('renders the Info SVG icon instead of Unicode U+24D8 when infoModalText is set', async () => {
        const stores = makeStores();
        await render(
            <KeyValue
                keyValue="Timeout Block Height"
                value="890,123"
                infoModalText="Funds unlock at this block."
                {...stores}
            />
        );

        expect(screen.getByText('Timeout Block Height')).toBeTruthy();
        expect(screen.queryByText(/ⓘ/)).toBeNull();

        const infoIcons = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        );
        expect(infoIcons).toHaveLength(1);
        expect(infoIcons[0].props).toMatchObject({
            width: 16,
            height: 16,
            color: 'theme:secondaryText'
        });

        // The touchable key must not be nested inside a <Text> ancestor
        const button = screen.getByRole('button');
        let ancestor = button.parent;
        while (ancestor) {
            expect(ancestor.type).not.toBe('Text');
            ancestor = ancestor.parent;
        }
    });

    it('colors the label and Info icon with text color when value is omitted', async () => {
        const stores = makeStores();
        await render(
            <KeyValue
                keyValue="Section Heading"
                infoModalText="Explainer"
                {...stores}
            />
        );

        const infoIcon = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        )[0];
        expect(infoIcon.props.color).toBe('theme:text');
    });

    it('does not render the Info icon when infoModalText is absent', async () => {
        const stores = makeStores();
        await render(
            <KeyValue keyValue="Capacity" value="1,000,000 sats" {...stores} />
        );

        expect(
            screen.container.queryAll((n: any) => n.type === 'InfoIcon')
        ).toHaveLength(0);
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('opens the info modal when the key is pressed', async () => {
        const stores = makeStores();
        const buttons = [{ title: 'Learn more', callback: jest.fn() }];
        await render(
            <KeyValue
                keyValue="Local channel reserve"
                value="10,000 sats"
                indicatorColor="#ffaa00"
                infoModalText="Reserve explainer"
                infoModalLink="https://example.com"
                infoModalAdditionalButtons={buttons}
                {...stores}
            />
        );

        expect(screen.getByText('Local channel reserve')).toBeTruthy();

        await fireEvent.press(screen.getByRole('button'));

        expect(stores.ModalStore.toggleInfoModal).toHaveBeenCalledWith({
            text: 'Reserve explainer',
            link: 'https://example.com',
            buttons
        });
    });
});
