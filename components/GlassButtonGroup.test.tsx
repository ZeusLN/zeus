import React from 'react';
import { Animated, Platform, StyleSheet } from 'react-native';
import { observable, runInAction } from 'mobx';
import { act, fireEvent, render } from '@testing-library/react-native';

// mobx-react's main entry asks react-dom for unstable_batchedUpdates
jest.mock(
    'react-dom',
    () => ({
        unstable_batchedUpdates: (update: () => void) => update()
    }),
    { virtual: true }
);

jest.mock('@rneui/themed', () => {
    const ReactLib = require('react');
    return {
        ButtonGroup: (props: any) =>
            ReactLib.createElement('ButtonGroup', props)
    };
});

const mockLiquidGlass = { isLiquidGlassSupported: true };
jest.mock('@callstack/liquid-glass', () => {
    const ReactLib = require('react');
    return {
        get isLiquidGlassSupported() {
            return mockLiquidGlass.isLiquidGlassSupported;
        },
        LiquidGlassView: ({ children, ...props }: any) =>
            ReactLib.createElement('LiquidGlassView', props, children)
    };
});

const mockSettingsStore = observable<{ settings: any }>({
    settings: { display: { liquidGlass: true } }
});

jest.mock('../stores/Stores', () => ({
    get settingsStore() {
        return mockSettingsStore;
    }
}));

jest.mock('../utils/ThemeUtils', () => ({
    isLightTheme: () => false,
    themeColor: (key: string) => `theme-${key}`
}));

import GlassButtonGroup, {
    getGlassCapsuleInset,
    getGlassSelectedButtonStyle
} from './GlassButtonGroup';

describe('getGlassCapsuleInset', () => {
    it('uses 3pt inset for standard bars and 4pt for tall bars', () => {
        expect(getGlassCapsuleInset(30)).toBe(3);
        expect(getGlassCapsuleInset(40)).toBe(3);
        expect(getGlassCapsuleInset(64)).toBe(4);
    });
});

describe('getGlassSelectedButtonStyle', () => {
    it('keeps a background color the caller passed', () => {
        expect(
            getGlassSelectedButtonStyle(
                { backgroundColor: 'white', borderRadius: 12 },
                20
            )
        ).toEqual({ backgroundColor: 'white', borderRadius: 20 });
    });

    it('falls back to the theme highlight without a caller color', () => {
        expect(getGlassSelectedButtonStyle({ borderRadius: 12 }, 20)).toEqual({
            backgroundColor: 'theme-highlight',
            borderRadius: 20
        });
    });

    it('falls back to the theme highlight without a selected style', () => {
        expect(getGlassSelectedButtonStyle(undefined, 18)).toEqual({
            backgroundColor: 'theme-highlight',
            borderRadius: 18
        });
    });

    it('flattens style arrays and keeps other properties', () => {
        expect(
            getGlassSelectedButtonStyle(
                [{ backgroundColor: 'red', opacity: 0.5 }, { margin: 2 }],
                20
            )
        ).toEqual({
            backgroundColor: 'red',
            opacity: 0.5,
            margin: 2,
            borderRadius: 20
        });
    });
});

describe('GlassButtonGroup', () => {
    const originalOS = Platform.OS;

    beforeEach(() => {
        (Platform.OS as any) = 'ios';
        mockLiquidGlass.isLiquidGlassSupported = true;
        runInAction(() => {
            mockSettingsStore.settings = { display: { liquidGlass: true } };
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    afterAll(() => {
        (Platform.OS as any) = originalOS;
    });

    const findByType = (
        tree: Awaited<ReturnType<typeof render>>,
        type: string
    ) => tree.container.queryAll((node: any) => node.type === type);

    const triggerTrackLayout = async (
        tree: Awaited<ReturnType<typeof render>>,
        width: number,
        height = 40
    ) => {
        const track = tree.getByTestId('glass-button-group-track');
        await fireEvent(track, 'layout', {
            nativeEvent: { layout: { x: 0, y: 0, width, height } }
        });
    };

    it('reacts to toggling display.liquidGlass off and back on without a parent re-render', async () => {
        let parentRenders = 0;
        const StaticParent = React.memo(() => {
            parentRenders += 1;
            return (
                <GlassButtonGroup buttons={['One', 'Two']} selectedIndex={0} />
            );
        });

        const tree = await render(<StaticParent />);
        expect(parentRenders).toBe(1);
        expect(findByType(tree, 'LiquidGlassView')).toHaveLength(1);

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: false }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect(findByType(tree, 'LiquidGlassView')).toHaveLength(0);
        expect((tree.toJSON() as any).type).toBe('ButtonGroup');

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: true }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect(findByType(tree, 'LiquidGlassView')).toHaveLength(1);
    });

    it('renders a solid secondary backing behind LiquidGlassView and preserves default margins', async () => {
        const tree = await render(
            <GlassButtonGroup buttons={['One', 'Two']} selectedIndex={0} />
        );

        const track = tree.getByTestId('glass-button-group-track');
        const trackStyle = StyleSheet.flatten(track.props.style);
        expect(trackStyle.backgroundColor).toBe('theme-secondary');
        expect(trackStyle.marginHorizontal).toBe(10);
        expect(trackStyle.marginVertical).toBe(5);
        expect(trackStyle.borderRadius).toBe(20);

        const glassView = findByType(tree, 'LiquidGlassView')[0];
        expect(glassView.props.pointerEvents).toBe('none');
        expect(StyleSheet.flatten(glassView.props.style)).toMatchObject({
            position: 'absolute',
            top: 0,
            right: 0,
            bottom: 0,
            left: 0,
            borderRadius: 20
        });

        await tree.rerender(
            <GlassButtonGroup
                buttons={['One', 'Two']}
                selectedIndex={0}
                containerStyle={{ height: 64, marginHorizontal: 21 }}
            />
        );
        const updatedStyle = StyleSheet.flatten(
            tree.getByTestId('glass-button-group-track').props.style
        );
        expect(updatedStyle.marginHorizontal).toBe(21);
        expect(updatedStyle.borderRadius).toBe(32);
    });

    it('slides the inset capsule on selectedIndex changes after layout and clears the button fill', async () => {
        const timingSpy = jest.spyOn(Animated, 'timing');
        const tree = await render(
            <GlassButtonGroup
                buttons={['One', 'Two', 'Three']}
                selectedIndex={0}
                selectedButtonStyle={{
                    backgroundColor: 'white',
                    alignItems: 'center'
                }}
            />
        );

        // Before layout, the static button style paints the inset selection so frame 0 isn't blank
        expect(tree.queryByTestId('glass-button-group-capsule')).toBeNull();
        expect(
            findByType(tree, 'ButtonGroup')[0].props.selectedButtonStyle
        ).toEqual({
            backgroundColor: 'white',
            alignItems: 'center',
            borderRadius: 17,
            margin: 3
        });

        await triggerTrackLayout(tree, 300);

        const capsule = tree.getByTestId('glass-button-group-capsule');
        const capsuleStyle = StyleSheet.flatten(capsule.props.style);
        expect(capsuleStyle.width).toBe(94);
        expect(capsuleStyle.top).toBe(3);
        expect(capsuleStyle.bottom).toBe(3);
        expect(capsuleStyle.left).toBe(3);
        expect(capsuleStyle.backgroundColor).toBe('white');
        expect(capsuleStyle.borderRadius).toBe(17);
        expect(
            findByType(tree, 'ButtonGroup')[0].props.selectedButtonStyle
        ).toEqual({
            backgroundColor: 'transparent',
            alignItems: 'center',
            borderRadius: 17
        });
        expect(timingSpy).not.toHaveBeenCalled();

        await tree.rerender(
            <GlassButtonGroup
                buttons={['One', 'Two', 'Three']}
                selectedIndex={2}
                selectedButtonStyle={{
                    backgroundColor: 'white',
                    alignItems: 'center'
                }}
            />
        );

        expect(timingSpy).toHaveBeenCalledTimes(1);
        expect(timingSpy.mock.calls[0][1]).toMatchObject({
            toValue: 2,
            duration: 200,
            useNativeDriver: true
        });
    });

    it('hides the capsule for out-of-range selectedIndex and snaps when a selection appears', async () => {
        const timingSpy = jest.spyOn(Animated, 'timing');
        const tree = await render(
            <GlassButtonGroup
                buttons={['One', 'Two', 'Three']}
                selectedIndex={-1}
            />
        );
        await triggerTrackLayout(tree, 300);

        expect(tree.queryByTestId('glass-button-group-capsule')).toBeNull();

        await tree.rerender(
            <GlassButtonGroup
                buttons={['One', 'Two', 'Three']}
                selectedIndex={2}
            />
        );

        expect(tree.getByTestId('glass-button-group-capsule')).toBeTruthy();
        expect(timingSpy).not.toHaveBeenCalled();

        // Out-of-bounds index (used by expiration presets when custom is active)
        await tree.rerender(
            <GlassButtonGroup
                buttons={['One', 'Two', 'Three']}
                selectedIndex={5}
            />
        );
        expect(tree.queryByTestId('glass-button-group-capsule')).toBeNull();
    });

    it('keeps static selectedButtonStyle for vertical or multi-select groups', async () => {
        const tree = await render(
            <GlassButtonGroup
                buttons={['One', 'Two']}
                selectedIndex={0}
                selectMultiple
            />
        );
        await triggerTrackLayout(tree, 200);

        expect(tree.queryByTestId('glass-button-group-capsule')).toBeNull();
        expect(
            findByType(tree, 'ButtonGroup')[0].props.selectedButtonStyle
                .backgroundColor
        ).toBe('theme-highlight');
    });
});
