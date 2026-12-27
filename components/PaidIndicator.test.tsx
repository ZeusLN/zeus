const mockPlay = jest.fn();

jest.mock('lottie-react-native', () => {
    const React = require('react');
    return React.forwardRef((props: any, ref: any) => {
        React.useImperativeHandle(ref, () => ({ play: mockPlay }));
        return React.createElement('LottieView', props);
    });
});

jest.mock('../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#FFFFFF')
}));

import * as React from 'react';
import { Vibration } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';
import PaidIndicator from './PaidIndicator';

const lightning1 = require('../assets/images/Lottie/lightning1.json');
const lightning2 = require('../assets/images/Lottie/lightning2.json');
const lightning3 = require('../assets/images/Lottie/lightning3.json');

const ofType = (type: string) =>
    screen.container.queryAll((node) => node.type === type);

describe('PaidIndicator', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        mockPlay.mockClear();
        (Vibration.vibrate as jest.Mock).mockClear();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    describe('Lottie assets', () => {
        it.each([
            ['lightning1.json', lightning1],
            ['lightning2.json', lightning2],
            ['lightning3.json', lightning3]
        ])(
            '%s has normalized [0, 30] bounds with all layers strictly inside (0, 30)',
            (_name, asset) => {
                expect(asset.ip).toBe(0);
                expect(asset.op).toBe(30);
                expect(asset.layers.length).toBeGreaterThan(0);

                for (const layer of asset.layers) {
                    expect(layer.ip).toBeGreaterThan(asset.ip);
                    expect(layer.op).toBeGreaterThan(layer.ip);
                    expect(layer.op).toBeLessThan(asset.op);
                }
            }
        );
    });

    it('plays via timer fallback when onAnimationLoaded never fires (iOS Fabric)', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.1);

        await render(<PaidIndicator />);

        expect(mockPlay).not.toHaveBeenCalled();

        await act(async () => {
            jest.advanceTimersByTime(10);
        });

        expect(mockPlay).toHaveBeenCalledTimes(1);
    });

    it('plays only once when both onAnimationLoaded and fallback timer trigger', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.5);

        await render(<PaidIndicator />);

        const lottie = ofType('LottieView')[0];
        await act(async () => {
            lottie.props.onAnimationLoaded();
        });
        expect(mockPlay).toHaveBeenCalledTimes(1);

        await act(async () => {
            jest.advanceTimersByTime(10);
        });
        expect(mockPlay).toHaveBeenCalledTimes(1);
    });

    it('includes a colorFilter for every layer in lightning1 (including 00 Outlines) with no duplicates', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.1);

        await render(<PaidIndicator />);

        const lottie = ofType('LottieView')[0];
        const keypaths = lottie.props.colorFilters.map(
            (f: { keypath: string }) => f.keypath
        );
        const expected = lightning1.layers.map((l: { nm: string }) => l.nm);

        expect(keypaths).toContain('00 Outlines');
        expect(keypaths).toEqual(expected);
        expect(new Set(keypaths).size).toBe(keypaths.length);
        expect(lottie.props.style.pointerEvents).toBe('none');
    });

    it('unmounts when animation completes and stays mounted if cancelled', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.9);

        await render(<PaidIndicator />);

        expect(ofType('LottieView')).toHaveLength(1);

        await act(async () => {
            ofType('LottieView')[0].props.onAnimationFinish(true);
        });
        expect(ofType('LottieView')).toHaveLength(1);

        await act(async () => {
            ofType('LottieView')[0].props.onAnimationFinish(false);
        });
        expect(ofType('LottieView')).toHaveLength(0);
    });

    it('vibrates once and preserves selected animation across re-renders', async () => {
        const randomSpy = jest.spyOn(Math, 'random').mockReturnValue(0.1);

        const { rerender } = await render(<PaidIndicator />);
        const initialSource = ofType('LottieView')[0].props.source;

        randomSpy.mockReturnValue(0.9);
        await rerender(<PaidIndicator />);

        expect(ofType('LottieView')[0].props.source).toBe(initialSource);
        expect(Vibration.vibrate).toHaveBeenCalledTimes(1);
    });

    it('centers each bolt over its parent container with contain resizeMode and per-bolt offsets', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.5);

        await render(<PaidIndicator />);

        const lottie = ofType('LottieView')[0];
        expect(lottie.props.resizeMode).toBe('contain');
        expect(lottie.props.style.position).toBe('absolute');
        expect(lottie.props.style.top).toBeUndefined();
        expect(lottie.props.style.pointerEvents).toBe('none');
        expect(lottie.props.style.width).toBeGreaterThan(0);
        expect(lottie.props.style.height).toBeGreaterThan(0);
        // lightning2 (index 1) draws in the bottom-left of its canvas, so it
        // translates right (+X) and up (-Y) to center over the checkmark
        expect(lottie.props.style.transform).toEqual([
            { translateX: expect.any(Number) },
            { translateY: expect.any(Number) }
        ]);
        expect(lottie.props.style.transform[0].translateX).toBeGreaterThan(0);
        expect(lottie.props.style.transform[1].translateY).toBeLessThan(0);
    });

    it('cancels fallback timer on unmount before playback starts', async () => {
        jest.spyOn(Math, 'random').mockReturnValue(0.1);

        const { unmount } = await render(<PaidIndicator />);
        await unmount();

        await act(async () => {
            jest.advanceTimersByTime(10);
        });

        expect(mockPlay).not.toHaveBeenCalled();
    });
});
