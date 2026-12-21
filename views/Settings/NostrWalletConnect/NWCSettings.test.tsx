import React from 'react';
import { act, render, screen } from '@testing-library/react-native';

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
    isAvailable: jest.fn(() => false),
    getStatus: jest.fn(async () => ({ isActive: true, playerPlaying: true })),
    setTrack: jest.fn(),
    setTrackPreference: jest.fn(),
    setMuted: jest.fn()
}));

import IOSAudioKeepAliveUtils from '../../../utils/IOSAudioKeepAliveUtils';
import NWCSettings from './NWCSettings';

const renderWithSettings = async (
    settings: any,
    ref?: React.Ref<NWCSettings>,
    liveSession = false
) => {
    const NostrWalletConnectStore = {
        iosAudioKeepAliveActive: liveSession,
        loadLud16Enabled: jest.fn(() => Promise.resolve()),
        persistentNWCServiceEnabled: false,
        lud16Enabled: true
    };
    await render(
        <NWCSettings
            ref={ref}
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

it('saves a different track chosen during a live NWC preview without switching playback', async () => {
    const ref = React.createRef<NWCSettings>();
    await renderWithSettings({}, ref, true);
    await act(async () => ref.current!.togglePreview(1));
    expect(IOSAudioKeepAliveUtils.setTrack).toHaveBeenCalledWith(1);
    await act(async () => ref.current!.selectTrack(2));
    expect(IOSAudioKeepAliveUtils.setMuted).toHaveBeenLastCalledWith(true);
    expect(IOSAudioKeepAliveUtils.setTrackPreference).toHaveBeenCalledWith(2);
    expect(IOSAudioKeepAliveUtils.setTrack).toHaveBeenCalledTimes(1);
    expect(ref.current!.state.previewingIndex).toBeNull();
});
