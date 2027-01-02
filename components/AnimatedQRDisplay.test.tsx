import React from 'react';

import { fireEvent, render, screen } from '@testing-library/react-native';

const mockUseQRAnimation = jest.fn();

jest.mock('../hooks/useQRAnimation', () => ({
    useQRAnimation: (...args: any[]) => mockUseQRAnimation(...args)
}));

const formatSelectorProps: any[] = [];
jest.mock('./QRFormatSelector', () => {
    const {
        Pressable: RNPressable,
        Text: RNText,
        View
    } = require('react-native');
    return (props: any) => {
        formatSelectorProps.push(props);
        const { onSelect, hideSingleFrame } = props;
        return (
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
    };
});

const collapsedQRProps: any[] = [];
jest.mock('./CollapsedQR', () => (props: any) => {
    collapsedQRProps.push(props);
    return null;
});

import AnimatedQRDisplay from './AnimatedQRDisplay';
import * as BbqrUtils from '../utils/BbqrUtils';
import { SINGLE_FRAME_QR_MAX_LEN } from '../utils/QRAnimationUtils';

const actualUseQRAnimation = jest.requireActual(
    '../hooks/useQRAnimation'
).useQRAnimation;

const makeIncompressiblePsbt = (byteLength: number): string => {
    const buf = Buffer.alloc(byteLength);
    let seed = 0x12345678;
    for (let i = 0; i < byteLength; i++) {
        seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
        buf[i] = (seed >>> 24) & 0xff;
    }
    return buf.toString('base64');
};

describe('AnimatedQRDisplay', () => {
    beforeEach(() => {
        collapsedQRProps.length = 0;
        formatSelectorProps.length = 0;
        mockUseQRAnimation.mockReset();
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

    it('keeps BC-ur selected and falls back from Single to BC-ur across SINGLE_FRAME_QR_MAX_LEN', async () => {
        const smallPsbt = 'cHNidP8BASmall';
        const largePsbt = 'A'.repeat(SINGLE_FRAME_QR_MAX_LEN + 10);

        const latestQR = () => collapsedQRProps[collapsedQRProps.length - 1];
        const latestSelector = () =>
            formatSelectorProps[formatSelectorProps.length - 1];

        // Start on Single frame and replace with a payload above the threshold
        const rendered = await render(
            <AnimatedQRDisplay
                data={smallPsbt}
                encoderType="psbt"
                fileType="P"
                copyValue={smallPsbt}
            />
        );
        expect(latestSelector().selectedIndex).toBe(0);
        expect(latestSelector().hideSingleFrame).toBe(false);
        expect(latestQR().value).toBe(smallPsbt);

        await rendered.rerender(
            <AnimatedQRDisplay
                data={largePsbt}
                encoderType="psbt"
                fileType="P"
                copyValue={largePsbt}
            />
        );
        expect(latestSelector().hideSingleFrame).toBe(true);
        expect(latestSelector().selectedIndex).toBe(0);
        expect(latestQR().value).toBe('UR:CRYPTO-PSBT/1-2/ENCODED');
        expect(latestQR().hideShareQR).toBe(true);
        expect(latestQR().showSpeed).toBe(true);

        // Shrink back below threshold, select BC-ur, then grow above threshold
        await rendered.rerender(
            <AnimatedQRDisplay
                data={smallPsbt}
                encoderType="psbt"
                fileType="P"
                copyValue={smallPsbt}
            />
        );
        await fireEvent.press(screen.getByText('BC-ur'));
        expect(latestSelector().selectedIndex).toBe(1);
        expect(latestQR().value).toBe('UR:CRYPTO-PSBT/1-2/ENCODED');

        await rendered.rerender(
            <AnimatedQRDisplay
                data={largePsbt}
                encoderType="psbt"
                fileType="P"
                copyValue={largePsbt}
            />
        );
        // BC-ur stays selected (now at index 0) instead of jumping to BBQr
        expect(latestSelector().hideSingleFrame).toBe(true);
        expect(latestSelector().selectedIndex).toBe(0);
        expect(latestQR().value).toBe('UR:CRYPTO-PSBT/1-2/ENCODED');
        expect(latestQR().hideShareQR).toBe(true);
        expect(latestQR().showSpeed).toBe(true);
    });

    it('keeps BBQr selected and hides Share QR across SINGLE_FRAME_QR_MAX_LEN with real useQRAnimation', async () => {
        jest.useFakeTimers();
        mockUseQRAnimation.mockImplementation(actualUseQRAnimation);

        try {
            const smallPsbt = makeIncompressiblePsbt(100);
            const largePsbt = makeIncompressiblePsbt(3000);
            expect(smallPsbt.length).toBeLessThanOrEqual(
                SINGLE_FRAME_QR_MAX_LEN
            );
            expect(largePsbt.length).toBeGreaterThan(SINGLE_FRAME_QR_MAX_LEN);

            const latestQR = () =>
                collapsedQRProps[collapsedQRProps.length - 1];
            const latestSelector = () =>
                formatSelectorProps[formatSelectorProps.length - 1];

            const rendered = await render(
                <AnimatedQRDisplay
                    data={smallPsbt}
                    encoderType="psbt"
                    fileType="P"
                    copyValue={smallPsbt}
                />
            );

            // Select BBQr at index 2 while Single Frame is visible
            await fireEvent.press(screen.getByText('BBQr'));
            expect(latestSelector().hideSingleFrame).toBe(false);
            expect(latestSelector().selectedIndex).toBe(2);
            expect(latestQR().value.startsWith('B$')).toBe(true);
            expect(latestQR().displayValue).toBe(smallPsbt);
            expect(latestQR().hideShareQR).toBe(false);
            expect(latestQR().showSpeed).toBe(false);

            // Replace with a multipart PSBT above SINGLE_FRAME_QR_MAX_LEN without unmounting
            await rendered.rerender(
                <AnimatedQRDisplay
                    data={largePsbt}
                    encoderType="psbt"
                    fileType="P"
                    copyValue={largePsbt}
                />
            );
            expect(latestSelector().hideSingleFrame).toBe(true);
            expect(latestSelector().selectedIndex).toBe(1);
            expect(latestQR().value.startsWith('B$')).toBe(true);
            expect(latestQR().displayValue).toBe(largePsbt);
            expect(latestQR().copyValue).toBe(largePsbt);
            expect(latestQR().hideShareQR).toBe(true);
            expect(latestQR().showSpeed).toBe(true);

            // Replace back with a small PSBT: BBQr stays selected at index 2
            await rendered.rerender(
                <AnimatedQRDisplay
                    data={smallPsbt}
                    encoderType="psbt"
                    fileType="P"
                    copyValue={smallPsbt}
                />
            );
            expect(latestSelector().hideSingleFrame).toBe(false);
            expect(latestSelector().selectedIndex).toBe(2);
            expect(latestQR().value.startsWith('B$')).toBe(true);
            expect(latestQR().displayValue).toBe(smallPsbt);
            expect(latestQR().hideShareQR).toBe(false);
            expect(latestQR().showSpeed).toBe(false);

            await rendered.unmount();
        } finally {
            jest.useRealTimers();
        }
    });

    it('clears stale BBQr frame and hides Share QR when splitQRs throws during payload replacement', async () => {
        jest.useFakeTimers();
        mockUseQRAnimation.mockImplementation(actualUseQRAnimation);
        const logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        const splitSpy = jest.spyOn(BbqrUtils, 'splitQRs');

        try {
            const firstPsbt = makeIncompressiblePsbt(100);
            const secondPsbt = makeIncompressiblePsbt(120);
            const thirdPsbt = makeIncompressiblePsbt(90);

            const latestQR = () =>
                collapsedQRProps[collapsedQRProps.length - 1];

            const rendered = await render(
                <AnimatedQRDisplay
                    data={firstPsbt}
                    encoderType="psbt"
                    fileType="P"
                    copyValue={firstPsbt}
                />
            );

            await fireEvent.press(screen.getByText('BBQr'));
            expect(latestQR().value.startsWith('B$')).toBe(true);
            expect(latestQR().displayValue).toBe(firstPsbt);
            expect(latestQR().hideShareQR).toBe(false);

            splitSpy.mockImplementationOnce(() => {
                throw new Error('Cannot make it fit');
            });

            await rendered.rerender(
                <AnimatedQRDisplay
                    data={secondPsbt}
                    encoderType="psbt"
                    fileType="P"
                    copyValue={secondPsbt}
                />
            );
            expect(latestQR().value).toBe('');
            expect(latestQR().displayValue).toBe(secondPsbt);
            expect(latestQR().copyValue).toBe(secondPsbt);
            expect(latestQR().hideShareQR).toBe(true);
            expect(latestQR().showSpeed).toBe(false);

            // Clearing input also keeps QR empty and Share QR disabled
            await rendered.rerender(
                <AnimatedQRDisplay
                    data=""
                    encoderType="psbt"
                    fileType="P"
                    copyValue=""
                />
            );
            expect(latestQR().value).toBe('');
            expect(latestQR().hideShareQR).toBe(true);

            // A subsequent valid payload restores the BBQr frame and Share QR
            await rendered.rerender(
                <AnimatedQRDisplay
                    data={thirdPsbt}
                    encoderType="psbt"
                    fileType="P"
                    copyValue={thirdPsbt}
                />
            );
            expect(latestQR().value.startsWith('B$')).toBe(true);
            expect(latestQR().displayValue).toBe(thirdPsbt);
            expect(latestQR().hideShareQR).toBe(false);

            await rendered.unmount();
        } finally {
            splitSpy.mockRestore();
            logSpy.mockRestore();
            jest.useRealTimers();
        }
    });
});
