jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));
jest.mock('../assets/images/SVG/Info.svg', () => 'InfoIcon');

import * as React from 'react';
import { Dimensions, StyleSheet } from 'react-native';
import { fireEvent, render, screen } from '@testing-library/react-native';

import ZeusText from './Text';

const makeStore = () => ({
    ModalStore: { toggleInfoModal: jest.fn() } as any
});

const mockWindowFontScale = (fontScale: number) =>
    jest.spyOn(Dimensions, 'get').mockReturnValue({
        width: 400,
        height: 800,
        scale: 2,
        fontScale
    });

describe('ZeusText', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        mockWindowFontScale(1);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('renders plain text without an Info icon when infoModalText is absent', async () => {
        await render(<ZeusText {...makeStore()}>Plain label</ZeusText>);

        expect(screen.getByText('Plain label')).toBeTruthy();
        expect(
            screen.container.queryAll((n: any) => n.type === 'InfoIcon')
        ).toHaveLength(0);
        expect(screen.queryByRole('button')).toBeNull();
    });

    it('renders the Info SVG icon instead of Unicode U+24D8 when infoModalText is set', async () => {
        await render(
            <ZeusText infoModalText="Explainer text" {...makeStore()}>
                Setting Label
            </ZeusText>
        );

        expect(screen.getByText('Setting Label')).toBeTruthy();
        expect(screen.queryByText(/ⓘ/)).toBeNull();

        const infoIcons = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        );
        expect(infoIcons).toHaveLength(1);
        expect(infoIcons[0].props).toMatchObject({
            width: 16,
            height: 16,
            color: 'theme:text'
        });
    });

    it('forwards custom color and fontSize to both text and Info icon and applies layout styles to the touchable container', async () => {
        await render(
            <ZeusText
                style={{
                    color: 'theme:secondaryText',
                    fontSize: 17,
                    flex: 1,
                    top: 20,
                    marginTop: 4
                }}
                infoModalText="Explainer text"
                {...makeStore()}
            >
                Force close
            </ZeusText>
        );

        const infoIcon = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        )[0];
        expect(infoIcon.props).toMatchObject({
            width: 17,
            height: 17,
            color: 'theme:secondaryText'
        });

        const button = screen.getByRole('button');
        const buttonStyle = StyleSheet.flatten(button.props.style);
        expect(buttonStyle).toMatchObject({
            flexDirection: 'row',
            alignItems: 'center',
            flex: 1,
            top: 20,
            marginTop: 4
        });
        expect((buttonStyle as any).color).toBeUndefined();
        expect((buttonStyle as any).fontSize).toBeUndefined();

        const label = screen.getByText('Force close');
        const labelStyle = StyleSheet.flatten(label.props.style);
        expect(labelStyle).toMatchObject({
            color: 'theme:secondaryText',
            fontSize: 17,
            flexShrink: 1
        });
        expect((labelStyle as any).flex).toBeUndefined();
        expect((labelStyle as any).top).toBeUndefined();
        expect((labelStyle as any).marginTop).toBeUndefined();
    });

    it('scales the Info icon with the system fontScale', async () => {
        mockWindowFontScale(1.5);
        await render(
            <ZeusText
                style={{ fontSize: 17 }}
                infoModalText="Explainer text"
                {...makeStore()}
            >
                Scaled label
            </ZeusText>
        );

        const infoIcon = screen.container.queryAll(
            (n: any) => n.type === 'InfoIcon'
        )[0];
        expect(infoIcon.props).toMatchObject({
            width: 26,
            height: 26
        });
    });

    it('opens the info modal with text, link, and additional buttons when pressed', async () => {
        const stores = makeStore();
        const buttons = [{ title: 'Learn more', callback: jest.fn() }];
        await render(
            <ZeusText
                infoModalText={['Line 1', 'Line 2']}
                infoModalLink="https://example.com"
                infoModalAdditionalButtons={buttons}
                {...stores}
            >
                AMP invoice
            </ZeusText>
        );

        await fireEvent.press(screen.getByRole('button'));

        expect(stores.ModalStore.toggleInfoModal).toHaveBeenCalledWith({
            text: ['Line 1', 'Line 2'],
            link: 'https://example.com',
            buttons
        });
    });
});
