jest.mock('mobx-react', () => ({
    observer: (component: any) => component
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));

const mockSupportsCashuWallet = jest.fn(() => true);
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsCashuWallet: () => mockSupportsCashuWallet()
    }
}));

const mockCollectDiagnostics = jest.fn();
const mockShareDiagnostics = jest.fn();
jest.mock('../../utils/DiagnosticsUtils', () => ({
    collectDiagnostics: (...args: any[]) => mockCollectDiagnostics(...args),
    shareDiagnostics: (...args: any[]) => mockShareDiagnostics(...args)
}));

const mockSettingsStore: any = {
    settings: {
        selectedNode: 0,
        ecash: { enableCashu: true },
        nodes: [{ implementation: 'embedded-lnd' }]
    }
};
jest.mock('../../stores/Stores', () => ({
    get settingsStore() {
        return mockSettingsStore;
    }
}));

jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable accessibilityRole="button" onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../components/Switch', () => {
    const { Switch } = require('react-native');
    return ({ value, onValueChange, disabled }: any) => (
        <Switch
            value={value}
            onValueChange={onValueChange}
            disabled={disabled}
        />
    );
});
jest.mock('@rneui/themed', () => {
    const { Text, View } = require('react-native');
    const ListItem: any = ({ children }: any) => <View>{children}</View>;
    ListItem.Content = ({ children }: any) => <View>{children}</View>;
    ListItem.Title = ({ children }: any) => <Text>{children}</Text>;
    ListItem.Subtitle = ({ children }: any) => <Text>{children}</Text>;
    return {
        Icon: 'Icon',
        ListItem
    };
});

import * as React from 'react';
import { Alert } from 'react-native';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor
} from '@testing-library/react-native';
import Diagnostics from './Diagnostics';

const renderDiagnostics = async () => {
    const navigation = { navigate: jest.fn(), goBack: jest.fn() };
    await render(<Diagnostics navigation={navigation as any} />);
    return navigation;
};

describe('Diagnostics view', () => {
    let alertSpy: jest.SpyInstance;

    beforeEach(() => {
        jest.clearAllMocks();
        alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => {});
        mockSupportsCashuWallet.mockReturnValue(true);
        mockSettingsStore.settings = {
            selectedNode: 0,
            ecash: { enableCashu: true },
            nodes: [{ implementation: 'embedded-lnd' }]
        };
        mockCollectDiagnostics.mockResolvedValue('report');
        mockShareDiagnostics.mockResolvedValue(undefined);
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it('enables LND and CDK logs for embedded-lnd with Cashu enabled and keeps activity off', async () => {
        await renderDiagnostics();

        const switches = screen.getAllByRole('switch');
        // Order: settings, lndLogs, ldkLogs, cdkLogs, activity
        expect(switches).toHaveLength(5);
        expect(switches[0].props.value).toBe(true);
        expect(switches[1].props.value).toBe(true);
        expect(switches[2].props.disabled).toBe(true);
        expect(switches[2].props.value).toBe(false);
        expect(switches[3].props.value).toBe(true);
        expect(switches[4].props.value).toBe(false);
    });

    it('enables only LDK logs for ldk-node when Cashu is disabled', async () => {
        mockSettingsStore.settings = {
            selectedNode: 0,
            ecash: { enableCashu: false },
            nodes: [{ implementation: 'ldk-node' }]
        };

        await renderDiagnostics();

        const switches = screen.getAllByRole('switch');
        expect(switches[1].props.disabled).toBe(true);
        expect(switches[2].props.disabled).toBe(false);
        expect(switches[2].props.value).toBe(true);
        expect(switches[3].props.disabled).toBe(true);
    });

    it('prompts before enabling activity and only turns it on after confirmation', async () => {
        await renderDiagnostics();

        const activitySwitch = screen.getAllByRole('switch')[4];
        await fireEvent(activitySwitch, 'valueChange', true);

        expect(alertSpy).toHaveBeenCalledWith(
            'views.Settings.Diagnostics.activityWarning.title',
            'views.Settings.Diagnostics.activityWarning.message',
            expect.any(Array)
        );
        // Still off until confirmed
        expect(screen.getAllByRole('switch')[4].props.value).toBe(false);

        const buttons = alertSpy.mock.calls[0][2];
        const confirmBtn = buttons.find(
            (b: any) =>
                b.text === 'views.Settings.Diagnostics.activityWarning.enable'
        );
        await act(async () => {
            await confirmBtn.onPress();
        });

        expect(screen.getAllByRole('switch')[4].props.value).toBe(true);
    });

    it('confirms included sections and invokes collectDiagnostics + shareDiagnostics', async () => {
        await renderDiagnostics();

        await fireEvent.press(
            screen.getByText('views.Settings.Diagnostics.emailSupport')
        );

        expect(alertSpy).toHaveBeenCalledWith(
            'views.Settings.Diagnostics.confirm.title',
            expect.stringContaining('views.Settings.Diagnostics.lndLogs'),
            expect.any(Array)
        );

        const buttons = alertSpy.mock.calls[0][2];
        const sendBtn = buttons.find(
            (b: any) => b.text === 'views.Settings.Diagnostics.emailSupport'
        );
        await act(async () => {
            await sendBtn.onPress();
        });

        await waitFor(() => {
            expect(mockCollectDiagnostics).toHaveBeenCalledWith({
                settings: true,
                lndLogs: true,
                ldkLogs: false,
                cdkLogs: true,
                activity: false
            });
            expect(mockShareDiagnostics).toHaveBeenCalledWith('report');
        });
    });

    it('shows an error alert when collecting diagnostics throws', async () => {
        mockCollectDiagnostics.mockRejectedValue(new Error('boom'));
        await renderDiagnostics();

        await fireEvent.press(
            screen.getByText('views.Settings.Diagnostics.emailSupport')
        );
        const sendBtn = alertSpy.mock.calls[0][2][1];
        await act(async () => {
            await sendBtn.onPress();
        });

        await waitFor(() => {
            expect(alertSpy).toHaveBeenCalledWith('general.error', 'boom');
        });
    });

    it('disables logs and activity when no wallet is configured', async () => {
        mockSupportsCashuWallet.mockReturnValue(false);
        mockSettingsStore.settings = { nodes: [] };

        await renderDiagnostics();

        const switches = screen.getAllByRole('switch');
        // settings stays available; logs + activity are disabled
        expect(switches[0].props.disabled).toBe(false);
        expect(switches[1].props.disabled).toBe(true);
        expect(switches[2].props.disabled).toBe(true);
        expect(switches[3].props.disabled).toBe(true);
        expect(switches[4].props.disabled).toBe(true);
    });

    it('skips shareDiagnostics if unmounted while collecting diagnostics', async () => {
        let resolveCollect: ((value: string) => void) | undefined;
        mockCollectDiagnostics.mockReturnValue(
            new Promise<string>((resolve) => {
                resolveCollect = resolve;
            })
        );

        const navigation = { navigate: jest.fn(), goBack: jest.fn() };
        const rendered = await render(
            <Diagnostics navigation={navigation as any} />
        );

        await fireEvent.press(
            screen.getByText('views.Settings.Diagnostics.emailSupport')
        );
        const sendBtn = alertSpy.mock.calls[0][2][1];
        let sendPromise: Promise<void> | undefined;
        await act(async () => {
            sendPromise = sendBtn.onPress();
        });

        await rendered.unmount();
        await act(async () => {
            resolveCollect?.('late report');
            await sendPromise;
        });

        expect(mockShareDiagnostics).not.toHaveBeenCalled();
    });
});
