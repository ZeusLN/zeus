import React from 'react';
import { Animated, StyleSheet, Text } from 'react-native';
import { fireEvent, render } from '@testing-library/react-native';

// mobx-react's main entry asks react-dom for unstable_batchedUpdates
jest.mock(
    'react-dom',
    () => ({
        unstable_batchedUpdates: (update: () => void) => update()
    }),
    { virtual: true }
);

jest.mock('@callstack/liquid-glass', () => {
    const ReactLib = require('react');
    return {
        LiquidGlassView: ({ children, ...props }: any) =>
            ReactLib.createElement('LiquidGlassView', props, children)
    };
});

jest.mock('../../utils/LiquidGlassUtils', () => ({
    getLiquidGlassColorScheme: () => 'dark'
}));

jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: (key: string) => `theme-${key}`
}));

import GlassChannelsTabBar from './GlassChannelsTabBar';

const makeProps = (
    routeNames: string[],
    activeIndex: number,
    options?: { preventDefault?: boolean; visible?: boolean }
) => {
    const routes = routeNames.map((name) => ({ key: `${name}-key`, name }));
    const descriptors = Object.fromEntries(
        routes.map((route) => [
            route.key,
            {
                options: {
                    title: route.name.toUpperCase(),
                    tabBarActiveTintColor: 'theme-text',
                    tabBarInactiveTintColor: 'gray',
                    tabBarLabel: ({ color }: { color: string }) => (
                        <Text style={{ color }}>
                            {route.name.toUpperCase()}
                        </Text>
                    )
                }
            }
        ])
    );
    const navigation = {
        emit: jest.fn(() => ({
            defaultPrevented: Boolean(options?.preventDefault)
        })),
        navigate: jest.fn()
    };

    return {
        state: {
            index: activeIndex,
            routes
        },
        descriptors,
        navigation,
        insets: { top: 0, right: 0, bottom: 0, left: 0 },
        visible: options?.visible ?? true
    } as any;
};

describe('GlassChannelsTabBar', () => {
    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('renders a sliding capsule after layout and animates it when the active tab changes', async () => {
        const timingSpy = jest.spyOn(Animated, 'timing');
        const initialProps = makeProps(['open', 'pending', 'closed'], 0);
        const tree = await render(<GlassChannelsTabBar {...initialProps} />);

        expect(tree.queryByTestId('glass-channels-tab-capsule')).toBeNull();

        await fireEvent(tree.getByTestId('glass-channels-tab-bar'), 'layout', {
            nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 50 } }
        });

        const capsule = tree.getByTestId('glass-channels-tab-capsule');
        const capsuleStyle = StyleSheet.flatten(capsule.props.style);
        expect(capsuleStyle.width).toBe(90);
        expect(capsuleStyle.backgroundColor).toBe('theme-secondary');
        expect(timingSpy).not.toHaveBeenCalled();

        await tree.rerender(
            <GlassChannelsTabBar
                {...makeProps(['open', 'pending', 'closed'], 2)}
            />
        );

        expect(timingSpy).toHaveBeenCalledTimes(1);
        expect(timingSpy.mock.calls[0][1]).toMatchObject({
            toValue: 2,
            duration: 200,
            useNativeDriver: true
        });
    });

    it('navigates on pressing an unfocused tab and respects defaultPrevented', async () => {
        const props = makeProps(['open', 'closed'], 0);
        const tree = await render(<GlassChannelsTabBar {...props} />);

        const tabs = tree.getAllByRole('tab');
        expect(tabs).toHaveLength(2);
        expect(tabs[0].props.accessibilityState).toEqual({ selected: true });
        expect(tabs[1].props.accessibilityState).toEqual({ selected: false });

        await fireEvent.press(tabs[0]);
        expect(props.navigation.emit).toHaveBeenCalledWith({
            type: 'tabPress',
            target: 'open-key',
            canPreventDefault: true
        });
        expect(props.navigation.navigate).not.toHaveBeenCalled();

        await fireEvent.press(tabs[1]);
        expect(props.navigation.navigate).toHaveBeenCalledWith(
            'closed',
            undefined
        );

        const preventedProps = makeProps(['open', 'closed'], 0, {
            preventDefault: true
        });
        await tree.rerender(<GlassChannelsTabBar {...preventedProps} />);
        await fireEvent.press(tree.getAllByRole('tab')[1]);
        expect(preventedProps.navigation.navigate).not.toHaveBeenCalled();
    });

    it('unmounts LiquidGlassView while hidden and remounts it when visible returns', async () => {
        const countGlassViews = (tree: Awaited<ReturnType<typeof render>>) =>
            tree.container.queryAll(
                (node: any) => node.type === 'LiquidGlassView'
            ).length;

        const props = makeProps(['open', 'pending', 'closed'], 0, {
            visible: true
        });
        const tree = await render(<GlassChannelsTabBar {...props} />);

        expect(countGlassViews(tree)).toBe(1);

        await tree.rerender(
            <GlassChannelsTabBar
                {...makeProps(['open', 'pending', 'closed'], 0, {
                    visible: false
                })}
            />
        );
        expect(countGlassViews(tree)).toBe(0);

        await tree.rerender(
            <GlassChannelsTabBar
                {...makeProps(['open', 'pending', 'closed'], 0, {
                    visible: true
                })}
            />
        );
        expect(countGlassViews(tree)).toBe(1);
    });
});
