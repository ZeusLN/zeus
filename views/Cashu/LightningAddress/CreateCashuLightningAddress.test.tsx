jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ Icon: 'Icon' }));
jest.mock('../../../utils/LocaleUtils', () => ({
    localeString: (key: string) => key
}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: () => '#000000'
}));
jest.mock('../../../components/Button', () => 'Button');
jest.mock('../../../components/DropdownSetting', () => 'DropdownSetting');
jest.mock('../../../components/Screen', () => 'Screen');
jest.mock('../../../components/Header', () => 'Header');
jest.mock('../../../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../../../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage'
}));
jest.mock('../../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../../../assets/images/SVG/zeus-pay.svg', () => 'ZeusPayIcon');
jest.mock('../../../stores/CashuStore', () => ({}));
jest.mock('../../../stores/LightningAddressStore', () => ({}));
jest.mock('../../../stores/SettingsStore', () => ({}));

import * as React from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor
} from '@testing-library/react-native';
import CreateCashuLightningAddress from './CreateCashuLightningAddress';

const MINT_URL = 'https://mint.example.com';

const flush = () => new Promise((resolve) => setImmediate(resolve));

// routes: the stack below this screen, by route name
const renderCreate = async (
    routes: string[],
    params: any = {},
    mintUrls: string[] = [MINT_URL],
    cashu: object = {}
) => {
    const navigation = {
        navigate: jest.fn(),
        // returns the unsubscribe function, as the navigator does
        addListener: jest.fn(() => jest.fn()),
        // The screen does not call getState() now, so routes do not change
        // what it does. They stay as a guard: if a stack check comes back,
        // the test opened from the ZEUS Pay screen gets popTo(), not goBack()
        getState: () => ({
            routes: [...routes, 'CreateCashuLightningAddress'].map((name) => ({
                name
            }))
        }),
        popTo: jest.fn(),
        goBack: jest.fn(),
        // false once the route is removed or another screen is on top
        isFocused: jest.fn(() => true)
    };
    const LightningAddressStore = {
        createCashu: jest.fn(() => Promise.resolve({ success: true })),
        update: jest.fn(() => Promise.resolve({ success: true })),
        loading: false,
        error_msg: ''
    };
    const SettingsStore = {
        updateSettingsGroup: jest.fn(() => Promise.resolve())
    };
    const CashuStore = {
        selectedMintUrl: MINT_URL,
        mintUrls,
        mintInfos: { [MINT_URL]: { name: 'Example Mint' } },
        cashuWallets: { [MINT_URL]: { pubkey: 'pubkey' } },
        ...cashu
    };
    await render(
        <CreateCashuLightningAddress
            {...({
                navigation,
                route: { params },
                CashuStore,
                LightningAddressStore,
                SettingsStore
            } as any)}
        />
    );
    return { navigation, LightningAddressStore, SettingsStore, CashuStore };
};

const findButton = (title: string) =>
    screen.root!.queryAll((node: any) => node.props.title === title)[0];

const pressButton = async (title: string) => {
    await fireEvent.press(findButton(title));
};

const mintPickers = () =>
    screen.root!.queryAll((node: any) => node.type === 'DropdownSetting');

describe('CreateCashuLightningAddress after a successful save', () => {
    it('goes back to Receive when opened from ReceiveEcash', async () => {
        const { navigation, LightningAddressStore } = await renderCreate([
            'Wallet',
            'ReceiveEcash'
        ]);

        await pressButton('views.Settings.LightningAddress.create');

        await waitFor(() => expect(navigation.goBack).toHaveBeenCalled());
        expect(LightningAddressStore.createCashu).toHaveBeenCalledWith(
            MINT_URL
        );
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('returns to the ZEUS Pay screen when opened from it', async () => {
        const { navigation } = await renderCreate([
            'Wallet',
            'LightningAddress'
        ]);

        await pressButton('views.Settings.LightningAddress.create');

        await waitFor(() => expect(navigation.goBack).toHaveBeenCalled());
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('returns to the ZEUS Pay screen after a switch from its settings', async () => {
        const { navigation, LightningAddressStore } = await renderCreate(
            ['Wallet', 'LightningAddress', 'LightningAddressSettings'],
            { switchTo: true }
        );

        await pressButton('views.Settings.LightningAddress.switchToCashu');

        await waitFor(() =>
            expect(navigation.popTo).toHaveBeenCalledWith('LightningAddress')
        );
        expect(LightningAddressStore.update).toHaveBeenCalled();
        expect(navigation.goBack).not.toHaveBeenCalled();

        // the spinner stays while the screen leaves
        await flush();
        expect(
            findButton('views.Settings.LightningAddress.switchToCashu')
        ).toBeUndefined();
    });

    it('stays on the screen when the create fails', async () => {
        const { navigation, LightningAddressStore } = await renderCreate([
            'Wallet',
            'ReceiveEcash'
        ]);
        LightningAddressStore.createCashu.mockImplementation(() =>
            Promise.resolve({ success: false })
        );

        await pressButton('views.Settings.LightningAddress.create');

        await waitFor(() =>
            expect(LightningAddressStore.createCashu).toHaveBeenCalled()
        );
        // let the createCashu().then() run before checking
        await flush();
        expect(navigation.goBack).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('does not go back when the user left during the create', async () => {
        const { navigation, LightningAddressStore } = await renderCreate([
            'Wallet',
            'ReceiveEcash'
        ]);
        let resolveCreate: (value: any) => void = () => {};
        LightningAddressStore.createCashu.mockImplementation(
            () => new Promise((resolve) => (resolveCreate = resolve))
        );

        await pressButton('views.Settings.LightningAddress.create');
        await screen.unmount();
        navigation.isFocused.mockReturnValue(false);
        resolveCreate({ success: true });
        await flush();

        expect(navigation.goBack).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('does not go back when the Lockscreen covers it', async () => {
        const { navigation, LightningAddressStore } = await renderCreate([
            'Wallet',
            'ReceiveEcash'
        ]);
        let resolveCreate: (value: any) => void = () => {};
        LightningAddressStore.createCashu.mockImplementation(
            () => new Promise((resolve) => (resolveCreate = resolve))
        );

        await pressButton('views.Settings.LightningAddress.create');
        navigation.isFocused.mockReturnValue(false);
        resolveCreate({ success: true });
        await flush();

        expect(navigation.goBack).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('stays on the screen after a switch when the Lockscreen covers it', async () => {
        const { navigation, LightningAddressStore, SettingsStore } =
            await renderCreate(
                ['Wallet', 'LightningAddress', 'LightningAddressSettings'],
                { switchTo: true }
            );
        let resolveUpdate: (value: any) => void = () => {};
        LightningAddressStore.update.mockImplementation(
            () => new Promise((resolve) => (resolveUpdate = resolve))
        );

        // the switch handler awaits update(), so start it without waiting
        await act(async () => {
            findButton(
                'views.Settings.LightningAddress.switchToCashu'
            ).props.onPress();
        });
        expect(
            findButton('views.Settings.LightningAddress.switchToCashu')
        ).toBeUndefined();
        navigation.isFocused.mockReturnValue(false);
        await act(async () => {
            resolveUpdate({ success: true });
            await flush();
        });

        expect(SettingsStore.updateSettingsGroup).toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
        expect(navigation.goBack).not.toHaveBeenCalled();
        // no spinner left on the screen after the unlock
        expect(
            findButton('views.Settings.LightningAddress.switchToCashu')
        ).toBeDefined();
    });
});

describe('CreateCashuLightningAddress after a save while covered', () => {
    const focusHandler = (navigation: any) =>
        (navigation.addListener.mock.calls[0] as any[])[1];

    it('goes back once on the next focus after a create', async () => {
        const { navigation, LightningAddressStore, CashuStore } =
            await renderCreate(['Wallet', 'ReceiveEcash']);
        const handleFocus = focusHandler(navigation);
        // the screen opening
        await act(async () => handleFocus());
        let resolveCreate: (value: any) => void = () => {};
        LightningAddressStore.createCashu.mockImplementation(
            () => new Promise((resolve) => (resolveCreate = resolve))
        );

        await pressButton('views.Settings.LightningAddress.create');
        navigation.isFocused.mockReturnValue(false);
        resolveCreate({ success: true });
        await flush();
        expect(navigation.goBack).not.toHaveBeenCalled();

        // the Lockscreen is unlocked and the screen is on top again. The
        // leaving screen does not reload its mints
        CashuStore.mintUrls = [];
        navigation.isFocused.mockReturnValue(true);
        await act(async () => handleFocus());
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
        expect(mintPickers()).toHaveLength(1);

        // a later focus does not go back again
        await act(async () => handleFocus());
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
        expect(navigation.popTo).not.toHaveBeenCalled();
    });

    it('waits for a later focus when the focus event arrives while covered', async () => {
        const { navigation, LightningAddressStore } = await renderCreate([
            'Wallet',
            'ReceiveEcash'
        ]);
        const handleFocus = focusHandler(navigation);
        await act(async () => handleFocus());
        let resolveCreate: (value: any) => void = () => {};
        LightningAddressStore.createCashu.mockImplementation(
            () => new Promise((resolve) => (resolveCreate = resolve))
        );

        await pressButton('views.Settings.LightningAddress.create');
        navigation.isFocused.mockReturnValue(false);
        resolveCreate({ success: true });
        await flush();

        // the focus event is delivered after another screen was pushed
        await act(async () => handleFocus());
        expect(navigation.goBack).not.toHaveBeenCalled();

        navigation.isFocused.mockReturnValue(true);
        await act(async () => handleFocus());
        expect(navigation.goBack).toHaveBeenCalledTimes(1);
    });

    it('returns to the ZEUS Pay screen on the next focus after a switch', async () => {
        const { navigation, LightningAddressStore } = await renderCreate(
            ['Wallet', 'LightningAddress', 'LightningAddressSettings'],
            { switchTo: true }
        );
        const handleFocus = focusHandler(navigation);
        await act(async () => handleFocus());
        let resolveUpdate: (value: any) => void = () => {};
        LightningAddressStore.update.mockImplementation(
            () => new Promise((resolve) => (resolveUpdate = resolve))
        );

        // the switch handler awaits update(), so start it without waiting
        await act(async () => {
            findButton(
                'views.Settings.LightningAddress.switchToCashu'
            ).props.onPress();
        });
        navigation.isFocused.mockReturnValue(false);
        await act(async () => {
            resolveUpdate({ success: true });
            await flush();
        });
        expect(navigation.popTo).not.toHaveBeenCalled();

        navigation.isFocused.mockReturnValue(true);
        await act(async () => handleFocus());
        expect(navigation.popTo).toHaveBeenCalledTimes(1);
        expect(navigation.popTo).toHaveBeenCalledWith('LightningAddress');
        expect(navigation.goBack).not.toHaveBeenCalled();
    });

    it.each([
        [
            'create',
            ['Wallet', 'ReceiveEcash'],
            {},
            'views.Settings.LightningAddress.create',
            'createCashu' as const
        ],
        [
            'switch',
            ['Wallet', 'LightningAddress', 'LightningAddressSettings'],
            { switchTo: true },
            'views.Settings.LightningAddress.switchToCashu',
            'update' as const
        ]
    ])(
        'does not leave on the next focus after a failed %s',
        async (
            _name: string,
            routes: string[],
            params: any,
            button: string,
            call: 'createCashu' | 'update'
        ) => {
            const { navigation, LightningAddressStore } = await renderCreate(
                routes,
                params
            );
            const handleFocus = focusHandler(navigation);
            await act(async () => handleFocus());
            LightningAddressStore[call].mockImplementation(() =>
                Promise.resolve({ success: false })
            );

            navigation.isFocused.mockReturnValue(false);
            await pressButton(button);
            await flush();
            navigation.isFocused.mockReturnValue(true);
            await act(async () => handleFocus());

            expect(LightningAddressStore[call]).toHaveBeenCalled();
            expect(navigation.goBack).not.toHaveBeenCalled();
            expect(navigation.popTo).not.toHaveBeenCalled();
        }
    );
});

describe('CreateCashuLightningAddress mints', () => {
    it('links to the Mints screen and disables create without mints', async () => {
        const { navigation } = await renderCreate(
            ['Wallet', 'ReceiveEcash'],
            {},
            []
        );

        expect(mintPickers()).toHaveLength(0);
        // fireEvent.press does not check disabled, so read the prop
        expect(
            findButton('views.Settings.LightningAddress.create').props.disabled
        ).toBe(true);

        await pressButton('cashu.tapToConfigure');
        expect(navigation.navigate).toHaveBeenCalledWith('Mints');
    });

    it('shows the mint picker and enables create with a mint', async () => {
        await renderCreate(['Wallet', 'ReceiveEcash']);

        expect(mintPickers()).toHaveLength(1);
        expect(findButton('cashu.tapToConfigure')).toBeUndefined();
        expect(
            findButton('views.Settings.LightningAddress.create').props.disabled
        ).toBe(false);
    });

    // The picker's values are mint URLs, so it shows the label of the option
    // whose value is selectedValue
    it('selects the mint by its URL', async () => {
        await renderCreate(['Wallet', 'ReceiveEcash']);

        expect(mintPickers()[0].props.selectedValue).toBe(MINT_URL);
        expect(mintPickers()[0].props.values).toEqual([
            { key: 'Example Mint', value: MINT_URL }
        ]);
    });

    it('shows the URL of a selected mint that has no name', async () => {
        await renderCreate(['Wallet', 'ReceiveEcash'], {}, [MINT_URL], {
            mintInfos: {}
        });

        expect(mintPickers()[0].props.selectedValue).toBe(MINT_URL);
        expect(mintPickers()[0].props.values).toEqual([
            { key: MINT_URL, value: MINT_URL }
        ]);
    });

    it('asks for a mint and disables create with no mint selected', async () => {
        const { LightningAddressStore } = await renderCreate(
            ['Wallet', 'ReceiveEcash'],
            {},
            [MINT_URL],
            { selectedMintUrl: '' }
        );

        expect(mintPickers()[0].props.selectedValue).toBe('');
        expect(mintPickers()[0].props.values).toEqual([
            { key: 'cashu.selectMint', value: '' },
            { key: 'Example Mint', value: MINT_URL }
        ]);
        expect(
            findButton('views.Settings.LightningAddress.create').props.disabled
        ).toBe(true);

        await act(async () => mintPickers()[0].props.onValueChange(MINT_URL));

        expect(mintPickers()[0].props.selectedValue).toBe(MINT_URL);
        expect(mintPickers()[0].props.values).toEqual([
            { key: 'Example Mint', value: MINT_URL }
        ]);
        expect(
            findButton('views.Settings.LightningAddress.create').props.disabled
        ).toBe(false);
        await pressButton('views.Settings.LightningAddress.create');
        await waitFor(() =>
            expect(LightningAddressStore.createCashu).toHaveBeenCalledWith(
                MINT_URL
            )
        );
    });
});

describe('CreateCashuLightningAddress focus listener', () => {
    it('is removed on unmount', async () => {
        const { navigation } = await renderCreate(['Wallet', 'ReceiveEcash']);
        expect(navigation.addListener).toHaveBeenCalledWith(
            'focus',
            expect.any(Function)
        );
        const unsubscribe = navigation.addListener.mock.results[0].value;
        expect(unsubscribe).not.toHaveBeenCalled();

        await screen.unmount();

        expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it('reloads the mints when the screen is focused again', async () => {
        const { navigation, CashuStore } = await renderCreate(
            ['Wallet', 'ReceiveEcash'],
            {},
            []
        );
        expect(mintPickers()).toHaveLength(0);
        const handleFocus = (navigation.addListener.mock.calls[0] as any[])[1];

        // a mint is added on the Mints screen, then the user comes back
        CashuStore.mintUrls = [MINT_URL];
        // the first focus is the screen opening, so it does not reload
        await act(async () => handleFocus());
        await act(async () => handleFocus());

        expect(mintPickers()).toHaveLength(1);
        expect(findButton('cashu.tapToConfigure')).toBeUndefined();
    });
});

describe('CreateCashuLightningAddress when the server call fails', () => {
    beforeEach(() => {
        jest.spyOn(console, 'error').mockImplementation(() => {});
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it.each([
        ['returns success: false', () => Promise.resolve({ success: false })],
        ['throws', () => Promise.reject(new Error('update failed'))]
    ])(
        'stays on the screen when the switch update %s',
        async (_name: string, update: () => Promise<any>) => {
            const { navigation, LightningAddressStore, SettingsStore } =
                await renderCreate(
                    ['Wallet', 'LightningAddress', 'LightningAddressSettings'],
                    { switchTo: true }
                );
            LightningAddressStore.update.mockImplementation(update);

            await pressButton('views.Settings.LightningAddress.switchToCashu');
            await flush();

            expect(LightningAddressStore.update).toHaveBeenCalled();
            expect(SettingsStore.updateSettingsGroup).not.toHaveBeenCalled();
            expect(navigation.popTo).not.toHaveBeenCalled();
            expect(navigation.goBack).not.toHaveBeenCalled();
            expect(
                findButton('views.Settings.LightningAddress.switchToCashu')
            ).toBeDefined();
        }
    );

    it('does not navigate when the create is rejected', async () => {
        const { navigation, LightningAddressStore } = await renderCreate([
            'Wallet',
            'ReceiveEcash'
        ]);
        LightningAddressStore.createCashu.mockImplementation(() =>
            Promise.reject(new Error('create failed'))
        );

        await pressButton('views.Settings.LightningAddress.create');
        // let the createCashu().catch() run before checking
        await flush();

        expect(LightningAddressStore.createCashu).toHaveBeenCalled();
        expect(navigation.goBack).not.toHaveBeenCalled();
        expect(navigation.popTo).not.toHaveBeenCalled();
    });
});
