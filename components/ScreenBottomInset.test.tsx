import React from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import { observable, runInAction } from 'mobx';
import { act, render } from '@testing-library/react-native';

// mobx-react 6's CommonJS entry imports react-dom (not installed in RN);
// its React Native entry re-exports observer from mobx-react-lite.
jest.mock('mobx-react', () => {
    const { observer } = require('mobx-react-lite');
    return { observer };
});

const mockInsets = { top: 0, right: 0, bottom: 34, left: 0 };
jest.mock('react-native-safe-area-context', () => ({
    useSafeAreaInsets: () => mockInsets
}));

const mockSettingsStore = observable<{ settings: any }>({
    settings: { display: { liquidGlass: true } }
});

jest.mock('../stores/Stores', () => ({
    get settingsStore() {
        return mockSettingsStore;
    }
}));

import ScreenBottomInset from './ScreenBottomInset';

const getPaddingBottom = (tree: Awaited<ReturnType<typeof render>>): number => {
    const root = tree.toJSON() as any;
    return StyleSheet.flatten(root.props.style).paddingBottom;
};

describe('ScreenBottomInset', () => {
    const originalOS = Platform.OS;

    beforeEach(() => {
        (Platform.OS as any) = 'ios';
        mockInsets.bottom = 34;
        runInAction(() => {
            mockSettingsStore.settings = { display: { liquidGlass: true } };
        });
    });

    afterAll(() => {
        (Platform.OS as any) = originalOS;
    });

    it('reacts to toggling display.liquidGlass off and back on for Wallet without a parent re-render', async () => {
        let parentRenders = 0;
        const StaticParent = React.memo(() => {
            parentRenders += 1;
            return (
                <ScreenBottomInset routeName="Wallet">
                    <Text>wallet</Text>
                </ScreenBottomInset>
            );
        });

        const tree = await render(<StaticParent />);
        expect(parentRenders).toBe(1);
        expect(getPaddingBottom(tree)).toBe(0);

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: false }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect(getPaddingBottom(tree)).toBe(34);

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: true }
                };
            });
        });

        expect(parentRenders).toBe(1);
        expect(getPaddingBottom(tree)).toBe(0);
    });

    it('always applies the bottom inset on non-Wallet screens', async () => {
        const tree = await render(
            <ScreenBottomInset routeName="Settings">
                <Text>settings</Text>
            </ScreenBottomInset>
        );
        expect(getPaddingBottom(tree)).toBe(34);

        await act(async () => {
            runInAction(() => {
                mockSettingsStore.settings = {
                    display: { liquidGlass: false }
                };
            });
        });
        expect(getPaddingBottom(tree)).toBe(34);
    });

    it('follows live safe-area inset updates', async () => {
        const tree = await render(
            <ScreenBottomInset routeName="Settings">
                <Text>settings</Text>
            </ScreenBottomInset>
        );
        expect(getPaddingBottom(tree)).toBe(34);

        mockInsets.bottom = 21;
        await tree.rerender(
            <ScreenBottomInset routeName="Settings">
                <Text>settings</Text>
            </ScreenBottomInset>
        );
        expect(getPaddingBottom(tree)).toBe(21);
    });
});
