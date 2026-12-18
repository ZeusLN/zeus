jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({
    Icon: 'Icon',
    ListItem: Object.assign(() => null, {
        Content: 'ListItemContent',
        Title: 'ListItemTitle'
    })
}));
jest.mock('../../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../../utils/RestartUtils', () => ({ restartNeeded: jest.fn() }));
jest.mock('../../../components/Button', () => 'Button');
jest.mock('../../../components/DropdownSetting', () => 'DropdownSetting');
jest.mock('../../../components/Screen', () => 'Screen');
jest.mock('../../../components/Header', () => 'Header');
jest.mock('../../../components/Switch', () => 'Switch');
jest.mock('../../../components/Text', () => 'Text');
jest.mock('../../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage'
}));
jest.mock(
    '../../../views/LightningAddress/ZeusPayPlusSettings',
    () => 'ZeusPayPlusSettings'
);
jest.mock('../../../stores/CashuStore', () => ({}));
jest.mock('../../../stores/LightningAddressStore', () => ({}));
jest.mock('../../../stores/SettingsStore', () => ({
    NOTIFICATIONS_PREF_KEYS: []
}));

import * as React from 'react';
import { act, render, screen } from '@testing-library/react-native';
import LightningAddressSettings from './LightningAddressSettings';

const MINT_A = 'https://mint-a.example.com';
const MINT_B = 'https://mint-b.example.com';

// Two mints with names; the Lightning address uses the second one
const renderSettings = async (mintInfos: any) => {
    const LightningAddressStore = {
        update: jest.fn(() => Promise.resolve({ success: true })),
        loading: false,
        error_msg: ''
    };
    const SettingsStore = {
        settings: { lightningAddress: { mintUrl: MINT_B } },
        updateSettingsGroup: jest.fn(() => Promise.resolve())
    };
    const CashuStore = {
        selectedMintUrl: MINT_A,
        mintUrls: [MINT_A, MINT_B],
        mintInfos
    };
    await render(
        <LightningAddressSettings
            {...({
                navigation: { navigate: jest.fn(), goBack: jest.fn() },
                CashuStore,
                LightningAddressStore,
                SettingsStore
            } as any)}
        />
    );
    return { LightningAddressStore, SettingsStore };
};

const mintPicker = () =>
    screen.root!.queryAll(
        (node: any) =>
            node.type === 'DropdownSetting' && node.props.title === 'cashu.mint'
    )[0];

// The option DropdownSetting shows: the one whose value is selectedValue.
// The Android picker falls back to the first option when there is none.
const shownOption = () => {
    const { selectedValue, values } = mintPicker().props;
    return values.find((option: any) => option.value === selectedValue);
};

describe('LightningAddressSettings mint picker', () => {
    it('shows the mint of the Lightning address, not the first one', async () => {
        await renderSettings({
            [MINT_A]: { name: 'Mint A' },
            [MINT_B]: { name: 'Mint B' }
        });

        expect(mintPicker().props.selectedValue).toBe(MINT_B);
        expect(shownOption()).toEqual({ key: 'Mint B', value: MINT_B });
    });

    it('shows a mint with no name by its URL', async () => {
        await renderSettings({ [MINT_A]: { name: 'Mint A' } });

        expect(shownOption()).toEqual({ key: MINT_B, value: MINT_B });
    });

    it('shows the mint that was picked and saves it', async () => {
        const { LightningAddressStore, SettingsStore } = await renderSettings({
            [MINT_A]: { name: 'Mint A' },
            [MINT_B]: { name: 'Mint B' }
        });

        await act(async () => mintPicker().props.onValueChange(MINT_A));

        expect(LightningAddressStore.update).toHaveBeenCalledWith({
            mint_url: MINT_A
        });
        expect(SettingsStore.updateSettingsGroup).toHaveBeenCalledWith(
            'lightningAddress',
            { mintUrl: MINT_A }
        );
        expect(shownOption()).toEqual({ key: 'Mint A', value: MINT_A });
    });
});
