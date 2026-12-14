import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react-native';
import NWCAddressSettings from './NWCAddressSettings';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    Icon: 'Icon',
    ListItem: Object.assign(() => null, { Content: 'Content', Title: 'Title' })
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../components/Button', () => 'Button');
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/Text', () => 'Text');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/SuccessErrorMessage', () => ({
    ErrorMessage: ({ message }: { message: string }) => {
        const { Text } = require('react-native');
        return <Text>{message}</Text>;
    }
}));
jest.mock('../../stores/SettingsStore', () => ({}));
jest.mock('../../components/DropdownSetting', () => (props: any) => {
    const { View } = require('react-native');
    return <View {...props} testID="notifications" />;
});
jest.mock('../../components/Switch', () => (props: any) => {
    const { View } = require('react-native');
    return <View {...props} testID="toggle" />;
});
jest.mock('../../utils/BackendUtils', () => ({
    supportsCashuWallet: () => false
}));
jest.mock('./ZeusPayPlusSettings', () => () => null);

const warning = 'views.Settings.LightningAddressSettings.localSaveFailed';
const setup = async () => {
    const update = jest.fn().mockResolvedValue({ success: true });
    const updateSettingsGroup = jest.fn();
    const updatePushCredentials = jest.fn().mockResolvedValue(undefined);
    await render(
        <NWCAddressSettings
            navigation={{} as any}
            SettingsStore={
                {
                    settings: {
                        lightningAddress: {
                            allowComments: false,
                            notifications: 0
                        }
                    },
                    updateSettingsGroup
                } as any
            }
            LightningAddressStore={
                { loading: false, update, updatePushCredentials } as any
            }
        />
    );
    return { update, updateSettingsGroup, updatePushCredentials };
};
const comments = () => screen.getAllByTestId('toggle')[0];

it('restores the previous value when the server rejects the change', async () => {
    const { update, updateSettingsGroup } = await setup();
    update.mockRejectedValueOnce(new Error('offline'));
    await fireEvent(comments(), 'valueChange', true);
    expect(comments().props.value).toBe(false);
    expect(updateSettingsGroup).not.toHaveBeenCalled();
    expect(screen.queryByText(warning)).toBeNull();
});

it.each(['rejection', 'unchanged settings'])(
    'keeps the server value and warns on local %s',
    async (mode) => {
        const { update, updateSettingsGroup } = await setup();
        if (mode === 'rejection')
            updateSettingsGroup.mockRejectedValueOnce(new Error('storage'));
        else
            updateSettingsGroup.mockResolvedValueOnce({
                lightningAddress: { allowComments: false }
            });
        await fireEvent(comments(), 'valueChange', true);
        expect(update).toHaveBeenCalledWith({ allow_comments: true });
        expect(comments().props.value).toBe(true);
        expect(screen.getByText(warning)).toBeOnTheScreen();
        updateSettingsGroup.mockResolvedValueOnce({
            lightningAddress: { allowComments: false }
        });
        await fireEvent(comments(), 'valueChange', false);
        expect(screen.queryByText(warning)).toBeNull();
    }
);

it('keeps the accepted zap receipt setting on local failure', async () => {
    const { update, updateSettingsGroup } = await setup();
    updateSettingsGroup.mockRejectedValueOnce(new Error('storage'));
    await fireEvent(screen.getAllByTestId('toggle')[1], 'valueChange', false);
    expect(update).toHaveBeenCalledWith({ zap_receipts_enabled: false });
    expect(screen.getAllByTestId('toggle')[1].props.value).toBe(false);
    expect(screen.getByText(warning)).toBeOnTheScreen();
});

it('registers push when the server accepted it even if local storage failed', async () => {
    const { updatePushCredentials, updateSettingsGroup } = await setup();
    updateSettingsGroup.mockRejectedValueOnce(new Error('storage'));
    const dropdown = () => screen.getByTestId('notifications');
    await fireEvent(dropdown(), 'valueChange', 1);
    expect(dropdown().props.selectedValue).toBe(1);
    expect(updatePushCredentials).toHaveBeenCalledTimes(1);
    expect(screen.getByText(warning)).toBeOnTheScreen();
});

it('keeps a warning for a different unsaved field after another setting succeeds', async () => {
    const { updateSettingsGroup } = await setup();
    updateSettingsGroup
        .mockRejectedValueOnce(new Error('storage'))
        .mockResolvedValueOnce({
            lightningAddress: { zapReceiptsEnabled: false }
        });
    await fireEvent(comments(), 'valueChange', true);
    await fireEvent(screen.getAllByTestId('toggle')[1], 'valueChange', false);
    expect(updateSettingsGroup).toHaveBeenLastCalledWith('lightningAddress', {
        zapReceiptsEnabled: false
    });
    expect(screen.getByText(warning)).toBeOnTheScreen();
});
