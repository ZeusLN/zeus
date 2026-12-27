// Stands in for React Native's C++ Animated backend, which Jest lacks:
// operations run on the next UI frame, and the end result of an animation,
// stopped or finished, reaches JS later as { finished: true, value }
jest.mock('react-native/Libraries/Animated/NativeAnimatedModule', () => {
    const FRAME_MS = 1000 / 60;
    const values = new Map<number, number>();
    const animations = new Map<number, any>();
    let operations: Array<() => void> = [];
    let ticking = false;

    const end = (id: number) => {
        const animation = animations.get(id);
        if (!animation) return;
        animations.delete(id);
        const value = values.get(animation.tag);
        setTimeout(() => animation.onEnd({ finished: true, value }), 0);
    };
    const tick = () => {
        const batch = operations;
        operations = [];
        batch.forEach((operation) => operation());
        animations.forEach((animation, id) => {
            const { tag, from, config } = animation;
            const progress = config.frames[animation.frame++];
            values.set(tag, from + progress * (config.toValue - from));
            if (animation.frame === config.frames.length) end(id);
        });
        ticking = animations.size > 0 || operations.length > 0;
        if (ticking) setTimeout(tick, FRAME_MS);
    };
    const onUiThread =
        (operation: (...args: any[]) => void) =>
        (...args: any[]) => {
            operations.push(() => operation(...args));
            if (!ticking) {
                ticking = true;
                setTimeout(tick, FRAME_MS);
            }
        };

    const module: Record<string, any> = {
        createAnimatedNode: onUiThread((tag, config) => {
            if (config.type === 'value') values.set(tag, config.value);
        }),
        startAnimatingNode: jest.fn(
            onUiThread((id, tag, config, onEnd) =>
                animations.set(id, {
                    tag,
                    config,
                    onEnd,
                    from: values.get(tag),
                    frame: 0
                })
            )
        ),
        stopAnimation: onUiThread(end),
        setAnimatedNodeValue: onUiThread((tag, value) => {
            animations.forEach((animation, id) => {
                if (animation.tag === tag) end(id);
            });
            values.set(tag, value);
        })
    };
    [
        'startOperationBatch',
        'finishOperationBatch',
        'connectAnimatedNodes',
        'disconnectAnimatedNodes',
        'connectAnimatedNodeToView',
        'disconnectAnimatedNodeFromView',
        'restoreDefaultValues',
        'dropAnimatedNode',
        'getValue',
        'addListener',
        'removeListeners'
    ].forEach((name) => (module[name] = () => {}));
    module.reset = () => {
        values.clear();
        animations.clear();
        operations = [];
        ticking = false;
    };

    return { __esModule: true, default: module };
});

import * as React from 'react';
import { StyleSheet } from 'react-native';
import { act, render, screen } from '@testing-library/react-native';

import AnimatedDigit from './AnimatedDigit';

const { default: NativeAnimatedModule } = jest.requireMock(
    'react-native/Libraries/Animated/NativeAnimatedModule'
);

const digit = (props: Record<string, any> = {}) => (
    <AnimatedDigit value="2" color="white" lineHeight={80} {...props} />
);

const drawn = () => {
    const wrapper: any = screen.container.children[0];
    const { opacity, transform } = StyleSheet.flatten(wrapper.props.style);
    return { opacity, translateY: transform[0].translateY };
};

const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));

const SETTLED = { opacity: 1, translateY: 0 };

beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    NativeAnimatedModule.reset();
});
afterEach(() => jest.useRealTimers());

describe('AnimatedDigit', () => {
    it('starts hidden and settles in place', async () => {
        await render(digit());
        expect(drawn()).toEqual({ opacity: 0, translateY: 10 });

        await advance(1000);

        expect(drawn()).toEqual(SETTLED);
    });

    it.each([0, 20, 60, 100, 150])(
        'settles when the line height changes %p ms into the animation',
        async (elapsed) => {
            const view = await render(digit());
            await advance(elapsed);
            await view.rerender(digit({ lineHeight: 70 }));
            await advance(1000);
            await view.rerender(digit({ lineHeight: 70 }));

            expect(drawn()).toEqual(SETTLED);
        }
    );

    it('settles when every key press changes the line height', async () => {
        const view = await render(digit());
        for (let lineHeight = 79; lineHeight > 60; lineHeight--) {
            await view.rerender(digit({ lineHeight }));
            await advance(30);
        }
        await advance(1000);

        expect(drawn()).toEqual(SETTLED);
    });

    it('keeps animating through a re-render instead of jumping', async () => {
        const view = await render(digit());
        await advance(90);
        await view.rerender(digit({ lineHeight: 70 }));

        const { opacity } = drawn();
        expect(opacity).toBeGreaterThan(0);
        expect(opacity).toBeLessThan(1);
    });

    it('never gives the digit to the native driver', async () => {
        await render(digit());
        await render(digit({ variant: 'exit' }));
        await advance(1000);

        expect(NativeAnimatedModule.startAnimatingNode).not.toHaveBeenCalled();
    });

    it('hides an exiting digit and reports it once', async () => {
        const onExitComplete = jest.fn();
        const view = await render(digit({ variant: 'exit', onExitComplete }));
        expect(drawn()).toEqual(SETTLED);

        await advance(60);
        await view.rerender(
            digit({ variant: 'exit', onExitComplete, lineHeight: 70 })
        );
        await advance(1000);

        expect(drawn()).toEqual({ opacity: 0, translateY: 10 });
        expect(onExitComplete).toHaveBeenCalledTimes(1);
    });

    it('reports an exit to the latest callback', async () => {
        const first = jest.fn();
        const latest = jest.fn();
        const view = await render(
            digit({ variant: 'exit', onExitComplete: first })
        );
        await advance(60);
        await view.rerender(digit({ variant: 'exit', onExitComplete: latest }));
        await advance(1000);

        expect(first).not.toHaveBeenCalled();
        expect(latest).toHaveBeenCalledTimes(1);
    });

    it('follows a variant that changes mid-animation', async () => {
        const onExitComplete = jest.fn();
        const view = await render(digit({ onExitComplete }));
        await advance(60);
        await view.rerender(digit({ variant: 'exit', onExitComplete }));
        await advance(1000);

        expect(drawn()).toEqual({ opacity: 0, translateY: 10 });
        expect(onExitComplete).toHaveBeenCalledTimes(1);

        await view.rerender(digit({ onExitComplete }));
        await advance(1000);

        expect(drawn()).toEqual(SETTLED);
        expect(onExitComplete).toHaveBeenCalledTimes(1);
    });

    it('does not report an exiting digit that is unmounted early', async () => {
        const onExitComplete = jest.fn();
        const view = await render(digit({ variant: 'exit', onExitComplete }));
        await advance(60);
        await view.unmount();
        await advance(1000);

        expect(onExitComplete).not.toHaveBeenCalled();
    });
});
