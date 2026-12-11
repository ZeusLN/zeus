import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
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
jest.mock('../../../components/LoadingIndicator', () => () => null);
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
        ButtonGroup: () => null,
        Icon: ({ onPress, accessibilityLabel }: any) => (
            <Pressable
                onPress={onPress}
                accessibilityLabel={accessibilityLabel}
            />
        )
    };
});
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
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

import AddOrEditNWCConnection from './AddOrEditNWCConnection';
import NostrConnectUtils from '../../../utils/NostrConnectUtils';
import * as SaveUtils from '../../../utils/NWCConnectionSaveUtils';

const NWC = 'views.Settings.NostrWalletConnect';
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
    existingNames = []
}: {
    edit?: Record<string, any>;
    existingNames?: string[];
} = {}) => {
    const ModalStore = { toggleInfoModal: jest.fn() };
    const listeners: Record<string, () => void> = {};
    const navigation = {
        addListener: jest.fn((event: string, cb: () => void) => {
            listeners[event] = cb;
            return jest.fn();
        }),
        navigate: jest.fn(),
        goBack: jest.fn(),
        setOptions: jest.fn()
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
        maxBudgetLimit: 500_000,
        maxBudgetSource: 'lightning',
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
        )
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

        await press('pick:10,000');
        await press(NEXT);
        expect(screen.getByText(STEP(3, 3, 'review'))).toBeTruthy();
        expect(screen.getByText(`${NWC}.connectionExpiration`)).toBeTruthy();

        await press(CREATE);
        expect(NostrWalletConnectStore.createConnection).toHaveBeenCalledWith(
            expect.objectContaining({
                name: 'My app',
                budgetAmount: 10_000,
                expiryPreset: 'week'
            })
        );
        expect(navigation.navigate).toHaveBeenCalledWith('NWCConnectionQR', {
            connectionId: 'new-id',
            nostrUrl: 'nostr+walletconnect://x'
        });
    });

    it('goes back from Review to Budget, then to Connection', async () => {
        const { navigation } = await setup();
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000');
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

    it('does not blame the fiat rate for an amount under 1 sat', async () => {
        await setup();
        await typeName('My app');
        await press(NEXT);
        const change = async (amount: string, sats: number) =>
            act(async () => {
                (global as any).lastAmountInput.onAmountChange(amount, sats);
            });
        await change('0.000000005', 0.5);
        expect((global as any).lastAmountInput.fiatError).toBeUndefined();
        await change('5', 0);
        expect((global as any).lastAmountInput.fiatError).toBe(
            'general.fiatRateNotAvailable'
        );
    });

    it('locks the Review rows while saving', async () => {
        const { NostrWalletConnectStore } = await setup();
        NostrWalletConnectStore.createConnection.mockReturnValue(
            new Promise(() => {}) as any
        );
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000');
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
    it('clears the amount input with the budget', async () => {
        await setup();
        await typeName('My app');
        await press(NEXT);
        await press('pick:10,000');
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
        await press('pick:10,000');
        await press('pick:1,000,000');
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

    it('labels an expiry in the past as expired', async () => {
        await setup({
            edit: { expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1000) }
        });
        expect(
            screen.getByText(/^channel\.expirationStatus\.expired: /)
        ).toBeTruthy();
    });
});
