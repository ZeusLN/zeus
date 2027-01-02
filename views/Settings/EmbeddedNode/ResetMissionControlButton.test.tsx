jest.mock('../../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable
            role="button"
            onPress={() => {
                void onPress?.();
            }}
            disabled={disabled}
        >
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../../lndmobile', () => ({
    resetMissionControl: jest.fn()
}));

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { resetMissionControl } from '../../../lndmobile';
import ResetMissionControlButton from './ResetMissionControlButton';

const RESET_MC = 'views.Settings.EmbeddedNode.resetMissionControl';

describe('ResetMissionControlButton', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.useRealTimers();
        jest.restoreAllMocks();
    });

    it('reports loading state, shows success for 5s, then resets button label', async () => {
        jest.useFakeTimers();
        const onLoadingChange = jest.fn();
        let resolveReset!: () => void;
        (resetMissionControl as jest.Mock).mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resolveReset = resolve;
                })
        );

        await render(
            <ResetMissionControlButton onLoadingChange={onLoadingChange} />
        );

        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));

        expect(onLoadingChange).toHaveBeenCalledWith(true);
        expect(
            screen.getByRole('button', { name: 'general.loading' })
        ).toBeOnTheScreen();

        await act(async () => {
            resolveReset();
            await Promise.resolve();
        });

        expect(onLoadingChange).toHaveBeenLastCalledWith(false);
        expect(
            screen.getByRole('button', { name: 'general.success' })
        ).toBeOnTheScreen();

        await act(async () => {
            jest.advanceTimersByTime(5000);
        });

        expect(
            screen.getByRole('button', { name: RESET_MC })
        ).toBeOnTheScreen();
    });

    it('shows inline error on failure and ignores late settlement after unmount', async () => {
        let resolveReset!: () => void;
        const onLoadingChange = jest.fn();
        (resetMissionControl as jest.Mock)
            .mockRejectedValueOnce(new Error('rpc unavailable'))
            .mockImplementationOnce(
                () =>
                    new Promise<void>((resolve) => {
                        resolveReset = resolve;
                    })
            );

        const { unmount } = await render(
            <ResetMissionControlButton onLoadingChange={onLoadingChange} />
        );

        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));
        expect(screen.getByText('rpc unavailable')).toBeOnTheScreen();

        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));
        expect(onLoadingChange).toHaveBeenLastCalledWith(true);

        await unmount();

        await act(async () => {
            resolveReset();
            await Promise.resolve();
        });

        expect(onLoadingChange).toHaveBeenLastCalledWith(true);
    });

    it('completes reset and clears loading state under React.StrictMode', async () => {
        jest.useFakeTimers();
        const onLoadingChange = jest.fn();
        let resolveReset!: () => void;
        (resetMissionControl as jest.Mock).mockImplementationOnce(
            () =>
                new Promise<void>((resolve) => {
                    resolveReset = resolve;
                })
        );

        await render(
            <React.StrictMode>
                <ResetMissionControlButton onLoadingChange={onLoadingChange} />
            </React.StrictMode>
        );

        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));
        expect(onLoadingChange).toHaveBeenCalledWith(true);

        await act(async () => {
            resolveReset();
            await Promise.resolve();
        });

        expect(onLoadingChange).toHaveBeenLastCalledWith(false);
        expect(
            screen.getByRole('button', { name: 'general.success' })
        ).toBeOnTheScreen();
    });
});
