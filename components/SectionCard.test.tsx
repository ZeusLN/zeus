let pendingTimingCallbacks: Array<(finished: boolean) => void> = [];
let deferTimingCallbacks = false;
let pendingJsCallbacks: Array<() => void> = [];
let deferRunOnJS = false;
const mockRunOnJS =
    (fn: any) =>
    (...args: any[]) => {
        if (deferRunOnJS) {
            pendingJsCallbacks.push(() => fn(...args));
        } else {
            fn(...args);
        }
    };
let pauseAnimatedReaction = false;
const mockRunAnimatedReaction = (
    prepare: () => any,
    react: (current: any, previous: any) => void,
    prevRef: { current: any }
) => {
    if (pauseAnimatedReaction) return;
    const current = prepare();
    react(current, prevRef.current);
    prevRef.current = current;
};
let holdTimingAt: number | null = null;
const mockWithTiming = jest.fn(
    (
        toValue: number,
        _config?: any,
        callback?: (finished: boolean) => void
    ) => {
        if (callback) {
            if (deferTimingCallbacks) {
                pendingTimingCallbacks.push(callback);
            } else {
                callback(true);
            }
        }
        return holdTimingAt !== null ? holdTimingAt : toValue;
    }
);
jest.mock('react-native-reanimated', () => {
    const React = require('react');
    const { View } = require('react-native');
    const clamp = (value: number, min: number, max: number) =>
        Math.min(Math.max(value, min), max);
    return {
        __esModule: true,
        default: { View },
        Easing: { bezier: () => () => 0 },
        Extrapolation: { CLAMP: 'clamp' },
        interpolate: (value: number, input: number[], output: number[]) => {
            const [inMin, inMax] = input;
            const [outMin, outMax] = output;
            const t = clamp((value - inMin) / (inMax - inMin), 0, 1);
            return outMin + t * (outMax - outMin);
        },
        runOnJS: (fn: any) => mockRunOnJS(fn),
        useSharedValue: (initial: any) =>
            React.useRef({ value: initial }).current,
        useAnimatedReaction: (
            prepare: () => any,
            react: (current: any, previous: any) => void
        ) => {
            const prev = React.useRef(null);
            React.useEffect(() => {
                mockRunAnimatedReaction(prepare, react, prev);
            });
        },
        useAnimatedStyle: (updater: () => any) => updater(),
        withTiming: (
            toValue: number,
            config?: any,
            callback?: (finished: boolean) => void
        ) => mockWithTiming(toValue, config, callback)
    };
});
jest.mock('@rneui/themed', () => {
    const { Pressable } = require('react-native');
    return {
        Icon: ({ onPress, accessibilityLabel }: any) => (
            <Pressable
                role="button"
                onPress={onPress}
                accessibilityLabel={accessibilityLabel}
            />
        )
    };
});
jest.mock('../utils/LocaleUtils');
jest.mock('../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme:${key}`
}));

import * as React from 'react';
import { Text } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import SectionCard from './SectionCard';

describe('SectionCard', () => {
    it('shows the title and children on the secondary color', async () => {
        await render(
            <SectionCard title="Amount">
                <Text>50,000 sats</Text>
            </SectionCard>
        );

        expect(screen.getByText('Amount')).toBeOnTheScreen();
        expect(screen.getByText('50,000 sats')).toBeOnTheScreen();
        expect(screen.getByText('Amount').parent!.parent).toHaveStyle({
            backgroundColor: 'theme:secondary'
        });
        expect(
            screen.queryByRole('button', { name: 'general.info' })
        ).toBeNull();
    });

    it('sets the title in the heavier weight', async () => {
        await render(<SectionCard title="Amount" />);

        expect(screen.getByText('Amount')).toHaveStyle({
            fontFamily: 'Roboto-Medium',
            fontSize: 18,
            color: 'theme:secondaryText'
        });
    });

    it('uses the screen background when nested', async () => {
        await render(<SectionCard title="Output 2" nested />);

        expect(screen.getByText('Output 2').parent!.parent).toHaveStyle({
            backgroundColor: 'theme:background'
        });
        expect(screen.getByText('Output 2')).toHaveStyle({ fontSize: 16 });
    });

    it('opens the info from the info button', async () => {
        const onInfoPress = jest.fn();
        await render(<SectionCard title="Fee" onInfoPress={onInfoPress} />);

        await fireEvent.press(
            screen.getByRole('button', { name: 'general.info' })
        );

        expect(onInfoPress).toHaveBeenCalledTimes(1);
    });

    it('leaves out the header without a title or info button', async () => {
        await render(
            <SectionCard>
                <Text>body</Text>
            </SectionCard>
        );

        expect(screen.getByText('body').parent).toHaveStyle({
            backgroundColor: 'theme:secondary'
        });
    });
});

describe('SectionCard collapsible', () => {
    beforeEach(() => {
        mockWithTiming.mockClear();
        pendingTimingCallbacks = [];
        deferTimingCallbacks = false;
        pendingJsCallbacks = [];
        deferRunOnJS = false;
        pauseAnimatedReaction = false;
        holdTimingAt = null;
    });

    const renderCard = (expanded: boolean, onToggle = jest.fn()) =>
        render(
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={onToggle}
                summary={<Text>Fastest fee 5</Text>}
                onInfoPress={jest.fn()}
            >
                <Text>presets</Text>
            </SectionCard>
        ).then(() => onToggle);

    const animatedSlots = () =>
        screen.container.queryAll(
            (node) => typeof node.props.pointerEvents === 'string'
        );

    const layoutContainers = () =>
        screen.container.queryAll(
            (node) => typeof node.props.onLayout === 'function'
        );

    it('defers mounting children when initially closed', async () => {
        const onChildMount = jest.fn();
        function Child() {
            React.useEffect(() => {
                onChildMount();
            }, []);
            return <Text>presets</Text>;
        }

        await render(
            <SectionCard
                title="Fee"
                expanded={false}
                onToggle={jest.fn()}
                summary={<Text>Fastest fee 5</Text>}
                onInfoPress={jest.fn()}
            >
                <Child />
            </SectionCard>
        );

        expect(screen.getByText('Fastest fee 5')).toBeOnTheScreen();
        expect(
            screen.queryByText('presets', { includeHiddenElements: true })
        ).toBeNull();
        expect(onChildMount).not.toHaveBeenCalled();
        expect(
            screen.getByRole('button', { name: 'Fee' }).props.accessibilityState
                .expanded
        ).toBe(false);
        expect(mockWithTiming).not.toHaveBeenCalled();

        // Only the summary slot is mounted while closed at rest
        expect(animatedSlots()).toHaveLength(1);
        const [summarySlot] = animatedSlots();
        expect(summarySlot.props.pointerEvents).toBe('auto');
        expect(summarySlot.props.accessibilityElementsHidden).toBe(false);
        expect(summarySlot.props.importantForAccessibility).toBe('auto');
    });

    it('shows the children and hides the summary when open', async () => {
        await renderCard(true);

        expect(screen.getByText('presets')).toBeOnTheScreen();
        expect(screen.queryByText('Fastest fee 5')).toBeNull();
        expect(
            screen.getByRole('button', { name: 'Fee' }).props.accessibilityState
                .expanded
        ).toBe(true);
        expect(mockWithTiming).not.toHaveBeenCalled();

        const [summarySlot, bodySlot] = animatedSlots();
        expect(summarySlot.props.pointerEvents).toBe('none');
        expect(summarySlot.props.accessibilityElementsHidden).toBe(true);
        expect(summarySlot.props.importantForAccessibility).toBe(
            'no-hide-descendants'
        );
        expect(bodySlot.props.pointerEvents).toBe('auto');
        expect(bodySlot.props.accessibilityElementsHidden).toBe(false);
        expect(bodySlot.props.importantForAccessibility).toBe('auto');
    });

    it('animates height, opacity, and caret rotation when toggled', async () => {
        const onToggle = jest.fn();
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={onToggle}
                summary={<Text>Fastest fee 5</Text>}
                onInfoPress={jest.fn()}
            >
                <Text>presets</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(false));

        const [summaryInner] = layoutContainers();
        await fireEvent(summaryInner, 'layout', {
            nativeEvent: { layout: { height: 36 } }
        });

        await rerender(ui(false));
        expect(animatedSlots()[0]).toHaveStyle({ height: 36, opacity: 1 });
        expect(mockWithTiming).not.toHaveBeenCalled();

        // Opening mounts the body and waits for its first layout before timing
        await rerender(ui(true));
        expect(mockWithTiming).not.toHaveBeenCalled();

        const [, bodyInner] = layoutContainers();
        await fireEvent(bodyInner, 'layout', {
            nativeEvent: { layout: { height: 140 } }
        });
        // Re-render triggers useAnimatedReaction in the mock after layout
        // Duration = clamp(200, 400, (140 - 36) * 0.5 + 160) = 212
        await rerender(ui(true));
        expect(mockWithTiming).toHaveBeenLastCalledWith(
            1,
            expect.objectContaining({ duration: 212 }),
            undefined
        );
        await rerender(ui(true));
        let [summarySlot, bodySlot] = animatedSlots();
        expect(summarySlot).toHaveStyle({ height: 0, opacity: 0 });
        expect(bodySlot).toHaveStyle({ height: 140, opacity: 1 });

        // Caret rotates to 180deg when open
        const caret = screen.container.queryAll((node) => {
            const flat = Array.isArray(node.props.style)
                ? Object.assign({}, ...node.props.style)
                : node.props.style;
            return Array.isArray(flat?.transform);
        })[0];
        expect(caret).toHaveStyle({ transform: [{ rotate: '180deg' }] });

        // Close: animates back to 0 and unmounts the body once finished
        await rerender(ui(false));
        expect(mockWithTiming).toHaveBeenLastCalledWith(
            0,
            expect.objectContaining({ duration: 212 }),
            expect.any(Function)
        );
        await rerender(ui(false));
        [summarySlot] = animatedSlots();
        expect(summarySlot).toHaveStyle({ height: 36, opacity: 1 });
        expect(
            screen.queryByText('presets', { includeHiddenElements: true })
        ).toBeNull();
        expect(caret).toHaveStyle({ transform: [{ rotate: '0deg' }] });
    });

    it('keeps children mounted during collapse and unmounts only on completion', async () => {
        deferTimingCallbacks = true;
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={jest.fn()}
                summary={<Text>Fastest fee 5</Text>}
            >
                <Text>presets</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(true));
        const [, bodyInner] = layoutContainers();
        await fireEvent(bodyInner, 'layout', {
            nativeEvent: { layout: { height: 140 } }
        });

        // Start closing: body stays mounted while animation is in flight,
        // but is disabled for touches and accessibility
        await rerender(ui(false));
        expect(
            screen.getByText('presets', { includeHiddenElements: true })
        ).toBeTruthy();
        expect(screen.queryByText('presets')).toBeNull();
        const [, bodySlot] = animatedSlots();
        expect(bodySlot.props.pointerEvents).toBe('none');
        expect(bodySlot.props.accessibilityElementsHidden).toBe(true);
        expect(bodySlot.props.importantForAccessibility).toBe(
            'no-hide-descendants'
        );
        expect(pendingTimingCallbacks).toHaveLength(1);

        // Finishing the collapse unmounts the body
        await act(async () => {
            pendingTimingCallbacks.shift()!(true);
        });
        expect(
            screen.queryByText('presets', { includeHiddenElements: true })
        ).toBeNull();
    });

    it('keeps children mounted if reopened before collapse finishes', async () => {
        deferTimingCallbacks = true;
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={jest.fn()}
                summary={<Text>Fastest fee 5</Text>}
            >
                <Text>presets</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(true));
        await fireEvent(layoutContainers()[1], 'layout', {
            nativeEvent: { layout: { height: 140 } }
        });

        await rerender(ui(false));
        const collapseCallback = pendingTimingCallbacks.shift()!;

        // Reopen before collapse completes: interrupted callback gets false
        await rerender(ui(true));
        await act(async () => {
            collapseCallback(false);
        });

        expect(screen.getByText('presets')).toBeOnTheScreen();
        expect(animatedSlots()).toHaveLength(2);
    });

    it('ignores a stale collapse callback queued from an earlier collapse cycle', async () => {
        deferTimingCallbacks = true;
        deferRunOnJS = true;
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={jest.fn()}
                summary={<Text>Fastest fee 5</Text>}
            >
                <Text>presets</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(true));
        await fireEvent(layoutContainers()[1], 'layout', {
            nativeEvent: { layout: { height: 140 } }
        });

        // 1. First collapse finishes on the UI thread and queues its JS cleanup
        await rerender(ui(false));
        const firstCollapse = pendingTimingCallbacks.shift()!;
        await act(async () => {
            firstCollapse(true);
        });
        expect(pendingJsCallbacks).toHaveLength(1);
        const staleCleanup = pendingJsCallbacks.shift()!;

        // 2. Card reopens before that cleanup runs
        await rerender(ui(true));

        // 3. Second collapse starts and is still animating
        await rerender(ui(false));
        expect(pendingTimingCallbacks).toHaveLength(1);
        const secondCollapse = pendingTimingCallbacks.shift()!;

        // 4. Stale cleanup from the first collapse runs while second is in flight
        await act(async () => {
            staleCleanup();
        });
        expect(
            screen.getByText('presets', { includeHiddenElements: true })
        ).toBeTruthy();
        expect(animatedSlots()).toHaveLength(2);

        // Finishing the second collapse unmounts the body cleanly
        await act(async () => {
            secondCollapse(true);
        });
        expect(pendingJsCallbacks).toHaveLength(1);
        await act(async () => {
            pendingJsCallbacks.shift()!();
        });
        expect(
            screen.queryByText('presets', { includeHiddenElements: true })
        ).toBeNull();
    });

    it('still unmounts when reopen and reclose coalesce before the next UI frame', async () => {
        deferRunOnJS = true;
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={jest.fn()}
                summary={<Text>Fastest fee 5</Text>}
            >
                <Text>presets</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(true));
        await fireEvent(layoutContainers()[1], 'layout', {
            nativeEvent: { layout: { height: 140 } }
        });

        // First collapse finishes and queues its JS cleanup
        await rerender(ui(false));
        expect(pendingJsCallbacks).toHaveLength(1);
        const staleCleanup = pendingJsCallbacks.shift()!;

        // Reopen and close again before the UI reaction runs another frame
        pauseAnimatedReaction = true;
        await rerender(ui(true));
        await rerender(ui(false));

        // Stale cleanup is ignored because the transition ID moved on
        await act(async () => {
            staleCleanup();
        });
        expect(
            screen.getByText('presets', { includeHiddenElements: true })
        ).toBeTruthy();

        // Next UI frame observes the newer transition ID while closed and
        // schedules cleanup so the body does not remain mounted.
        pauseAnimatedReaction = false;
        await rerender(ui(false));
        expect(pendingJsCallbacks).toHaveLength(1);
        await act(async () => {
            pendingJsCallbacks.shift()!();
        });
        expect(
            screen.queryByText('presets', { includeHiddenElements: true })
        ).toBeNull();
    });

    it('cancels an opening animation if closed before the first advancing frame', async () => {
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={jest.fn()}
                summary={<Text>Fastest fee 5</Text>}
            >
                <Text>presets</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(false));
        await fireEvent(layoutContainers()[0], 'layout', {
            nativeEvent: { layout: { height: 36 } }
        });

        // Simulate withTiming(1) scheduled while progress.value is still 0
        holdTimingAt = 0;
        await rerender(ui(true));
        await fireEvent(layoutContainers()[1], 'layout', {
            nativeEvent: { layout: { height: 140 } }
        });
        await rerender(ui(true));
        expect(mockWithTiming).toHaveBeenLastCalledWith(
            1,
            expect.objectContaining({ duration: 212 }),
            undefined
        );

        // Closing before progress advances must still schedule withTiming(0)
        // so Reanimated cancels the open animation and unmounts the body.
        holdTimingAt = null;
        await rerender(ui(false));
        expect(mockWithTiming).toHaveBeenLastCalledWith(
            0,
            expect.objectContaining({ duration: 212 }),
            expect.any(Function)
        );
        expect(
            screen.queryByText('presets', { includeHiddenElements: true })
        ).toBeNull();
    });

    it('tracks dynamic body height changes while open without re-animating', async () => {
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Fee"
                expanded={expanded}
                onToggle={jest.fn()}
                summary={<Text>Fastest fee 5</Text>}
            >
                <Text>presets</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(true));
        const [, bodyInner] = layoutContainers();

        await fireEvent(bodyInner, 'layout', {
            nativeEvent: { layout: { height: 140 } }
        });
        await rerender(ui(true));
        expect(animatedSlots()[1]).toHaveStyle({ height: 140, opacity: 1 });

        await fireEvent(bodyInner, 'layout', {
            nativeEvent: { layout: { height: 210 } }
        });
        await rerender(ui(true));
        expect(animatedSlots()[1]).toHaveStyle({ height: 210, opacity: 1 });
        expect(mockWithTiming).not.toHaveBeenCalled();
    });

    it('supports collapsible cards without a summary', async () => {
        const ui = (expanded: boolean) => (
            <SectionCard
                title="Advanced"
                expanded={expanded}
                onToggle={jest.fn()}
            >
                <Text>details</Text>
            </SectionCard>
        );
        const { rerender } = await render(ui(false));

        expect(animatedSlots()).toHaveLength(0);
        expect(
            screen.queryByText('details', { includeHiddenElements: true })
        ).toBeNull();

        await rerender(ui(true));
        await fireEvent(layoutContainers()[0], 'layout', {
            nativeEvent: { layout: { height: 120 } }
        });
        await rerender(ui(true));
        await rerender(ui(true));

        expect(screen.getByText('details')).toBeOnTheScreen();
        expect(animatedSlots()[0]).toHaveStyle({ height: 120, opacity: 1 });
    });

    it('omits the summary slot when summary is falsy', async () => {
        const { rerender } = await render(
            <SectionCard
                title="Fee"
                expanded={false}
                onToggle={jest.fn()}
                summary={false}
            >
                <Text>presets</Text>
            </SectionCard>
        );

        expect(animatedSlots()).toHaveLength(0);
        expect(layoutContainers()).toHaveLength(0);
        expect(
            screen.container.queryAll(
                (node) => node.props.accessibilityHint === 'Fee'
            )
        ).toHaveLength(0);

        await rerender(
            <SectionCard
                title="Fee"
                expanded={false}
                onToggle={jest.fn()}
                summary=""
            >
                <Text>presets</Text>
            </SectionCard>
        );

        expect(animatedSlots()).toHaveLength(0);
        expect(layoutContainers()).toHaveLength(0);
    });

    it('toggles from the title and from the summary', async () => {
        const onToggle = await renderCard(false);

        await fireEvent.press(screen.getByRole('button', { name: 'Fee' }));
        await fireEvent.press(screen.getByText('Fastest fee 5'));

        expect(onToggle).toHaveBeenCalledTimes(2);
    });

    it('keeps the info button separate from the toggle', async () => {
        const onToggle = await renderCard(false);

        await fireEvent.press(
            screen.getByRole('button', { name: 'general.info' })
        );

        expect(onToggle).not.toHaveBeenCalled();
    });

    it('cannot be closed without onToggle', async () => {
        await render(
            <SectionCard title="Amount" expanded={false}>
                <Text>input</Text>
            </SectionCard>
        );

        expect(screen.getByText('input')).toBeOnTheScreen();
        expect(screen.queryByRole('button', { name: 'Amount' })).toBeNull();
    });
});
