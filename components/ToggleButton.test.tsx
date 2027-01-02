import React from 'react';
import { Platform, StyleSheet } from 'react-native';
import { observable, runInAction } from 'mobx';
import { act, render } from '@testing-library/react-native';

// mobx-react's main entry asks react-dom for unstable_batchedUpdates
jest.mock(
    'react-dom',
    () => ({
        unstable_batchedUpdates: (update: () => void) => update()
    }),
    { virtual: true }
);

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

import ToggleButton from './ToggleButton';

const OPTIONS = [
    { key: 'channels', label: 'Channels' },
    { key: 'peers', label: 'Peers' }
];

const getTrack = (tree: Awaited<ReturnType<typeof render>>) => {
    const root = tree.toJSON() as any;
    return root.children[0];
};

describe('ToggleButton', () => {
    const originalOS = Platform.OS;

    beforeEach(() => {
        (Platform.OS as any) = 'ios';
        mockLiquidGlass.isLiquidGlassSupported = true;
        runInAction(() => {
            mockSettingsStore.settings = { display: { liquidGlass: true } };
        });
    });

    afterAll(() => {
        (Platform.OS as any) = originalOS;
    });

    it('reacts to toggling display.liquidGlass off and back on without a parent re-render', async () => {
        let parentRenders = 0;
        const onToggle = jest.fn();
        const StaticParent = React.memo(() => {
            parentRenders += 1;
            return (
                <ToggleButton
                    options={OPTIONS}
                    value="channels"
                    onToggle={onToggle}
                />
            );
        });

        const tree = await render(<StaticParent />);
        expect(parentRenders).toBe(1);
        expect(getTrack(tree).type).toBe('LiquidGlassView');
        expect(
            StyleSheet.flatten(getTrack(tree).props.style).borderRadius
        ).toBe(20);

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: false }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect(getTrack(tree).type).toBe('View');
        expect(
            StyleSheet.flatten(getTrack(tree).props.style).borderRadius
        ).toBe(8);

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: true }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect(getTrack(tree).type).toBe('LiquidGlassView');
        expect(
            StyleSheet.flatten(getTrack(tree).props.style).borderRadius
        ).toBe(20);
    });
});
