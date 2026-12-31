import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// the real observer, so a test can check what the form re-renders for.
// mobx-react's main entry needs react-dom, which only batches updates here
jest.mock(
    'react-dom',
    () => ({ unstable_batchedUpdates: (update: () => void) => update() }),
    { virtual: true }
);
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: jest.requireActual('mobx-react').observer
}));
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Header', () => {
    const { Pressable } = require('react-native');
    return ({ onBack }: any) => (
        <Pressable accessibilityLabel="header-back" onPress={onBack} />
    );
});
jest.mock('../../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable
            accessibilityLabel={`button:${title}`}
            accessibilityState={{ disabled }}
            onPress={disabled ? undefined : onPress}
        >
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../../components/TextInput', () => {
    const { TextInput } = require('react-native');
    return ({ placeholder, value, onChangeText }: any) => (
        <TextInput
            accessibilityLabel={placeholder}
            value={value}
            onChangeText={onChangeText}
        />
    );
});
jest.mock('../../../components/Switch', () => () => null);
jest.mock('../../../components/Amount', () => {
    const { Text } = require('react-native');
    return ({ sats, fixedUnits }: any) => (
        <Text>{`equivalent:${fixedUnits}:${sats}`}</Text>
    );
});
jest.mock('../../../components/AmountInput', () => {
    const { Text } = require('react-native');
    return (props: any) => {
        (global as any).lastAmountInput = props;
        return <Text>{`amount:${props.amount}`}</Text>;
    };
});
jest.mock('../../../components/Pill', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable accessibilityLabel={`pick:${title}`} onPress={onPress}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../../../components/LoadingIndicator', () => {
    const { Text } = require('react-native');
    return () => <Text>loading</Text>;
});
jest.mock('../../../components/DropdownSetting', () => () => null);
jest.mock('../../../components/SuccessErrorMessage', () => ({
    ErrorMessage: ({ message }: any) => {
        const { Text } = require('react-native');
        return <Text>{`error:${message}`}</Text>;
    }
}));
// The real accordion animates with reanimated. This one opens and closes
// the same way, and keeps its last props for the scroll check.
const mockAccordion: { props?: any } = {};
jest.mock('../../../components/Accordion', () => {
    const { Pressable, View } = require('react-native');
    return (props: any) => {
        mockAccordion.props = props;
        const { title, open, onToggle, renderHeader, children } = props;
        return (
            <View>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={title}
                    accessibilityState={{ expanded: open }}
                    onPress={() => onToggle(!open)}
                >
                    {renderHeader(open)}
                </Pressable>
                {open && children}
            </View>
        );
    };
});
jest.mock('../../../components/text/Body', () => ({
    Body: ({ children }: any) => {
        const { Text } = require('react-native');
        return <Text>{children}</Text>;
    }
}));
jest.mock('@rneui/themed', () => {
    const { Pressable } = require('react-native');
    return {
        // each option a button named by its text, so a test can pick one
        ButtonGroup: ({ buttons, onPress }: any) =>
            buttons.map((button: any, index: number) => (
                <Pressable
                    key={index}
                    accessibilityRole="button"
                    onPress={() => onPress(index)}
                >
                    {button.element()}
                </Pressable>
            )),
        Icon: ({ onPress, accessibilityLabel }: any) => (
            <Pressable
                onPress={onPress}
                accessibilityLabel={accessibilityLabel}
            />
        )
    };
});
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000'),
    themeColorFor: jest.fn(() => '#000')
}));
jest.mock('../../../utils/LocaleUtils', () => ({
    localeString: jest.fn((key: string, subs?: Record<string, any>) =>
        subs ? `${key}:${Object.values(subs).join('/')}` : key
    )
}));
jest.mock('../../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsMessageSigning: jest.fn(() => false),
        supportsCashuWallet: jest.fn(() => false)
    }
}));
jest.mock('../../../stores/NostrWalletConnectStore', () => ({
    __esModule: true,
    default: class {},
    DEFAULT_NOSTR_RELAYS: ['wss://relay.example']
}));
jest.mock('../../../stores/Stores', () => ({
    settingsStore: { settings: { display: {} }, implementation: 'lnd' },
    fiatStore: {},
    unitsStore: { units: 'sats' },
    notesStore: {}
}));
jest.mock('react-native-notifications', () => ({
    Notifications: { postLocalNotification: jest.fn() }
}));

import { BackHandler } from 'react-native';
import { observable, runInAction } from 'mobx';

import AddOrEditNWCConnection from './AddOrEditNWCConnection';
import NostrConnectUtils from '../../../utils/NostrConnectUtils';
import * as SaveUtils from '../../../utils/NWCConnectionSaveUtils';

const NWC = 'views.Settings.NostrWalletConnect';
const PAYMENTS_NOTE = `${NWC}.reviewPaymentsNote`;
const INFO_LABEL = `${NWC}.budgetInfo.accessibilityLabel`;
const NAME_INPUT = `${NWC}.enterConnectionName`;
const NEXT = 'button:general.next';
const CREATE = `button:${NWC}.createConnection`;
const UPDATE = `button:${NWC}.updateConnection`;
const STEP = (n: number, total: number, step: string) =>
    `${NWC}.stepOf:${n}/${total} · ${NWC}.${
        step === 'budget' ? 'budget' : `step.${step}`
    }`;

const setup = async ({
    edit,
    existingNames = [],
    store = {}
}: {
    edit?: Record<string, any>;
    existingNames?: string[];
    store?: Record<string, any>;
} = {}) => {
    const ModalStore = { toggleInfoModal: jest.fn() };
    const listeners: Record<string, () => void> = {};
    const navigation = {
        addListener: jest.fn((event: string, cb: () => void) => {
            listeners[event] = cb;
            return jest.fn();
        }),
        navigate: jest.fn(),
        replace: jest.fn(),
        goBack: jest.fn(),
        setOptions: jest.fn(),
        isFocused: jest.fn(() => true)
    };
    const connection = edit && {
        id: 'id',
        name: 'Test',
        relayUrl: 'wss://relay.example',
        permissions: NostrConnectUtils.getReadOnlyPermissions(),
        createdAt: new Date(),
        expiresAt: undefined,
        budgetRenewal: 'never',
        effectiveSpendSats: 0,
        ...edit
    };
    const NostrWalletConnectStore = {
        getMaxBudget: jest.fn((source?: string) =>
            source === 'cashu' ? 200_000 : 500_000
        ),
        isCashuAvailable: false,
        errorMessage: '',
        connections: [{ id: 'new-id' }],
        loadMaxBudget: jest.fn(() => Promise.resolve()),
        loadConnections: jest.fn(() => Promise.resolve()),
        createConnection: jest.fn(() =>
            Promise.resolve('nostr+walletconnect://x')
        ),
        updateConnection: jest.fn(() => Promise.resolve({ success: true })),
        getConnection: jest.fn(
            ({
                connectionId,
                connectionName
            }: {
                connectionId?: string;
                connectionName?: string;
            }) => ({
                connection: connectionId
                    ? connection
                    : connectionName && existingNames.includes(connectionName)
                    ? { id: 'other', name: connectionName }
                    : undefined
            })
        ),
        ...store
    };
    // the save helpers use the app's store
    jest.requireMock('../../../stores/Stores').nostrWalletConnectStore =
        NostrWalletConnectStore;
    await render(
        <AddOrEditNWCConnection
            navigation={navigation as any}
            route={
                {
                    params: edit ? { connectionId: 'id', isEdit: true } : {}
                } as any
            }
            NostrWalletConnectStore={NostrWalletConnectStore as any}
            ModalStore={ModalStore as any}
        />
    );
    await act(async () => {});
    return { ModalStore, NostrWalletConnectStore, navigation, listeners };
};

const press = async (label: string) =>
    act(async () => {
        fireEvent.press(screen.getByLabelText(label));
    });
const typeName = async (name: string) =>
    act(async () => {
        fireEvent.changeText(screen.getByLabelText(NAME_INPUT), name);
    });
const pickAccess = async (title: string) =>
    act(async () => {
        fireEvent.press(screen.getByRole('switch', { name: title }));
    });

describe('AddOrEditNWCConnection creating a paying connection', () => {
    it('goes Connection, Budget, Review and creates it', async () => {
        const { NostrWalletConnectStore, navigation } = await setup();
        expect(screen.getByText(STEP(1, 3, 'connection'))).toBeTruthy();

        await typeName('My app');
        await press(NEXT);
        expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();
        expect(screen.getByLabelText(INFO_LABEL)).toBeTruthy();

        // a budget of 0 is blocked
        await press(NEXT);
        expect(
            screen.getByText(`error:${NWC}.validation.budgetRequired`)
        ).toBeTruthy();
        expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();

        await press('pick:10,000 general.sats');
        await press(NEXT);
        expect(screen.getByText(STEP(3, 3, 'review'))).toBeTruthy();
        // a connection that can pay says it pays without asking
        expect(screen.getByText(PAYMENTS_NOTE)).toBeTruthy();
        expect(screen.getByText(`${NWC}.connectionExpiration`)).toBeTruthy();

        await press(CREATE);
        expect(NostrWalletConnectStore.createConnection).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'My app',
                budgetAmount: 10_000,
                expiryPreset: 'week'
            })
        );
        // the QR replaces the form, so a swipe back cannot return to it
        expect(navigation.replace).toHaveBeenCalledWith('NWCConnectionQR', {
            connectionId: 'new-id',
            nostrUrl: 'nostr+walletconnect://x'
        });
        expect(navigation.navigate).not.toHaveBeenCalledWith(
            'NWCConnectionQR',
            expect.anything()
        );
    });

    it('goes back from Review to Budget, then to Connection', async () => {
        const { navigation } = await setup();
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000 general.sats');
        await press(NEXT);

        await press('header-back');
        expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();
        await press('header-back');
        expect(screen.getByText(STEP(1, 3, 'connection'))).toBeTruthy();
        expect(navigation.goBack).not.toHaveBeenCalled();
        await press('header-back');
        expect(navigation.goBack).toHaveBeenCalled();
    });

    it('moves one step for a double tap on Next', async () => {
        await setup();
        await typeName('My app');
        // the first tap's check finishes and renders before the second's
        const checks: Array<(error?: string) => void> = [];
        const spy = jest
            .spyOn(SaveUtils, 'checkConnectionDetails')
            .mockImplementation(
                () => new Promise((resolve) => checks.push(resolve))
            );
        try {
            // both taps land before the first one renders
            await act(async () => {
                fireEvent.press(screen.getByLabelText(NEXT));
                fireEvent.press(screen.getByLabelText(NEXT));
            });
            await act(async () => checks[0]?.());
            await act(async () => checks[1]?.());
        } finally {
            spy.mockRestore();
        }
        expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();
    });

    it('blames the fiat rate only when there is none', async () => {
        const { unitsStore, settingsStore, fiatStore } = jest.requireMock(
            '../../../stores/Stores'
        );
        const NO_RATE = 'general.fiatRateNotAvailable';
        await setup();
        await typeName('My app');
        await press(NEXT);
        const change = async (amount: string, sats: number) =>
            act(async () => {
                (global as any).lastAmountInput.onAmountChange(amount, sats);
            });
        // not in fiat, so not about a rate
        await change('0.4', 0);
        expect(screen.queryByText(NO_RATE)).toBeNull();

        unitsStore.units = 'fiat';
        settingsStore.settings.fiat = 'VND';
        fiatStore.fiatRates = [{ code: 'VND', rate: 2_500_000_000 }];
        fiatStore.getSymbol = () => ({ symbol: '₫' });
        try {
            // under half a sat, but there is a rate
            await change('1', 0);
            expect(screen.queryByText(NO_RATE)).toBeNull();

            fiatStore.fiatRates = [];
            await change('5,00', 0);
            expect(screen.getByText(NO_RATE)).toBeTruthy();
            await change('0', 0);
            expect(screen.queryByText(NO_RATE)).toBeNull();
        } finally {
            unitsStore.units = 'sats';
            delete settingsStore.settings.fiat;
            delete fiatStore.fiatRates;
            delete fiatStore.getSymbol;
        }
    });

    it('takes a unit change with the same digits as a new budget', async () => {
        const { unitsStore } = jest.requireMock('../../../stores/Stores');
        await setup();
        await typeName('My app');
        await press(NEXT);
        const change = async (amount: string, sats: number) =>
            act(async () => {
                (global as any).lastAmountInput.onAmountChange(amount, sats);
            });
        await change('1', 1);
        // the unit button: the same digit, now 1 BTC, above the balance
        unitsStore.units = 'BTC';
        try {
            await change('1', 100_000_000);
            await press(NEXT);
            expect(
                screen.getByText(`error:${NWC}.validation.budgetAboveLimit`)
            ).toBeTruthy();
            expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();
        } finally {
            unitsStore.units = 'sats';
        }
    });

    it('leaves hardware Back to the screen in front, such as the keypad', async () => {
        const addListener = jest.spyOn(BackHandler, 'addEventListener');
        try {
            const { navigation } = await setup();
            const onBack = addListener.mock.calls.find(
                ([event]) => event === 'hardwareBackPress'
            )![1] as () => boolean;
            await typeName('My app');
            await press(NEXT);

            navigation.isFocused.mockReturnValue(false);
            expect(onBack()).toBe(false);
            expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();

            navigation.isFocused.mockReturnValue(true);
            let handled = false;
            await act(async () => {
                handled = onBack();
            });
            expect(handled).toBe(true);
            expect(screen.getByText(STEP(1, 3, 'connection'))).toBeTruthy();
        } finally {
            addListener.mockRestore();
        }
    });

    it('sums up the budget for the chosen renewal', async () => {
        await setup();
        await typeName('My app');
        await press(NEXT);
        // nothing to sum up without an amount
        expect(screen.queryByText(/budgetSummary/)).toBeNull();

        await press('pick:10,000 general.sats');
        expect(
            screen.getByText(`${NWC}.budgetSummary.never:10,000 general.sats`)
        ).toBeTruthy();
        expect(screen.queryByText(/budgetNextRenewal/)).toBeNull();

        await act(async () => {
            fireEvent.press(screen.getByText(`${NWC}.budgetRenewal.monthly`));
        });
        expect(
            screen.getByText(`${NWC}.budgetSummary.monthly:10,000 general.sats`)
        ).toBeTruthy();
        expect(screen.getByText(/budgetNextRenewal:/)).toBeTruthy();
    });

    it('shows the budget in the other unit', async () => {
        const { unitsStore } = jest.requireMock('../../../stores/Stores');
        await setup();
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000 general.sats');
        // in sats with no fiat, there is no other unit worth showing
        expect(screen.queryByText(/^equivalent:/)).toBeNull();
        unitsStore.units = 'BTC';
        try {
            await act(async () => {
                (global as any).lastAmountInput.onAmountChange(
                    '0.0001',
                    10_000
                );
            });
            expect(screen.getByText('equivalent:sats:10000')).toBeTruthy();
            // a sats amount has no ≈ of its own, so the line adds one
            expect(screen.getByText(/^≈/)).toBeTruthy();
        } finally {
            unitsStore.units = 'sats';
        }
    });

    it('marks a fiat equivalent as approximate only once', async () => {
        const { settingsStore } = jest.requireMock('../../../stores/Stores');
        settingsStore.settings.fiatEnabled = true;
        try {
            await setup();
            await typeName('My app');
            await press(NEXT);
            await press('pick:10,000 general.sats');
            expect(screen.getByText('equivalent:fiat:10000')).toBeTruthy();
            // Amount draws the ≈ in front of a fiat amount itself
            expect(screen.queryByText(/^≈/)).toBeNull();
        } finally {
            delete settingsStore.settings.fiatEnabled;
        }
    });

    it('locks the Review rows while saving', async () => {
        const { NostrWalletConnectStore } = await setup();
        NostrWalletConnectStore.createConnection.mockReturnValue(
            new Promise(() => {}) as any
        );
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000 general.sats');
        await press(NEXT);
        const nameRow = () =>
            screen.getByLabelText(`${NWC}.connectionName: My app`);
        expect(nameRow().props.accessibilityState?.disabled).toBeFalsy();
        await press(CREATE);
        expect(nameRow().props.accessibilityState.disabled).toBe(true);
    });

    it('opens the budget info modal', async () => {
        const { ModalStore } = await setup();
        await typeName('My app');
        await press(NEXT);
        await press(INFO_LABEL);
        expect(ModalStore.toggleInfoModal).toHaveBeenCalledWith({
            title: `${NWC}.budget`,
            text: [`${NWC}.budgetInfo.reason`, `${NWC}.budgetInfo.limit`]
        });
    });
});

describe('AddOrEditNWCConnection turning paying off and on', () => {
    it('drops the missing rate message with the amount it was about', async () => {
        const { unitsStore, settingsStore, fiatStore } = jest.requireMock(
            '../../../stores/Stores'
        );
        const NO_RATE = 'general.fiatRateNotAvailable';
        await setup();
        await typeName('My app');
        await press(NEXT);
        unitsStore.units = 'fiat';
        settingsStore.settings.fiat = 'USD';
        fiatStore.fiatRates = [];
        try {
            await act(async () => {
                (global as any).lastAmountInput.onAmountChange('5', 0);
            });
            expect(screen.getByText(NO_RATE)).toBeTruthy();

            await press('header-back');
            await pickAccess(`${NWC}.readOnly`);
            await pickAccess(`${NWC}.walletAccess`);
            await press(NEXT);
            expect(screen.getByText('amount:')).toBeTruthy();
            expect(screen.queryByText(NO_RATE)).toBeNull();
        } finally {
            unitsStore.units = 'sats';
            delete settingsStore.settings.fiat;
            delete fiatStore.fiatRates;
        }
    });

    it('clears the amount input with the budget', async () => {
        await setup();
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000 general.sats');
        expect(screen.getByText('amount:10000')).toBeTruthy();

        await press('header-back');
        await pickAccess(`${NWC}.readOnly`);
        await pickAccess(`${NWC}.walletAccess`);
        await press(NEXT);

        // no stale digits for a budget that was cleared
        expect(screen.queryByText('amount:10000')).toBeNull();
        expect(screen.getByText('amount:')).toBeTruthy();
        await press(NEXT);
        expect(
            screen.getByText(`error:${NWC}.validation.budgetRequired`)
        ).toBeTruthy();
    });
});

describe('AddOrEditNWCConnection creating a connection that cannot pay', () => {
    it('skips the budget, and goes back from Review to Connection', async () => {
        await setup();
        await typeName('Reader');
        await pickAccess(`${NWC}.readOnly`);
        expect(screen.getByText(STEP(1, 2, 'connection'))).toBeTruthy();

        await press(NEXT);
        expect(screen.getByText(STEP(2, 2, 'review'))).toBeTruthy();
        expect(screen.queryByLabelText(INFO_LABEL)).toBeNull();
        expect(screen.queryByText(PAYMENTS_NOTE)).toBeNull();

        await press('header-back');
        expect(screen.getByText(STEP(1, 2, 'connection'))).toBeTruthy();
    });
});

describe('AddOrEditNWCConnection permission switches', () => {
    it('selects one access level at a time', async () => {
        await setup();
        const checked = (title: string) =>
            screen.getByRole('switch', { name: title }).props.accessibilityState
                .checked;
        expect(checked(`${NWC}.walletAccess`)).toBe(true);

        await pickAccess(`${NWC}.invoiceOnly`);
        expect(checked(`${NWC}.invoiceOnly`)).toBe(true);
        expect(checked(`${NWC}.walletAccess`)).toBe(false);

        // turning it off leaves none on
        await pickAccess(`${NWC}.invoiceOnly`);
        expect(checked(`${NWC}.invoiceOnly`)).toBe(false);
        expect(checked(`${NWC}.walletAccess`)).toBe(false);
    });

    it('opens the single permissions from the Custom row', async () => {
        await setup();
        const payInvoice = `${NWC}.permissions.payInvoice`;
        expect(screen.queryByRole('switch', { name: payInvoice })).toBeNull();

        await press(`${NWC}.custom`);
        // the accordion brings the opened list into view on the screen
        expect(mockAccordion.props.scrollRef.current).toBeTruthy();
        const pay = () => screen.getByRole('switch', { name: payInvoice });
        expect(pay().props.accessibilityState.checked).toBe(true);

        // turning pay off leaves Wallet Access and drops the budget step
        await act(async () => {
            fireEvent.press(pay());
        });
        expect(pay().props.accessibilityState.checked).toBe(false);
        expect(
            screen.getByRole('switch', { name: `${NWC}.walletAccess` }).props
                .accessibilityState.checked
        ).toBe(false);
        expect(screen.getByText(STEP(1, 2, 'connection'))).toBeTruthy();

        await press(`${NWC}.custom`);
        expect(screen.queryByRole('switch', { name: payInvoice })).toBeNull();
    });
});

describe('AddOrEditNWCConnection connection step checks', () => {
    it('unlocks the form when a check fails unexpectedly', async () => {
        await setup();
        await typeName('My app');
        const spy = jest
            .spyOn(SaveUtils, 'checkConnectionDetails')
            .mockRejectedValueOnce(new Error('offline'));
        try {
            await press(NEXT);
        } finally {
            spy.mockRestore();
        }
        expect(screen.getByText('error:offline')).toBeTruthy();
        await press(NEXT);
        expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();
    });

    it('stays on step 1 without a name', async () => {
        await setup();
        await press(NEXT);
        expect(
            screen.getByText(
                'error:stores.NostrWalletConnectStore.error.connectionNameRequired'
            )
        ).toBeTruthy();
        expect(screen.getByText(STEP(1, 3, 'connection'))).toBeTruthy();
    });

    it('reports a name in use on step 1, not at Create', async () => {
        await setup({ existingNames: ['Taken'] });
        await typeName('Taken');
        await press(NEXT);
        expect(
            screen.getByText(
                'error:stores.NostrWalletConnectStore.error.connectionNameExists'
            )
        ).toBeTruthy();
        expect(screen.getByText(STEP(1, 3, 'connection'))).toBeTruthy();
    });
});

describe('AddOrEditNWCConnection editing', () => {
    it('shows no form until the connection and the balance are loaded', async () => {
        let loaded: () => void = () => undefined;
        const loadMaxBudget = jest.fn(
            () => new Promise<void>((resolve) => (loaded = resolve))
        );
        const { listeners } = await setup({
            edit: {},
            store: { loadMaxBudget }
        });
        expect(screen.getByText('loading')).toBeTruthy();
        expect(screen.queryByLabelText(NAME_INPUT)).toBeNull();

        // the focus event of opening the screen shares the first load
        await act(async () => listeners.focus());
        expect(loadMaxBudget).toHaveBeenCalledTimes(1);

        await act(async () => loaded());
        expect(screen.queryByText('loading')).toBeNull();
        expect(screen.getByLabelText(NAME_INPUT).props.value).toBe('Test');

        // coming back later loads it again
        await act(async () => listeners.focus());
        expect(loadMaxBudget).toHaveBeenCalledTimes(2);
    });

    it('says when the connection is not found', async () => {
        await setup({
            edit: {},
            store: { getConnection: () => ({ connection: undefined }) }
        });
        expect(
            screen.getByText(
                'error:stores.NostrWalletConnectStore.error.connectionNotFound'
            )
        ).toBeTruthy();
        expect(screen.queryByText('loading')).toBeNull();
        expect(screen.queryByLabelText(NAME_INPUT)).toBeNull();
    });

    it('renames a connection that can only sign messages', async () => {
        const { NostrWalletConnectStore } = await setup({
            edit: { permissions: ['sign_message'] }
        });
        await typeName('Renamed');
        await press(UPDATE);
        expect(NostrWalletConnectStore.updateConnection).toHaveBeenCalledWith(
            'id',
            expect.objectContaining({
                name: 'Renamed',
                permissions: ['sign_message']
            })
        );
    });

    it('shows every section on one page, without steps', async () => {
        await setup({
            edit: {
                permissions: NostrConnectUtils.getFullAccessPermissions(),
                maxAmountSats: 5000
            }
        });
        expect(screen.queryByText(/stepOf/)).toBeNull();
        expect(screen.getByLabelText(INFO_LABEL)).toBeTruthy();
        expect(screen.getByText(`${NWC}.connectionExpiration`)).toBeTruthy();
    });

    it('hides the budget for Read Only', async () => {
        await setup({ edit: {} });
        expect(screen.queryByLabelText(INFO_LABEL)).toBeNull();
    });

    it('loads the connection once, so the keypad does not drop changes', async () => {
        const { NostrWalletConnectStore, listeners } = await setup({
            edit: {}
        });
        await typeName('Renamed');
        await act(async () => {
            listeners.focus();
        });
        expect(NostrWalletConnectStore.loadConnections).toHaveBeenCalledTimes(
            1
        );
        expect(screen.getByLabelText(NAME_INPUT).props.value).toBe('Renamed');
    });

    it('saves only after a change', async () => {
        const { NostrWalletConnectStore, navigation } = await setup({
            edit: {}
        });
        expect(
            screen.getByLabelText(UPDATE).props.accessibilityState.disabled
        ).toBe(true);

        await typeName('Renamed');
        await press(UPDATE);
        expect(NostrWalletConnectStore.updateConnection).toHaveBeenCalledWith(
            'id',
            expect.objectContaining({ name: 'Renamed' })
        );
        expect(navigation.goBack).toHaveBeenCalled();
    });

    it('opens the single permissions of a custom connection', async () => {
        await setup({ edit: { permissions: ['get_balance', 'make_invoice'] } });
        const first = NostrConnectUtils.getWalletPermissionOptions()[0];
        expect(screen.getByRole('switch', { name: first.title })).toBeTruthy();
    });

    it('offers a quick pick up to the saved budget above the balance', async () => {
        await setup({
            edit: {
                permissions: NostrConnectUtils.getFullAccessPermissions(),
                maxAmountSats: 1_000_000
            }
        });
        await press('pick:10,000 general.sats');
        await press('pick:1,000,000 general.sats');
        expect(screen.getByText('amount:1000000')).toBeTruthy();
    });

    it('renames a paying connection saved with no budget', async () => {
        const { NostrWalletConnectStore } = await setup({
            edit: { permissions: NostrConnectUtils.getFullAccessPermissions() }
        });
        await typeName('Renamed');
        await press(UPDATE);
        expect(NostrWalletConnectStore.updateConnection).toHaveBeenCalledWith(
            'id',
            expect.objectContaining({
                name: 'Renamed',
                maxAmountSats: undefined
            })
        );
    });

    it('counts only pending payments once a renewal change starts a new period', async () => {
        await setup({
            edit: {
                permissions: NostrConnectUtils.getFullAccessPermissions(),
                maxAmountSats: 10_000,
                budgetRenewal: 'monthly',
                effectiveSpendSats: 10_000,
                pendingSpendSats: 0
            }
        });
        // the period runs on: all of it is spent
        expect(
            screen.getByText(`${NWC}.budgetUsed:10,000/10,000 general.sats`)
        ).toBeTruthy();
        expect(
            screen.getByText(`${NWC}.warning.budgetBelowSpent`)
        ).toBeTruthy();

        // saving a new renewal starts the budget over
        await act(async () => {
            fireEvent.press(screen.getByText(`${NWC}.budgetRenewal.weekly`));
        });
        expect(
            screen.getByText(`${NWC}.budgetUsed:0/10,000 general.sats`)
        ).toBeTruthy();
        expect(
            screen.queryByText(`${NWC}.warning.budgetBelowSpent`)
        ).toBeNull();
    });

    it('labels an expiry in the past as expired', async () => {
        await setup({
            edit: { expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }
        });
        expect(
            screen.getByText(/^channel\.expirationStatus\.expired: /)
        ).toBeTruthy();
    });
});

describe('AddOrEditNWCConnection payment source', () => {
    const TITLE = `${NWC}.paymentSource`;
    const balances = (lightning: number, cashu: number) => ({
        isCashuAvailable: true,
        getMaxBudget: jest.fn((source?: string) =>
            source === 'cashu' ? cashu : lightning
        )
    });
    const pick = async (source: 'lightning' | 'cashu') =>
        act(async () => {
            fireEvent.press(screen.getByText(`general.${source}`));
        });

    const tileLabels = () =>
        screen
            .getAllByRole('radio')
            .map((tile) => tile.props.accessibilityLabel);

    it.each([
        ['in the budget step', 'fullAccess', 'budget', 3],
        ['in Review', 'invoiceOnly', 'review', 2]
    ])('follows both balances %s', async (_where, access, step, totalSteps) => {
        const sats = observable({ lightning: 500_000, cashu: 200_000 });
        await setup({
            store: {
                isCashuAvailable: true,
                getMaxBudget: (source?: string) =>
                    source === 'cashu' ? sats.cashu : sats.lightning
            }
        });
        await typeName('My app');
        if (access === 'invoiceOnly') await pickAccess(`${NWC}.${access}`);
        await press(NEXT);
        expect(screen.getByText(STEP(2, totalSteps, step))).toBeTruthy();

        // one at a time: the unselected one has to update by itself
        await act(async () =>
            runInAction(() => {
                sats.cashu = 300_000;
            })
        );
        expect(tileLabels()).toEqual([
            'general.lightning, 500,000 general.sats',
            'general.cashu, 300,000 general.sats'
        ]);
        await act(async () =>
            runInAction(() => {
                sats.lightning = 600_000;
            })
        );
        expect(tileLabels()).toEqual([
            'general.lightning, 600,000 general.sats',
            'general.cashu, 300,000 general.sats'
        ]);
    });

    it('is not offered without ecash', async () => {
        await setup();
        await typeName('My app');
        await press(NEXT);
        expect(screen.queryByText(TITLE)).toBeNull();
        expect(screen.getByText(`${NWC}.availableBalance`)).toBeTruthy();
        await press('pick:10,000 general.sats');
        await press(NEXT);
        expect(screen.queryByLabelText(/paymentSource/)).toBeNull();
    });

    it('is picked in the budget step, reviewed and saved', async () => {
        const { NostrWalletConnectStore } = await setup({
            store: balances(500_000, 200_000)
        });
        await typeName('My app');
        expect(screen.queryByText(TITLE)).toBeNull();
        await press(NEXT);
        expect(screen.getByText(TITLE)).toBeTruthy();
        // both balances show before choosing, and only there
        const tile = (source: string, sats: string) =>
            screen.getByRole('radio', {
                name: `general.${source}, ${sats} general.sats`
            }).props.accessibilityState.checked;
        expect(tile('lightning', '500,000')).toBe(true);
        expect(tile('cashu', '200,000')).toBe(false);
        expect(screen.queryByText(`${NWC}.availableBalance`)).toBeNull();

        await pick('cashu');
        expect(tile('lightning', '500,000')).toBe(false);
        expect(tile('cashu', '200,000')).toBe(true);
        await press('pick:10,000 general.sats');
        await press(NEXT);
        // the summary row opens the budget step again
        await press(`${TITLE}: general.cashu`);
        expect(screen.getByText(STEP(2, 3, 'budget'))).toBeTruthy();
        await press(NEXT);
        await press(CREATE);
        expect(NostrWalletConnectStore.createConnection).toHaveBeenCalledWith(
            expect.objectContaining({
                paymentSource: 'cashu',
                budgetAmount: 10_000
            })
        );
    });

    it('checks the budget against the picked balance', async () => {
        await setup({ store: balances(500_000, 5_000) });
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000 general.sats');
        await pick('cashu');
        await press(NEXT);
        expect(
            screen.getByText(`error:${NWC}.validation.budgetAboveLimit`)
        ).toBeTruthy();
        // the amount is kept, so moving back needs no typing
        await pick('lightning');
        await press(NEXT);
        expect(screen.getByText(STEP(3, 3, 'review'))).toBeTruthy();
    });

    it.each([
        [0, 500, 'cashu'],
        [800, 500, 'lightning'],
        [0, 0, 'lightning']
    ])(
        'starts with %i Lightning and %i Cashu sats on %s',
        async (lightning, cashu, expected) => {
            const { NostrWalletConnectStore } = await setup({
                store: balances(lightning, cashu)
            });
            await typeName('Reader');
            await pickAccess(`${NWC}.readOnly`);
            await press(NEXT);
            await press(CREATE);
            expect(
                NostrWalletConnectStore.createConnection
            ).toHaveBeenCalledWith(
                expect.objectContaining({ paymentSource: expected })
            );
        }
    );

    it('keeps the picked source when the balance is loaded again', async () => {
        const store = balances(0, 500);
        const { listeners } = await setup({ store });
        await typeName('My app');
        await press(NEXT);
        await pick('lightning');
        await act(async () => listeners.focus());
        expect(screen.getByText(`${NWC}.noBalanceAvailable`)).toBeTruthy();
    });

    it('is picked in Review for a connection with no budget step', async () => {
        const { NostrWalletConnectStore } = await setup({
            store: balances(500_000, 200_000)
        });
        await typeName('Shop');
        await pickAccess(`${NWC}.invoiceOnly`);
        await press(NEXT);
        expect(screen.getByText(STEP(2, 2, 'review'))).toBeTruthy();
        await pick('cashu');
        await press(CREATE);
        expect(NostrWalletConnectStore.createConnection).toHaveBeenCalledWith(
            expect.objectContaining({ paymentSource: 'cashu' })
        );
    });

    it('moves an ecash connection to Lightning with ecash turned off', async () => {
        const { NostrWalletConnectStore } = await setup({
            edit: { paymentSource: 'cashu' }
        });
        await pick('lightning');
        // still offered, to change it back before saving
        expect(screen.getByText(TITLE)).toBeTruthy();
        await press(UPDATE);
        expect(NostrWalletConnectStore.updateConnection).toHaveBeenCalledWith(
            'id',
            expect.objectContaining({ paymentSource: 'lightning' })
        );
    });

    it('keeps a budget above the balance only on the source it was set for', async () => {
        const { NostrWalletConnectStore } = await setup({
            edit: {
                permissions: NostrConnectUtils.getFullAccessPermissions(),
                maxAmountSats: 5_000,
                paymentSource: 'lightning'
            },
            store: balances(1_000, 2_000)
        });
        await pick('cashu');
        await press(UPDATE);
        expect(
            screen.getByText(`error:${NWC}.validation.budgetAboveLimit`)
        ).toBeTruthy();
        expect(NostrWalletConnectStore.updateConnection).not.toHaveBeenCalled();

        await pick('lightning');
        await typeName('Renamed');
        await press(UPDATE);
        expect(NostrWalletConnectStore.updateConnection).toHaveBeenCalledWith(
            'id',
            expect.objectContaining({
                maxAmountSats: 5_000,
                paymentSource: 'lightning'
            })
        );
    });
});
