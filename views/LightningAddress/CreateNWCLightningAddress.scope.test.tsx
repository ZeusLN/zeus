import React from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    waitFor
} from '@testing-library/react-native';

const mockGetInfo = jest.fn();
const mockClose = jest.fn();
const mockConstructor = jest.fn();
jest.mock('@getalby/sdk', () => ({
    NWCClient: jest.fn().mockImplementation((options: any) => {
        mockConstructor(options);
        return {
            getInfo: mockGetInfo,
            close: mockClose
        };
    })
}));
// mobx-react's main entry needs react-dom; the stores arrive as props here
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('@rneui/themed', () => ({ Icon: () => null }));
jest.mock('../../assets/images/SVG/zeus-pay.svg', () => () => null);
jest.mock('../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../components/Header', () => () => null);
jest.mock('../../components/layout/Row', () => ({ Row: () => null }));
let latestButtonOnPress: (() => Promise<void>) | undefined;
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => {
        latestButtonOnPress = onPress;
        return (
            <Pressable role="button" onPress={onPress} disabled={disabled}>
                <Text>{title}</Text>
            </Pressable>
        );
    };
});
jest.mock('../../components/TextInput', () => {
    const { TextInput } = require('react-native');
    return ({ value, onChangeText, placeholder }: any) => (
        <TextInput
            value={value}
            onChangeText={onChangeText}
            placeholder={placeholder}
        />
    );
});
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});
jest.mock('../../components/LoadingIndicator', () => () => null);
jest.mock('../../components/SuccessErrorMessage', () => {
    const { Text } = require('react-native');
    return {
        SuccessMessage: ({ message }: any) => <Text>{message}</Text>,
        WarningMessage: ({ message }: any) => <Text>{message}</Text>,
        ErrorMessage: ({ message }: any) => <Text>{message}</Text>
    };
});
jest.mock('../../utils/ThemeUtils', () => ({
    themeColor: jest.fn((key: string) => `theme:${key}`)
}));
// returns the key, followed by any substitutions
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (key: string, substitutions?: { [key: string]: string }) =>
        substitutions ? `${key} ${JSON.stringify(substitutions)}` : key
}));

import CreateNWCLightningAddress from './CreateNWCLightningAddress';

const NWC_URL =
    'nostr+walletconnect://' +
    'b'.repeat(64) +
    '?relay=wss%3A%2F%2Frelay.example.com&secret=' +
    'a'.repeat(64);
const OTHER_NWC_URL =
    'nostr+walletconnect://' +
    'c'.repeat(64) +
    '?relay=wss%3A%2F%2Frelay.example.com&secret=' +
    'd'.repeat(64);

const TEST_TITLE = 'views.Settings.LightningAddress.testConnectionString';
const CONTINUE_TITLE = 'views.LightningAddress.NWC.continueUnchecked';
const CREATE_TITLE = 'views.Settings.LightningAddress.create';
const CHANGE_TITLE = 'views.Settings.LightningAddress.changeConnectionString';
const SWITCH_TITLE = 'views.Settings.LightningAddress.switchToNWC';
const TEST_SUCCESS = 'views.Settings.LightningAddress.connectionTestSuccess';
const SCOPE_UNKNOWN = 'views.LightningAddress.NWC.scopeUnknown';

const makeStore = () => ({
    loading: false,
    error_msg: '',
    testNWCConnectionString: jest.fn(() => Promise.resolve({ success: true })),
    createNWC: jest.fn(() => Promise.resolve({ success: true })),
    update: jest.fn(() => Promise.resolve({ success: true }))
});

// the view subscribes to focus and checks isFocused before leaving
const makeNavigation = () => ({
    navigate: jest.fn(),
    popTo: jest.fn(),
    addListener: jest.fn(() => jest.fn()),
    isFocused: jest.fn(() => true)
});

const renderView = async (
    store: any,
    params: any = {},
    navigation: any = makeNavigation()
) => {
    const view = await render(
        <CreateNWCLightningAddress
            navigation={navigation}
            route={{ params } as any}
            LightningAddressStore={store}
            SettingsStore={{} as any}
        />
    );
    await fireEvent.changeText(
        screen.getByPlaceholderText('nostr+walletconnect://'),
        NWC_URL
    );
    return view;
};

const press = async (title: string) =>
    fireEvent.press(screen.getByRole('button', { name: title }));

describe('CreateNWCLightningAddress connection permission check', () => {
    beforeEach(() => {
        mockGetInfo.mockReset();
        mockClose.mockReset();
        mockConstructor.mockReset();
        jest.spyOn(console, 'log').mockImplementation(() => {});
    });

    it('does not send a connection that can pay to the server', async () => {
        mockGetInfo.mockResolvedValue({
            methods: ['get_info', 'make_invoice', 'pay_invoice', 'pay_keysend']
        });
        const store = makeStore();
        await renderView(store);
        await press(TEST_TITLE);

        expect(mockGetInfo).toHaveBeenCalledTimes(1);
        expect(mockClose).toHaveBeenCalledTimes(1);
        expect(store.testNWCConnectionString).not.toHaveBeenCalled();
        expect(
            screen.getByText(
                'views.LightningAddress.NWC.scopeCanSpend ' +
                    '{"methods":"pay_invoice, pay_keysend"}'
            )
        ).toBeTruthy();
    });

    it('does not send a connection that cannot make invoices', async () => {
        mockGetInfo.mockResolvedValue({
            methods: ['get_info', 'lookup_invoice']
        });
        const store = makeStore();
        await renderView(store);
        await press(TEST_TITLE);

        expect(store.testNWCConnectionString).not.toHaveBeenCalled();
        expect(
            screen.getByText(
                'views.LightningAddress.NWC.scopeMissingMakeInvoice'
            )
        ).toBeTruthy();
    });

    it('tests a receive-only connection with the server', async () => {
        mockGetInfo.mockResolvedValue({
            methods: ['get_info', 'make_invoice', 'lookup_invoice']
        });
        const store = makeStore();
        await renderView(store);
        await press(TEST_TITLE);

        expect(store.testNWCConnectionString).toHaveBeenCalledWith(NWC_URL);
    });

    it('asks for confirmation when the permissions cannot be checked', async () => {
        mockGetInfo.mockRejectedValue(new Error('RESTRICTED'));
        const store = makeStore();
        await renderView(store);
        await press(TEST_TITLE);

        expect(store.testNWCConnectionString).not.toHaveBeenCalled();
        expect(
            screen.getByText('views.LightningAddress.NWC.scopeUnknown')
        ).toBeTruthy();

        await press(CONTINUE_TITLE);
        expect(mockGetInfo).toHaveBeenCalledTimes(1);
        expect(store.testNWCConnectionString).toHaveBeenCalledWith(NWC_URL);
    });

    it('asks for confirmation when the connection has unrecognized methods', async () => {
        mockGetInfo.mockResolvedValue({
            methods: ['get_info', 'make_invoice', 'sign_psbt']
        });
        const store = makeStore();
        await renderView(store);
        await press(TEST_TITLE);

        expect(store.testNWCConnectionString).not.toHaveBeenCalled();
        expect(
            screen.getByText(
                'views.LightningAddress.NWC.scopeUnrecognized ' +
                    '{"methods":"sign_psbt"}'
            )
        ).toBeTruthy();

        await press(CONTINUE_TITLE);
        expect(mockGetInfo).toHaveBeenCalledTimes(1);
        expect(store.testNWCConnectionString).toHaveBeenCalledWith(NWC_URL);
    });

    it('does not test with the server after the screen is left', async () => {
        let resolveGetInfo: (info: any) => void = () => {};
        mockGetInfo.mockReturnValue(
            new Promise((resolve) => {
                resolveGetInfo = resolve;
            })
        );
        const store = makeStore();
        const view = await renderView(store);
        // the press settles only once get_info answers
        const pressing = press(TEST_TITLE);
        await waitFor(() => expect(mockGetInfo).toHaveBeenCalledTimes(1));

        await view.unmount();
        resolveGetInfo({ methods: ['get_info', 'make_invoice'] });
        await pressing;

        expect(mockClose).toHaveBeenCalledTimes(1);
        expect(store.testNWCConnectionString).not.toHaveBeenCalled();
    });

    it('checks again after the connection string is edited', async () => {
        mockGetInfo.mockRejectedValueOnce(new Error('timeout'));
        mockGetInfo.mockResolvedValueOnce({
            methods: ['make_invoice', 'pay_invoice']
        });
        const store = makeStore();
        await renderView(store);
        await press(TEST_TITLE);
        expect(
            screen.getByRole('button', { name: CONTINUE_TITLE })
        ).toBeTruthy();

        await fireEvent.changeText(
            screen.getByPlaceholderText('nostr+walletconnect://'),
            NWC_URL + ' '
        );
        await press(TEST_TITLE);

        expect(mockGetInfo).toHaveBeenCalledTimes(2);
        expect(store.testNWCConnectionString).not.toHaveBeenCalled();
    });

    it('hides the warning and offers create once the server test passes', async () => {
        mockGetInfo.mockRejectedValue(new Error('RESTRICTED'));
        const store = makeStore();
        const navigation = makeNavigation();
        await renderView(store, {}, navigation);
        await press(TEST_TITLE);
        expect(screen.getByText(SCOPE_UNKNOWN)).toBeTruthy();

        await press(CONTINUE_TITLE);
        expect(await screen.findByText(TEST_SUCCESS)).toBeTruthy();
        expect(screen.queryByText(SCOPE_UNKNOWN)).toBeNull();
        expect(
            screen.queryByRole('button', { name: CONTINUE_TITLE })
        ).toBeNull();

        await press(CREATE_TITLE);
        expect(store.createNWC).toHaveBeenCalledWith(NWC_URL);
        expect(store.update).not.toHaveBeenCalled();
        await waitFor(() =>
            expect(navigation.popTo).toHaveBeenCalledWith('LightningAddress')
        );
    });

    it('updates the connection of an existing address after the test', async () => {
        mockGetInfo.mockResolvedValue({
            methods: ['get_info', 'make_invoice', 'lookup_invoice']
        });
        const store = makeStore();
        const navigation = makeNavigation();
        await renderView(store, { updateConnection: true }, navigation);
        await press(TEST_TITLE);
        expect(await screen.findByText(TEST_SUCCESS)).toBeTruthy();

        await press(CHANGE_TITLE);
        expect(store.update).toHaveBeenCalledWith({
            nwc_string: NWC_URL,
            address_type: 'nwc'
        });
        expect(store.createNWC).not.toHaveBeenCalled();
        expect(navigation.popTo).toHaveBeenCalledWith('LightningAddress');
    });

    it('switches an existing address to NWC after the test', async () => {
        mockGetInfo.mockResolvedValue({
            methods: ['get_info', 'make_invoice', 'lookup_invoice']
        });
        const store = makeStore();
        await renderView(store, { switchTo: true });
        await press(TEST_TITLE);
        expect(await screen.findByText(TEST_SUCCESS)).toBeTruthy();

        await press(SWITCH_TITLE);
        expect(store.update).toHaveBeenCalledWith({
            nwc_string: NWC_URL,
            address_type: 'nwc'
        });
        expect(store.createNWC).not.toHaveBeenCalled();
    });

    it('ignores a second press in the same batch while testing the connection', async () => {
        let resolveGetInfo: (info: any) => void = () => {};
        mockGetInfo.mockReturnValue(
            new Promise((resolve) => {
                resolveGetInfo = resolve;
            })
        );
        const store = makeStore();
        await renderView(store);

        expect(screen.getByRole('button', { name: TEST_TITLE })).toBeTruthy();
        let firstPress: Promise<void> | undefined;
        let secondPress: Promise<void> | undefined;
        await act(async () => {
            firstPress = latestButtonOnPress!();
            secondPress = latestButtonOnPress!();
        });

        expect(mockConstructor).toHaveBeenCalledTimes(1);
        expect(mockGetInfo).toHaveBeenCalledTimes(1);

        await act(async () => {
            resolveGetInfo({ methods: ['get_info', 'make_invoice'] });
            await Promise.all([firstPress, secondPress]);
        });

        expect(mockClose).toHaveBeenCalledTimes(1);
        expect(store.testNWCConnectionString).toHaveBeenCalledTimes(1);
    });

    it('guards the server test on continue-without-checking and allows retry after failure', async () => {
        mockGetInfo.mockRejectedValue(new Error('RESTRICTED'));
        let rejectServerTest: (err: Error) => void = () => {};
        const store = makeStore();
        store.testNWCConnectionString
            .mockImplementationOnce(
                () =>
                    new Promise((_, reject) => {
                        rejectServerTest = reject;
                    })
            )
            .mockResolvedValueOnce({ success: true });

        await renderView(store);
        await press(TEST_TITLE);

        expect(
            screen.getByRole('button', { name: CONTINUE_TITLE })
        ).toBeTruthy();
        let firstPress: Promise<void> | undefined;
        let secondPress: Promise<void> | undefined;
        await act(async () => {
            firstPress = latestButtonOnPress!();
            secondPress = latestButtonOnPress!();
        });
        expect(store.testNWCConnectionString).toHaveBeenCalledTimes(1);

        // pressing again while the server test is still in flight is also ignored
        await act(async () => {
            await latestButtonOnPress!();
        });
        expect(store.testNWCConnectionString).toHaveBeenCalledTimes(1);

        await act(async () => {
            rejectServerTest(new Error('server error'));
            await Promise.all([firstPress, secondPress]);
        });

        // after the failed test settles, the guard is released for a retry
        await press(CONTINUE_TITLE);
        expect(store.testNWCConnectionString).toHaveBeenCalledTimes(2);
        expect(await screen.findByText(TEST_SUCCESS)).toBeTruthy();
    });

    it.each([
        ['create', {}, CREATE_TITLE, 'createNWC' as const],
        [
            'change connection',
            { updateConnection: true },
            CHANGE_TITLE,
            'update' as const
        ],
        ['switch to NWC', { switchTo: true }, SWITCH_TITLE, 'update' as const]
    ])(
        'guards %s against double-press, allows retry after failure, and blocks replay after success',
        async (
            _label: string,
            params: any,
            buttonTitle: string,
            method: 'createNWC' | 'update'
        ) => {
            jest.spyOn(console, 'error').mockImplementation(() => {});
            mockGetInfo.mockResolvedValue({
                methods: ['get_info', 'make_invoice']
            });
            let rejectSave: (err: Error) => void = () => {};
            const store = makeStore();
            store[method]
                .mockImplementationOnce(
                    () =>
                        new Promise((_, reject) => {
                            rejectSave = reject;
                        })
                )
                .mockResolvedValueOnce({ success: false })
                .mockResolvedValueOnce({ success: true });
            const navigation = makeNavigation();

            await renderView(store, params, navigation);
            await press(TEST_TITLE);
            expect(
                await screen.findByRole('button', { name: buttonTitle })
            ).toBeTruthy();

            let firstPress: Promise<void> | undefined;
            let secondPress: Promise<void> | undefined;
            await act(async () => {
                firstPress = latestButtonOnPress!();
                secondPress = latestButtonOnPress!();
            });
            expect(store[method]).toHaveBeenCalledTimes(1);

            // pressing again while the save request is still in flight is ignored
            await act(async () => {
                await latestButtonOnPress!();
            });
            expect(store[method]).toHaveBeenCalledTimes(1);

            await act(async () => {
                rejectSave(new Error('save failed'));
                await Promise.all([firstPress, secondPress]);
                await new Promise((resolve) => setImmediate(resolve));
            });

            // after a rejection settles, the guard is released for retry
            await press(buttonTitle);
            await act(async () => {
                await new Promise((resolve) => setImmediate(resolve));
            });
            expect(store[method]).toHaveBeenCalledTimes(2);
            expect(navigation.popTo).not.toHaveBeenCalled();

            // after { success: false }, the guard is also released for retry
            await press(buttonTitle);
            await waitFor(() =>
                expect(navigation.popTo).toHaveBeenCalledWith(
                    'LightningAddress'
                )
            );
            expect(store[method]).toHaveBeenCalledTimes(3);

            // once saved, another press does not send a duplicate request
            await act(async () => {
                await latestButtonOnPress!();
            });
            expect(store[method]).toHaveBeenCalledTimes(3);
        }
    );

    it('hides a previous server error after editing to a connection that fails the scope check', async () => {
        mockGetInfo
            .mockResolvedValueOnce({
                methods: ['get_info', 'make_invoice']
            })
            .mockResolvedValueOnce({
                methods: ['get_info', 'make_invoice', 'pay_invoice']
            })
            .mockResolvedValueOnce({
                methods: ['get_info', 'make_invoice']
            });
        const store = makeStore();
        store.testNWCConnectionString
            .mockImplementationOnce(() => {
                store.error_msg = 'Server test failed';
                return Promise.reject(new Error('Server test failed'));
            })
            .mockImplementationOnce(() => {
                store.error_msg = 'Second server error';
                return Promise.reject(new Error('Second server error'));
            });

        await renderView(store);
        await press(TEST_TITLE);
        expect(screen.getByText('Server test failed')).toBeTruthy();

        await fireEvent.changeText(
            screen.getByPlaceholderText('nostr+walletconnect://'),
            OTHER_NWC_URL
        );
        expect(screen.queryByText('Server test failed')).toBeNull();

        await press(TEST_TITLE);
        expect(store.testNWCConnectionString).toHaveBeenCalledTimes(1);
        expect(
            screen.getByText(
                'views.LightningAddress.NWC.scopeCanSpend ' +
                    '{"methods":"pay_invoice"}'
            )
        ).toBeTruthy();
        expect(screen.queryByText('Server test failed')).toBeNull();

        // a later server failure on a valid connection is shown again
        await fireEvent.changeText(
            screen.getByPlaceholderText('nostr+walletconnect://'),
            NWC_URL
        );
        await press(TEST_TITLE);
        expect(store.testNWCConnectionString).toHaveBeenCalledTimes(2);
        expect(screen.getByText('Second server error')).toBeTruthy();
    });

    it('hides a previous server error if a retry without editing fails the scope check', async () => {
        mockGetInfo
            .mockResolvedValueOnce({
                methods: ['get_info', 'make_invoice']
            })
            .mockRejectedValueOnce(new Error('timeout'));
        const store = makeStore();
        store.testNWCConnectionString
            .mockImplementationOnce(() => {
                store.error_msg = 'Server test failed';
                return Promise.reject(new Error('Server test failed'));
            })
            .mockImplementationOnce(() => {
                store.error_msg = 'Retry server error';
                return Promise.reject(new Error('Retry server error'));
            });

        await renderView(store);
        await press(TEST_TITLE);
        expect(screen.getByText('Server test failed')).toBeTruthy();

        await press(TEST_TITLE);
        expect(screen.getByText(SCOPE_UNKNOWN)).toBeTruthy();
        expect(screen.queryByText('Server test failed')).toBeNull();

        await press(CONTINUE_TITLE);
        expect(screen.getByText('Retry server error')).toBeTruthy();
    });

    it('does not show a stale store error from before opening the screen', async () => {
        const store = makeStore();
        store.error_msg = 'Previous screen error';

        await render(
            <CreateNWCLightningAddress
                navigation={makeNavigation() as any}
                route={{ params: {} } as any}
                LightningAddressStore={store as any}
                SettingsStore={{} as any}
            />
        );
        expect(screen.queryByText('Previous screen error')).toBeNull();
    });
});
