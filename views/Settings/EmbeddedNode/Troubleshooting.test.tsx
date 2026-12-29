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
jest.mock('../../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Switch', () => 'Switch');
jest.mock('../../../stores/SettingsStore', () => ({}));
jest.mock('../../../utils/LndMobileUtils', () => ({
    deleteNeutrinoFiles: jest.fn()
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/RestartUtils', () => ({ restartNeeded: jest.fn() }));
jest.mock('../../../utils/SleepUtils', () => ({
    sleep: jest.fn(() => Promise.resolve())
}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../../utils/UrlUtils', () => ({
    __esModule: true,
    default: {
        getLocalWalletFaqUrl: jest.fn(() => 'https://docs.zeusln.com/faq'),
        goToUrl: jest.fn()
    }
}));
jest.mock('../../../lndmobile', () => ({
    resetMissionControl: jest.fn()
}));
jest.mock('../../../ldknode/LdkNodeInjection', () => ({
    __esModule: true,
    default: { node: {} }
}));

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import { resetMissionControl } from '../../../lndmobile';
import EmbeddedNodeTroubleshooting from './Troubleshooting';

const RESET_MC = 'views.Settings.EmbeddedNode.resetMissionControl';
const RESET_EGS = 'views.Settings.EmbeddedNode.resetExpressGraphSyncOnStartup';

const renderEmbeddedLnd = async () => {
    const SettingsStore = {
        implementation: 'embedded-lnd',
        embeddedLndNetwork: 'Mainnet',
        lndDir: 'lnd',
        isSqlite: false,
        settings: {
            expressGraphSync: true,
            resetExpressGraphSyncOnStartup: false,
            compactDb: false
        },
        updateSettings: jest.fn()
    };
    return await render(
        <EmbeddedNodeTroubleshooting
            navigation={{} as any}
            SettingsStore={SettingsStore as any}
        />
    );
};

describe('EmbeddedNodeTroubleshooting', () => {
    beforeEach(() => {
        jest.clearAllMocks();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('places Reset payment routing profile before Express Graph reset', async () => {
        await renderEmbeddedLnd();

        const texts = screen.container
            .queryAll((n) => n.type === 'Text')
            .map((n) => n.props.children);
        const mcIndex = texts.indexOf(RESET_MC);
        const egsIndex = texts.indexOf(RESET_EGS);

        expect(mcIndex).toBeGreaterThan(-1);
        expect(egsIndex).toBeGreaterThan(-1);
        expect(mcIndex).toBeLessThan(egsIndex);
    });

    it('shows error feedback when resetMissionControl fails and clears it on success', async () => {
        (resetMissionControl as jest.Mock).mockRejectedValueOnce(
            new Error('router rpc unavailable')
        );
        const { unmount } = await renderEmbeddedLnd();

        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));

        expect(screen.getByText('router rpc unavailable')).toBeOnTheScreen();

        (resetMissionControl as jest.Mock).mockResolvedValueOnce({});
        await fireEvent.press(screen.getByRole('button', { name: RESET_MC }));

        expect(
            screen.queryByText('router rpc unavailable')
        ).not.toBeOnTheScreen();
        expect(
            screen.getByRole('button', { name: 'general.success' })
        ).toBeOnTheScreen();

        await unmount();
    });
});
