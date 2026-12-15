import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import NWCAddressSettings from './NWCAddressSettings';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    Icon: 'Icon',
    ListItem: Object.assign(
        (props: any) => {
            const { View } = require('react-native');
            return <View {...props} children={null} testID="navItem" />;
        },
        { Content: 'Content', Title: 'Title' }
    )
}));
jest.mock('../../utils/LocaleUtils');
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000' }));
jest.mock('../../components/Button', () => (props: any) => {
    const { View } = require('react-native');
    return <View {...props} testID="deleteButton" />;
});
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/Text', () => 'Text');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../components/SuccessErrorMessage', () => {
    const message = ({ message }: { message: string }) => {
        const { Text } = require('react-native');
        return <Text>{message}</Text>;
    };
    return { ErrorMessage: message, WarningMessage: message };
});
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
    supportsCashuWallet: () => true
}));
jest.mock('./ZeusPayPlusSettings', () => () => null);

const warning = /views.Settings.LightningAddressSettings.localSaveFailed/;
const labels = 'views.Settings.LightningAddressSettings';

// Like SettingsStore: a successful group update changes what is stored
const createSettingsStore = () => {
    const store: any = {
        settings: {
            ecash: { enableCashu: true },
            lightningAddress: { allowComments: false, notifications: 0 }
        },
        updateSettingsGroup: jest.fn(async (_group: string, values: any) => {
            store.settings = {
                ...store.settings,
                lightningAddress: {
                    ...store.settings.lightningAddress,
                    ...values
                }
            };
            return store.settings;
        })
    };
    return store;
};

const element = (SettingsStore: any, LightningAddressStore: any) => (
    <NWCAddressSettings
        navigation={{ goBack: jest.fn() } as any}
        SettingsStore={SettingsStore}
        LightningAddressStore={LightningAddressStore}
    />
);

const setup = async () => {
    const update = jest.fn().mockResolvedValue({ success: true });
    const deleteAddress = jest.fn().mockResolvedValue(undefined);
    const updatePushCredentials = jest.fn().mockResolvedValue(undefined);
    const SettingsStore = createSettingsStore();
    const LightningAddressStore = {
        loading: false,
        generation: 0,
        preferenceSaves: 0,
        unsavedPreferences: {} as { [key: string]: any },
        beginPreferenceSave() {
            this.preferenceSaves++;
            return this.generation;
        },
        endPreferenceSave(generation: number) {
            if (generation === this.generation) this.preferenceSaves--;
        },
        setPreferenceUnsaved(
            generation: number,
            key: string,
            unsaved: boolean,
            value?: any
        ) {
            if (generation !== this.generation) return;
            const { [key]: _removed, ...rest } = this.unsavedPreferences;
            this.unsavedPreferences = unsaved
                ? { ...rest, [key]: value }
                : rest;
        },
        reset() {
            this.generation++;
            this.preferenceSaves = 0;
            this.unsavedPreferences = {};
        },
        update,
        deleteAddress,
        updatePushCredentials
    } as any;
    const { rerender } = await render(
        element(SettingsStore, LightningAddressStore)
    );
    return {
        update,
        deleteAddress,
        updatePushCredentials,
        SettingsStore,
        LightningAddressStore,
        updateSettingsGroup: SettingsStore.updateSettingsGroup,
        rerender: () => rerender(element(SettingsStore, LightningAddressStore))
    };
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

it('names the settings this device could not save', async () => {
    const { updateSettingsGroup } = await setup();
    updateSettingsGroup.mockRejectedValueOnce(new Error('storage'));
    await fireEvent(comments(), 'valueChange', true);
    expect(
        screen.getByText(
            new RegExp(`localSaveFailed[\\s\\S]*${labels}.allowComments`)
        )
    ).toBeOnTheScreen();
    expect(
        screen.queryByText(
            new RegExp(`localSaveFailed[\\s\\S]*${labels}.zapReceiptsEnabled`)
        )
    ).toBeNull();
});

it('shows a saved value from the store, not a stale copy', async () => {
    const { SettingsStore } = await setup();
    await fireEvent(comments(), 'valueChange', true);
    expect(SettingsStore.settings.lightningAddress.allowComments).toBe(true);
    expect(comments().props.value).toBe(true);
});

describe('while a preference is being saved', () => {
    const save = async (existing?: Awaited<ReturnType<typeof setup>>) => {
        const ctx = existing ?? (await setup());
        let finishLocalWrite!: () => void;
        const stored = ctx.updateSettingsGroup.getMockImplementation()!;
        ctx.updateSettingsGroup.mockImplementationOnce(
            (group: string, values: any) =>
                new Promise((resolve) => {
                    finishLocalWrite = () => resolve(stored(group, values));
                })
        );
        await act(async () => {
            comments().props.onValueChange(true);
        });
        return {
            ...ctx,
            finishLocalWrite: () => act(async () => finishLocalWrite())
        };
    };

    it('disables address changes and delete', async () => {
        const { finishLocalWrite } = await save();
        expect(screen.getByTestId('deleteButton').props.disabled).toBe(true);
        for (const item of screen.getAllByTestId('navItem')) {
            expect(item.props.disabled).toBe(true);
        }
        await finishLocalWrite();
        expect(screen.getByTestId('deleteButton').props.disabled).toBe(false);
        for (const item of screen.getAllByTestId('navItem')) {
            expect(item.props.disabled).toBe(false);
        }
    });

    it('does not delete the address from a confirmation opened earlier', async () => {
        const ctx = await setup();
        const alert = jest.spyOn(require('react-native').Alert, 'alert');
        await fireEvent.press(screen.getByTestId('deleteButton'));
        // not pressable in the test mock, so open it directly
        ctx.deleteAddress.mockClear();
        alert.mockClear();
        (screen.getByTestId('deleteButton').props.onPress as () => void)();
        const choices = alert.mock.calls[0][2] as any[];
        const confirm = choices.find((c) => c.style === 'destructive')!;

        const { finishLocalWrite } = await save(ctx);
        confirm.onPress!();
        expect(ctx.deleteAddress).not.toHaveBeenCalled();

        await finishLocalWrite();
        confirm.onPress!();
        expect(ctx.deleteAddress).toHaveBeenCalledTimes(1);
        alert.mockRestore();
    });

    it('shows the new value on a screen opened before the write finished', async () => {
        const { SettingsStore, LightningAddressStore, finishLocalWrite } =
            await save();
        // a second copy of the screen, opened while the write is pending
        const reopened = await render(
            element(SettingsStore, LightningAddressStore)
        );
        const value = () => reopened.getAllByTestId('toggle')[0].props.value;
        expect(value()).toBe(false);
        // the pending save still blocks address actions on this copy
        expect(reopened.getByTestId('deleteButton').props.disabled).toBe(true);
        await finishLocalWrite();
        // the store changed, so the observer re-renders the screen
        await reopened.rerender(element(SettingsStore, LightningAddressStore));
        expect(value()).toBe(true);
        expect(reopened.getByTestId('deleteButton').props.disabled).toBe(false);
    });
});

it('keeps the last accepted value when the next change is rejected', async () => {
    const { update, updateSettingsGroup } = await setup();
    updateSettingsGroup.mockRejectedValueOnce(new Error('storage'));
    await fireEvent(comments(), 'valueChange', true);
    update.mockRejectedValueOnce(new Error('offline'));
    await fireEvent(comments(), 'valueChange', false);
    expect(comments().props.value).toBe(true);
    expect(screen.getByText(warning)).toBeOnTheScreen();
});

it('keeps the last accepted notification setting when the next change is rejected', async () => {
    const { update, updateSettingsGroup } = await setup();
    const dropdown = () => screen.getByTestId('notifications');
    updateSettingsGroup.mockRejectedValueOnce(new Error('storage'));
    await fireEvent(dropdown(), 'valueChange', 1);
    update.mockRejectedValueOnce(new Error('offline'));
    await fireEvent(dropdown(), 'valueChange', 2);
    expect(dropdown().props.selectedValue).toBe(1);
});

describe('screen reopened during a pending save', () => {
    const pending = async () => {
        const ctx = await setup();
        let settle!: (result: 'fail' | 'ok') => void;
        const stored = ctx.updateSettingsGroup.getMockImplementation()!;
        ctx.updateSettingsGroup.mockImplementationOnce(
            (group: string, values: any) =>
                new Promise((resolve, reject) => {
                    settle = (result) =>
                        result === 'ok'
                            ? resolve(stored(group, values))
                            : reject(new Error('storage'));
                })
        );
        await act(async () => {
            comments().props.onValueChange(true);
        });
        const reopened = await render(
            element(ctx.SettingsStore, ctx.LightningAddressStore)
        );
        return {
            ...ctx,
            reopened,
            settle: (result: 'fail' | 'ok') => act(async () => settle(result))
        };
    };

    it('shows the accepted value and warning when the local save fails', async () => {
        const { reopened, settle, SettingsStore, LightningAddressStore } =
            await pending();
        await settle('fail');
        await reopened.rerender(element(SettingsStore, LightningAddressStore));
        expect(reopened.getAllByTestId('toggle')[0].props.value).toBe(true);
        expect(reopened.getByText(warning)).toBeOnTheScreen();
    });

    it('does not carry a pending save or a failure into the next wallet', async () => {
        const { reopened, settle, SettingsStore, LightningAddressStore } =
            await pending();
        LightningAddressStore.reset();
        await reopened.rerender(element(SettingsStore, LightningAddressStore));
        expect(reopened.getByTestId('deleteButton').props.disabled).toBe(false);
        await settle('fail');
        await reopened.rerender(element(SettingsStore, LightningAddressStore));
        expect(LightningAddressStore.preferenceSaves).toBe(0);
        expect(LightningAddressStore.unsavedPreferences).toEqual({});
        expect(reopened.queryByText(warning)).toBeNull();
        expect(reopened.getByTestId('deleteButton').props.disabled).toBe(false);
    });
});
