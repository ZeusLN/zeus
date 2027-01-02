jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => {
    const { Text, View } = require('react-native');
    const ListItem: any = ({ children }: any) => <View>{children}</View>;
    ListItem.Title = ({ children }: any) => <Text>{children}</Text>;
    return { ListItem };
});
jest.mock('../../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../../components/Header', () => 'Header');
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Switch', () => 'Switch');
jest.mock('../../../stores/SettingsStore', () => ({}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/RestartUtils', () => ({ restartNeeded: jest.fn() }));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../../lndmobile', () => ({
    resetMissionControl: jest.fn()
}));

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { resetMissionControl } from '../../../lndmobile';
import Pathfinding from './Pathfinding';

const RESET_MC = 'views.Settings.EmbeddedNode.resetMissionControl';

describe('Pathfinding', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('shows error feedback when resetMissionControl fails and clears it on success', async () => {
        const SettingsStore = {
            settings: { bimodalPathfinding: false },
            updateSettings: jest.fn()
        };
        (resetMissionControl as jest.Mock).mockRejectedValueOnce(
            new Error('mission control busy')
        );

        const { unmount } = await render(
            <Pathfinding
                navigation={{} as any}
                SettingsStore={SettingsStore as any}
            />
        );

        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));

        expect(screen.getByText('mission control busy')).toBeOnTheScreen();

        (resetMissionControl as jest.Mock).mockResolvedValueOnce({});
        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));

        expect(
            screen.queryByText('mission control busy')
        ).not.toBeOnTheScreen();
        expect(
            screen.getByRole('button', { name: 'general.success' })
        ).toBeOnTheScreen();

        await unmount();
    });
});
