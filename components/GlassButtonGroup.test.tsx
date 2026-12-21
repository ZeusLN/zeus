import React from 'react';
import { Platform } from 'react-native';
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
    getGlassSelectedButtonStyle
} from './GlassButtonGroup';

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

    afterAll(() => {
        (Platform.OS as any) = originalOS;
    });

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
        expect((tree.toJSON() as any).type).toBe('LiquidGlassView');

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: false }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect((tree.toJSON() as any).type).toBe('ButtonGroup');

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: true }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect((tree.toJSON() as any).type).toBe('LiquidGlassView');
    });
});
