const mockPlay = jest.fn();

jest.mock('lottie-react-native', () => {
    const React = require('react');
    return React.forwardRef((props: any, ref: any) => {
        React.useImperativeHandle(ref, () => ({ play: mockPlay }));
        return React.createElement('LottieView', props);
    });
});

import * as React from 'react';
import { AccessibilityInfo, Dimensions } from 'react-native';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import PaymentStatusAnimation from './PaymentStatusAnimation';

const FallbackIcon = (props: { width: number; height: number }) =>
    React.createElement('FallbackSvg', props);

const mockSource = { v: '5.7.4' } as any;

const ofType = (type: string) =>
    screen.container.queryAll((node) => node.type === type);

describe('PaymentStatusAnimation', () => {
    beforeEach(() => {
        mockPlay.mockClear();
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it('ignores a stale initial reduce-motion=true lookup after reduceMotionChanged(false)', async () => {
        let resolveInitial!: (value: boolean) => void;
        const initialPromise = new Promise<boolean>((resolve) => {
            resolveInitial = resolve;
        });
        let listener: ((enabled: boolean) => void) | undefined;
        const remove = jest.fn();

        jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(
            initialPromise
        );
        jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
            event: string,
            handler: (enabled: boolean) => void
        ) => {
            if (event === 'reduceMotionChanged') {
                listener = handler;
            }
            return { remove };
        }) as any);

        const { unmount } = await render(
            <PaymentStatusAnimation
                source={mockSource}
                FallbackIcon={FallbackIcon}
                loop={true}
            />
        );

        expect(listener).toBeDefined();

        await act(async () => {
            listener?.(false);
        });

        await waitFor(() => {
            expect(mockPlay).toHaveBeenCalledTimes(1);
        });

        await act(async () => {
            resolveInitial(true);
            await initialPromise;
        });

        expect(ofType('LottieView')).toHaveLength(1);
        expect(ofType('FallbackSvg')).toHaveLength(0);

        await unmount();
        expect(remove).toHaveBeenCalledTimes(1);
    });

    it('ignores a stale initial reduce-motion=false lookup after reduceMotionChanged(true)', async () => {
        let resolveInitial!: (value: boolean) => void;
        const initialPromise = new Promise<boolean>((resolve) => {
            resolveInitial = resolve;
        });
        let listener: ((enabled: boolean) => void) | undefined;

        jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(
            initialPromise
        );
        jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
            event: string,
            handler: (enabled: boolean) => void
        ) => {
            if (event === 'reduceMotionChanged') {
                listener = handler;
            }
            return { remove: jest.fn() };
        }) as any);

        await render(
            <PaymentStatusAnimation
                source={mockSource}
                FallbackIcon={FallbackIcon}
                loop={false}
                size={120}
            />
        );

        await act(async () => {
            listener?.(true);
        });

        expect(ofType('FallbackSvg')).toHaveLength(1);
        expect(ofType('LottieView')).toHaveLength(0);

        await act(async () => {
            resolveInitial(false);
            await initialPromise;
        });

        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });

        expect(ofType('FallbackSvg')).toHaveLength(1);
        expect(ofType('LottieView')).toHaveLength(0);
        expect(mockPlay).not.toHaveBeenCalled();
    });

    it('ignores a rejected initial lookup after reduceMotionChanged(true)', async () => {
        let rejectInitial!: (reason?: unknown) => void;
        const initialPromise = new Promise<boolean>((_, reject) => {
            rejectInitial = reject;
        });
        let listener: ((enabled: boolean) => void) | undefined;

        jest.spyOn(AccessibilityInfo, 'isReduceMotionEnabled').mockReturnValue(
            initialPromise
        );
        jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
            event: string,
            handler: (enabled: boolean) => void
        ) => {
            if (event === 'reduceMotionChanged') {
                listener = handler;
            }
            return { remove: jest.fn() };
        }) as any);

        await render(
            <PaymentStatusAnimation
                source={mockSource}
                FallbackIcon={FallbackIcon}
                loop={false}
            />
        );

        await act(async () => {
            listener?.(true);
        });

        await act(async () => {
            rejectInitial(new Error('lookup failed'));
            await initialPromise.catch(() => undefined);
        });

        await act(async () => {
            await new Promise((resolve) => setTimeout(resolve, 10));
        });

        expect(ofType('FallbackSvg')).toHaveLength(1);
        expect(mockPlay).not.toHaveBeenCalled();
    });

    it('uses 40% of window width on tall portrait viewports', async () => {
        jest.spyOn(Dimensions, 'get').mockReturnValue({
            width: 412,
            height: 915,
            scale: 2.625,
            fontScale: 1
        });
        jest.spyOn(
            AccessibilityInfo,
            'isReduceMotionEnabled'
        ).mockResolvedValue(false);

        await render(
            <PaymentStatusAnimation
                source={mockSource}
                FallbackIcon={FallbackIcon}
                loop={false}
            />
        );

        await waitFor(() => {
            expect(mockPlay).toHaveBeenCalledTimes(1);
        });
        const expected = 412 * 0.4;
        expect(ofType('LottieView')[0].props.style).toEqual({
            width: expected,
            height: expected
        });
    });

    it('caps default size at 20% of window height on landscape viewports', async () => {
        jest.spyOn(Dimensions, 'get').mockReturnValue({
            width: 844,
            height: 390,
            scale: 3,
            fontScale: 1
        });
        jest.spyOn(
            AccessibilityInfo,
            'isReduceMotionEnabled'
        ).mockResolvedValue(true);

        await render(
            <PaymentStatusAnimation
                source={mockSource}
                FallbackIcon={FallbackIcon}
                loop={false}
            />
        );

        await waitFor(() => {
            expect(ofType('FallbackSvg')).toHaveLength(1);
        });
        const expected = 390 * 0.2;
        expect(ofType('FallbackSvg')[0].props).toMatchObject({
            width: expected,
            height: expected
        });
    });

    it('plays after Lottie mounts when reduce motion turns off with a delayed commit', async () => {
        jest.useFakeTimers();
        let listener: ((enabled: boolean) => void) | undefined;

        jest.spyOn(
            AccessibilityInfo,
            'isReduceMotionEnabled'
        ).mockResolvedValue(true);
        jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
            event: string,
            handler: (enabled: boolean) => void
        ) => {
            if (event === 'reduceMotionChanged') {
                listener = handler;
            }
            return { remove: jest.fn() };
        }) as any);

        await render(
            <PaymentStatusAnimation
                source={mockSource}
                FallbackIcon={FallbackIcon}
                loop={false}
            />
        );

        expect(ofType('FallbackSvg')).toHaveLength(1);
        expect(ofType('LottieView')).toHaveLength(0);
        expect(mockPlay).not.toHaveBeenCalled();

        // Advance timers before act commits setReduceMotion(false) so any
        // timer scheduled synchronously in the listener fires while the
        // Lottie ref is still null.
        await act(async () => {
            listener?.(false);
            jest.advanceTimersByTime(5);
        });

        await act(async () => {
            jest.advanceTimersByTime(5);
        });

        expect(ofType('LottieView')).toHaveLength(1);
        expect(ofType('FallbackSvg')).toHaveLength(0);
        expect(mockPlay).toHaveBeenCalledTimes(1);
    });

    it('updates Lottie and fallback sizes on window resize without replaying', async () => {
        const originalWindow = Dimensions.get('window');
        const originalScreen = Dimensions.get('screen');
        let listener: ((enabled: boolean) => void) | undefined;

        jest.spyOn(
            AccessibilityInfo,
            'isReduceMotionEnabled'
        ).mockResolvedValue(false);
        jest.spyOn(AccessibilityInfo, 'addEventListener').mockImplementation(((
            event: string,
            handler: (enabled: boolean) => void
        ) => {
            if (event === 'reduceMotionChanged') {
                listener = handler;
            }
            return { remove: jest.fn() };
        }) as any);

        let unmount: (() => Promise<void>) | undefined;
        try {
            const portrait = {
                width: 768,
                height: 1024,
                scale: 2,
                fontScale: 1
            };
            const landscape = {
                width: 1024,
                height: 768,
                scale: 2,
                fontScale: 1
            };
            const portraitExpected = 1024 * 0.2;
            const landscapeExpected = 768 * 0.2;

            Dimensions.set({ window: portrait, screen: portrait });

            ({ unmount } = await render(
                <PaymentStatusAnimation
                    source={mockSource}
                    FallbackIcon={FallbackIcon}
                    loop={false}
                />
            ));

            await waitFor(() => {
                expect(mockPlay).toHaveBeenCalledTimes(1);
            });
            expect(ofType('LottieView')[0].props.style).toEqual({
                width: portraitExpected,
                height: portraitExpected
            });

            await act(async () => {
                Dimensions.set({ window: landscape, screen: landscape });
            });

            expect(ofType('LottieView')[0].props.style).toEqual({
                width: landscapeExpected,
                height: landscapeExpected
            });
            expect(mockPlay).toHaveBeenCalledTimes(1);

            await act(async () => {
                listener?.(true);
            });

            expect(ofType('FallbackSvg')[0].props).toMatchObject({
                width: landscapeExpected,
                height: landscapeExpected
            });

            await act(async () => {
                Dimensions.set({ window: portrait, screen: portrait });
            });

            expect(ofType('FallbackSvg')[0].props).toMatchObject({
                width: portraitExpected,
                height: portraitExpected
            });
        } finally {
            await unmount?.();
            Dimensions.set({
                window: originalWindow,
                screen: originalScreen
            });
        }
    });
});
