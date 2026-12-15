import React from 'react';

import { fireEvent, render, screen } from '@testing-library/react-native';

const mockUseQRAnimation = jest.fn();

jest.mock('../hooks/useQRAnimation', () => ({
    useQRAnimation: (...args: any[]) => mockUseQRAnimation(...args)
}));

jest.mock('./QRFormatSelector', () => {
    const {
        Pressable: RNPressable,
        Text: RNText,
        View
    } = require('react-native');
    return ({ onSelect, hideSingleFrame }: any) => (
        <View>
            {!hideSingleFrame && (
                <RNPressable onPress={() => onSelect(0)}>
                    <RNText>Single</RNText>
                </RNPressable>
            )}
            <RNPressable onPress={() => onSelect(hideSingleFrame ? 0 : 1)}>
                <RNText>BC-ur</RNText>
            </RNPressable>
            <RNPressable onPress={() => onSelect(hideSingleFrame ? 1 : 2)}>
                <RNText>BBQr</RNText>
            </RNPressable>
        </View>
    );
});

const collapsedQRProps: any[] = [];
jest.mock('./CollapsedQR', () => (props: any) => {
    collapsedQRProps.push(props);
    return null;
});

import AnimatedQRDisplay from './AnimatedQRDisplay';

describe('AnimatedQRDisplay', () => {
    beforeEach(() => {
        collapsedQRProps.length = 0;
        mockUseQRAnimation.mockReturnValue({
            frameIndex: 1,
            bbqrParts: ['B$2P0200FRAME0', 'B$2P0201FRAME1'],
            bcurPart: 'UR:CRYPTO-PSBT/1-2/ENCODED',
            qrAnimationSpeed: 'medium',
            setQRAnimationSpeed: jest.fn(),
            isMultiFrame: true,
            isBcurMultiFrame: true
        });
    });

    it('always passes the original string as displayValue across Single, BC-ur, and BBQr formats', async () => {
        await render(
            <AnimatedQRDisplay
                data="cHNidP8BAOriginalPsbt"
                encoderType="psbt"
                fileType="P"
                copyValue="cHNidP8BAOriginalPsbt"
            />
        );

        const latest = () => collapsedQRProps[collapsedQRProps.length - 1];

        // Single frame selected initially
        expect(latest().value).toBe('cHNidP8BAOriginalPsbt');
        expect(latest().displayValue).toBe('cHNidP8BAOriginalPsbt');
        expect(latest().copyValue).toBe('cHNidP8BAOriginalPsbt');
        expect(latest().hideShareQR).toBe(false);

        // Switch to BC-ur
        await fireEvent.press(screen.getByText('BC-ur'));
        expect(latest().value).toBe('UR:CRYPTO-PSBT/1-2/ENCODED');
        expect(latest().displayValue).toBe('cHNidP8BAOriginalPsbt');
        expect(latest().copyValue).toBe('cHNidP8BAOriginalPsbt');
        expect(latest().hideShareQR).toBe(true);

        // Switch to BBQr
        await fireEvent.press(screen.getByText('BBQr'));
        expect(latest().value).toBe('B$2P0201FRAME1');
        expect(latest().displayValue).toBe('cHNidP8BAOriginalPsbt');
        expect(latest().copyValue).toBe('cHNidP8BAOriginalPsbt');
        expect(latest().hideShareQR).toBe(true);
    });

    it('keeps Share QR enabled for single-frame BC-ur and BBQr payloads', async () => {
        mockUseQRAnimation.mockReturnValue({
            frameIndex: 0,
            bbqrParts: ['B$2P0100SINGLE'],
            bcurPart: 'UR:CRYPTO-PSBT/SINGLE',
            qrAnimationSpeed: 'medium',
            setQRAnimationSpeed: jest.fn(),
            isMultiFrame: false,
            isBcurMultiFrame: false
        });

        await render(
            <AnimatedQRDisplay
                data="cHNidP8BAShort"
                encoderType="psbt"
                fileType="P"
                copyValue="cHNidP8BAShort"
            />
        );

        await fireEvent.press(screen.getByText('BC-ur'));
        let latest = collapsedQRProps[collapsedQRProps.length - 1];
        expect(latest.value).toBe('UR:CRYPTO-PSBT/SINGLE');
        expect(latest.displayValue).toBe('cHNidP8BAShort');
        expect(latest.hideShareQR).toBe(false);
        expect(latest.showSpeed).toBe(false);

        await fireEvent.press(screen.getByText('BBQr'));
        latest = collapsedQRProps[collapsedQRProps.length - 1];
        expect(latest.value).toBe('B$2P0100SINGLE');
        expect(latest.displayValue).toBe('cHNidP8BAShort');
        expect(latest.hideShareQR).toBe(false);
        expect(latest.showSpeed).toBe(false);
    });

    it('passes the prefixed original string when single frame is hidden', async () => {
        await render(
            <AnimatedQRDisplay
                data="cashuAtokenPayload"
                encoderType="generic"
                fileType="U"
                valuePrefix="cashu:"
                copyValue="cashu:cashuAtokenPayload"
                hideSingleFrame
            />
        );

        const latest = () => collapsedQRProps[collapsedQRProps.length - 1];

        // BC-ur is index 0 when single frame is hidden
        expect(latest().value).toBe('UR:CRYPTO-PSBT/1-2/ENCODED');
        expect(latest().displayValue).toBe('cashu:cashuAtokenPayload');
        expect(latest().copyValue).toBe('cashu:cashuAtokenPayload');

        // Switch to BBQr
        await fireEvent.press(screen.getByText('BBQr'));
        expect(latest().value).toBe('B$2P0201FRAME1');
        expect(latest().displayValue).toBe('cashu:cashuAtokenPayload');
        expect(latest().copyValue).toBe('cashu:cashuAtokenPayload');
    });
});
