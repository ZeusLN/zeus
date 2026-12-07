import React from 'react';
import { render, screen } from '@testing-library/react-native';

// mobx-react's main entry needs react-dom; the stores arrive as props here
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Header', () => () => null);
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/Switch', () => () => null);
jest.mock('../../../components/SuccessErrorMessage', () => ({
    ErrorMessage: () => null
}));
jest.mock('@rneui/themed', () => ({ Icon: () => null }));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/BackendUtils', () => ({
    supportsCashuWallet: jest.fn(() => true),
    supportsLightningAddress: jest.fn(() => false)
}));
jest.mock('../../../utils/RestartUtils', () => ({
    restartNeeded: jest.fn()
}));
jest.mock('../../../utils/IOSAudioKeepAliveUtils', () => ({
    isAvailable: jest.fn(() => false)
}));

import NWCSettings from './NWCSettings';

const renderWithSettings = async (settings: any) => {
    const NostrWalletConnectStore = {
        loadLud16Enabled: jest.fn(() => Promise.resolve()),
        persistentNWCServiceEnabled: false,
        lud16Enabled: true
    };
    await render(
        <NWCSettings
            navigation={{} as any}
            SettingsStore={{ settings, settingsUpdateInProgress: false } as any}
            NostrWalletConnectStore={NostrWalletConnectStore as any}
            ModalStore={{} as any}
        />
    );
    return NostrWalletConnectStore;
};

describe('NWCSettings', () => {
    it('renders when settings have no ecash key', async () => {
        const store = await renderWithSettings({});
        expect(store.loadLud16Enabled).toHaveBeenCalled();
        expect(screen.toJSON()).not.toBeNull();
    });
});
