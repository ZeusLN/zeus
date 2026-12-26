jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../stores/SettingsStore', () => ({}));
jest.mock('../../utils/BackendUtils', () => ({
    isLocalWallet: jest.fn(() => false),
    isLNDBased: jest.fn(() => false),
    supportsFlowLSP: jest.fn(() => false),
    supportsLSPS1native: jest.fn(() => false),
    supportsLSPScustomMessage: jest.fn(() => false),
    supportsLSPS1rest: jest.fn(() => false),
    supportsCashuWallet: jest.fn(() => false),
    supportsChannelManagement: jest.fn(() => false),
    supportsAnnouncedChannels: jest.fn(() => false)
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../assets/images/SVG/Block.svg', () => 'BlockIcon');
jest.mock('../../assets/images/SVG/Ecash.svg', () => 'EcashIcon');
jest.mock('../../assets/images/SVG/Caret Right-3.svg', () => 'ForwardIcon');
jest.mock('../../assets/images/SVG/Channels.svg', () => 'ChannelsIcon');
jest.mock('../../assets/images/SVG/Eye On.svg', () => 'PrivacyIcon');
jest.mock('../../assets/images/SVG/Lock.svg', () => 'SecurityIcon');
jest.mock('../../assets/images/SVG/Network.svg', () => 'NetworkingIcon');
jest.mock('../../assets/images/SVG/Bitcoin.svg', () => 'CurrencyIcon');
jest.mock('../../assets/images/SVG/Brush.svg', () => 'BrushIcon');
jest.mock('../../assets/images/SVG/Globe.svg', () => 'LanguageIcon');
jest.mock('../../assets/images/SVG/POS.svg', () => 'POS');
jest.mock('../../assets/images/SVG/Receive.svg', () => 'ReceiveIcon');
jest.mock('../../assets/images/SVG/Send.svg', () => 'SendIcon');
jest.mock('../../assets/images/SVG/Cloud.svg', () => 'CloudIcon');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});

import * as React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import Settings from './Settings';
import BackendUtils from '../../utils/BackendUtils';

const isLNDBased = BackendUtils.isLNDBased as jest.Mock;
const supportsChannelManagement =
    BackendUtils.supportsChannelManagement as jest.Mock;
const supportsAnnouncedChannels =
    BackendUtils.supportsAnnouncedChannels as jest.Mock;

const renderView = async (
    implementation: string,
    { isChannelMigrating = false }: { isChannelMigrating?: boolean } = {}
) => {
    const navigation = {
        addListener: jest.fn(() => jest.fn()),
        navigate: jest.fn()
    };
    const SettingsStore = {
        implementation,
        isChannelMigrating,
        settings: {
            selectedNode: 0,
            nodes: [{ implementation }]
        },
        getSettings: jest.fn()
    };

    await render(
        <Settings
            navigation={navigation as any}
            SettingsStore={SettingsStore as any}
        />
    );
    return navigation;
};

beforeEach(() => {
    jest.clearAllMocks();
    isLNDBased.mockReturnValue(false);
    supportsChannelManagement.mockReturnValue(false);
    supportsAnnouncedChannels.mockReturnValue(false);
});

describe('Settings Channels row', () => {
    it('renders once on CLNRest and navigates to ChannelsSettings', async () => {
        isLNDBased.mockReturnValue(false);
        supportsChannelManagement.mockReturnValue(true);
        supportsAnnouncedChannels.mockReturnValue(true);

        const navigation = await renderView('cln-rest');

        const rows = screen.getAllByText('views.Wallet.Wallet.channels');
        expect(rows).toHaveLength(1);

        await fireEvent.press(rows[0]);
        expect(navigation.navigate).toHaveBeenCalledWith('ChannelsSettings');
    });

    it('renders once on LND', async () => {
        isLNDBased.mockReturnValue(true);
        supportsChannelManagement.mockReturnValue(true);
        supportsAnnouncedChannels.mockReturnValue(true);

        await renderView('lnd');

        expect(
            screen.getAllByText('views.Wallet.Wallet.channels')
        ).toHaveLength(1);
    });

    it('does not render on LDK Node', async () => {
        isLNDBased.mockReturnValue(false);
        supportsChannelManagement.mockReturnValue(true);
        supportsAnnouncedChannels.mockReturnValue(false);

        await renderView('ldk-node');

        expect(
            screen.queryByText('views.Wallet.Wallet.channels')
        ).not.toBeOnTheScreen();
    });

    it('does not render on Nostr Wallet Connect', async () => {
        isLNDBased.mockReturnValue(false);
        supportsChannelManagement.mockReturnValue(false);
        supportsAnnouncedChannels.mockReturnValue(false);

        await renderView('nostr-wallet-connect');

        expect(
            screen.queryByText('views.Wallet.Wallet.channels')
        ).not.toBeOnTheScreen();
    });

    it('does not render while channels are migrating', async () => {
        isLNDBased.mockReturnValue(true);
        supportsChannelManagement.mockReturnValue(true);
        supportsAnnouncedChannels.mockReturnValue(true);

        await renderView('lnd', { isChannelMigrating: true });

        expect(
            screen.queryByText('views.Wallet.Wallet.channels')
        ).not.toBeOnTheScreen();
    });
});
