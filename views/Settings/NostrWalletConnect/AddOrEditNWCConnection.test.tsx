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
// Renders its content, so the Advanced settings (expiry) can be checked
jest.mock('../../../components/Accordion', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../../../components/Header', () => () => null);
jest.mock('../../../components/Button', () => () => null);
jest.mock('../../../components/TextInput', () => () => null);
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/Switch', () => () => null);
jest.mock('../../../components/DropdownSetting', () => () => null);
jest.mock('../../../components/SuccessErrorMessage', () => ({
    ErrorMessage: () => null
}));
jest.mock('../../../components/text/Body', () => ({
    Body: ({ children }: any) => {
        const { Text } = require('react-native');
        return <Text>{children}</Text>;
    }
}));
jest.mock('@react-native-community/slider', () => () => null);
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
    localeString: jest.fn((key: string) => key)
}));
jest.mock('../../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        supportsMessageSigning: jest.fn(() => true),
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
import DateTimeUtils from '../../../utils/DateTimeUtils';

const BUDGET = 'views.Settings.NostrWalletConnect.budget';
const INFO_LABEL =
    'views.Settings.NostrWalletConnect.budgetInfo.accessibilityLabel';

const renderScreen = async (
    connectionPermissions?: string[],
    relayUrl: string = 'wss://relay.example',
    connectionOverrides: Record<string, any> = {}
) => {
    const ref = React.createRef<any>();
    const ModalStore = { toggleInfoModal: jest.fn() };
    let onFocus: () => void = () => {};
    const NostrWalletConnectStore = {
        getMaxBudget: jest.fn(() => 0),
        isCashuAvailable: false,
        loadMaxBudget: jest.fn(() => Promise.resolve()),
        loadConnections: jest.fn(() => Promise.resolve()),
        getConnection: jest.fn(() => ({
            connection: {
                name: 'Test',
                permissions: connectionPermissions,
                relayUrl,
                createdAt: new Date(),
                expiresAt: undefined,
                ...connectionOverrides
            }
        }))
    };
    await render(
        <AddOrEditNWCConnection
            ref={ref}
            navigation={
                {
                    addListener: jest.fn((_: string, cb: () => void) => {
                        onFocus = cb;
                        return jest.fn();
                    })
                } as any
            }
            route={
                {
                    params: connectionPermissions
                        ? { connectionId: 'id', isEdit: true }
                        : {}
                } as any
            }
            NostrWalletConnectStore={NostrWalletConnectStore as any}
            ModalStore={ModalStore as any}
        />
    );
    await act(async () => {
        onFocus();
    });
    return { ModalStore, ref };
};

describe('AddOrEditNWCConnection budget info', () => {
    it('shows the info icon when pay_invoice is selected', async () => {
        await renderScreen();
        expect(screen.getByLabelText(INFO_LABEL)).toBeTruthy();
    });

    it('hides the info icon for Read Only', async () => {
        await renderScreen(NostrConnectUtils.getReadOnlyPermissions());
        expect(screen.queryByLabelText(INFO_LABEL)).toBeNull();
    });

    it('opens the info modal with the budget title and both paragraphs', async () => {
        const { ModalStore } = await renderScreen();
        fireEvent.press(screen.getByLabelText(INFO_LABEL));
        expect(ModalStore.toggleInfoModal).toHaveBeenCalledWith({
            title: BUDGET,
            text: [
                'views.Settings.NostrWalletConnect.budgetInfo.reason',
                'views.Settings.NostrWalletConnect.budgetInfo.limit'
            ]
        });
    });
});

describe('AddOrEditNWCConnection custom relay validation', () => {
    it('requires wss:// for a new custom relay', async () => {
        const { ref } = await renderScreen();
        const screenInstance = ref.current;

        expect(screenInstance.isValidRelayUrl('wss://relay.example.com')).toBe(
            true
        );
        expect(screenInstance.isValidRelayUrl('ws://relay.example.com')).toBe(
            false
        );
        expect(
            screenInstance.isValidRelayUrl(
                'ws://2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion'
            )
        ).toBe(true);
    });

    it('keeps an existing ws:// relay valid when editing', async () => {
        const { ref } = await renderScreen(
            NostrConnectUtils.getReadOnlyPermissions(),
            'ws://relay.example.com'
        );
        const screenInstance = ref.current;

        expect(screenInstance.state.customRelayUrl).toBe(
            'ws://relay.example.com'
        );
        expect(screenInstance.isFormValid()).toBe(true);
        expect(screenInstance.isValidRelayUrl('ws://other.example.com')).toBe(
            false
        );
    });
});

describe('AddOrEditNWCConnection editing the expiry', () => {
    const DAY = 24 * 60 * 60 * 1000;
    const EXPIRES_AT = /^general\.expiresAt: /;

    const openForEdit = (connection: Record<string, any>) =>
        renderScreen(
            NostrConnectUtils.getReadOnlyPermissions(),
            'wss://relay.example',
            connection
        );

    // Created 30 days ago, then set to 1 week on a later day, saved before
    // expiryPreset was stored: 37 days after createdAt matches no preset
    const extendedLater = () => {
        const now = Date.now();
        return {
            createdAt: new Date(now - 30 * DAY),
            expiresAt: new Date(now + 7 * DAY),
            customExpiryValue: undefined,
            customExpiryUnit: undefined
        };
    };

    it('keeps an older expiry that matches no preset, instead of an empty Custom input', async () => {
        const connection = extendedLater();
        const { ref } = await openForEdit(connection);

        expect(ref.current.state.selectedExpiryPresetIndex).toBe(-1);
        expect(ref.current.state.showCustomExpiryInput).toBe(false);
        expect(ref.current.state.expiresAt).toEqual(connection.expiresAt);
        expect(ref.current.isFormValid()).toBe(true);
        expect(screen.getByText(EXPIRES_AT)).toBeTruthy();
    });

    it('saves a rename of such a connection without changing its expiry', async () => {
        const connection = extendedLater();
        const { ref } = await openForEdit(connection);

        await act(async () => {
            ref.current.setState({ connectionName: 'Renamed' });
        });
        const params = await ref.current.buildConnectionParams(true, 'id');

        expect(params.name).toBe('Renamed');
        expect(params.expiresAt).toEqual(connection.expiresAt);
        expect(params.customExpiryValue).toBeUndefined();
        expect(params).not.toHaveProperty('expiryPreset');
    });

    it('selects the stored preset of an expiry picked on a later day', async () => {
        const { ref } = await openForEdit({
            ...extendedLater(),
            expiryPreset: 'week'
        });

        expect(ref.current.state.selectedExpiryPresetIndex).toBe(0);
        expect(ref.current.isFormValid()).toBe(true);
        expect(screen.getByText(EXPIRES_AT)).toBeTruthy();
    });

    // it showed the Never preset
    it('opens a custom expiry of 1 hour as Custom with its value', async () => {
        const now = Date.now();
        const { ref } = await openForEdit({
            createdAt: new Date(now),
            expiresAt: new Date(now + 60 * 60 * 1000),
            expiryPreset: 'custom',
            customExpiryValue: 1,
            customExpiryUnit: NostrConnectUtils.TIME_UNITS[0]
        });

        expect(ref.current.state.selectedExpiryPresetIndex).toBe(4);
        expect(ref.current.state.showCustomExpiryInput).toBe(true);
        expect(ref.current.state.customExpiryValue).toBe(1);
        expect(ref.current.isFormValid()).toBe(true);
    });

    it('opens a custom 7 days as Custom, not the 1 week preset', async () => {
        const now = Date.now();
        const { ref } = await openForEdit({
            createdAt: new Date(now),
            expiresAt: new Date(now + 7 * DAY),
            expiryPreset: 'custom',
            customExpiryValue: 7,
            customExpiryUnit: NostrConnectUtils.TIME_UNITS[1]
        });

        expect(ref.current.state.selectedExpiryPresetIndex).toBe(4);
        expect(ref.current.state.customExpiryValue).toBe(7);
    });

    it('selects Never for a connection without an expiry, with no date shown', async () => {
        const { ref } = await openForEdit({
            createdAt: new Date(),
            expiresAt: undefined
        });

        expect(ref.current.state.selectedExpiryPresetIndex).toBe(3);
        expect(screen.queryByText(EXPIRES_AT)).toBeNull();
    });

    it('selects the preset an older expiry set on the day of creation matches', async () => {
        const now = Date.now();
        const { ref } = await openForEdit({
            createdAt: new Date(now),
            expiresAt: new Date(now + 7 * DAY)
        });

        expect(ref.current.state.selectedExpiryPresetIndex).toBe(0);
        expect(screen.getByText(EXPIRES_AT)).toBeTruthy();
    });

    it('does not show the expiry date when creating a connection', async () => {
        const { ref } = await renderScreen();

        // the default preset gives the new connection an expiry
        expect(ref.current.state.expiresAt).toBeInstanceOf(Date);
        expect(screen.queryByText(EXPIRES_AT)).toBeNull();
    });

    it('labels an expiry in the past as expired, with its time', async () => {
        const expiresAt = new Date(Date.now() - DAY);
        await openForEdit({
            createdAt: new Date(Date.now() - 8 * DAY),
            expiresAt
        });

        expect(
            screen.getByText(
                `channel.expirationStatus.expired: ${DateTimeUtils.formatDateTime(
                    expiresAt
                )}`
            )
        ).toBeTruthy();
        expect(screen.queryByText(EXPIRES_AT)).toBeNull();
    });

    it('shows the time of an expiry under a day away', async () => {
        const expiresAt = new Date(Date.now() + 60 * 60 * 1000);
        await openForEdit({
            createdAt: new Date(),
            expiresAt,
            expiryPreset: 'custom',
            customExpiryValue: 1,
            customExpiryUnit: NostrConnectUtils.TIME_UNITS[0]
        });

        expect(
            screen.getByText(
                `general.expiresAt: ${DateTimeUtils.formatDateTime(expiresAt)}`
            )
        ).toBeTruthy();
    });

    it('saves the picked preset with the connection', async () => {
        const { ref } = await openForEdit(extendedLater());

        await act(async () => {
            ref.current.selectExpiryPreset(1);
        });
        const params = await ref.current.buildConnectionParams(true, 'id');

        expect(params.expiryPreset).toBe('month');
    });

    it('saves a custom expiry as custom with its value and unit', async () => {
        const { ref } = await openForEdit(extendedLater());

        await act(async () => {
            ref.current.selectExpiryPreset(4);
        });
        await act(async () => {
            ref.current.handleCustomExpiryValueChange('3');
        });
        const params = await ref.current.buildConnectionParams(true, 'id');

        expect(params.expiryPreset).toBe('custom');
        expect(params.customExpiryValue).toBe(3);
    });
});

describe('AddOrEditNWCConnection payment source', () => {
    const renderNew = async (lightning: number, cashu: number) => {
        const ref = React.createRef<any>();
        const NostrWalletConnectStore = {
            getMaxBudget: (source: string) =>
                source === 'cashu' ? cashu : lightning,
            isCashuAvailable: true,
            loadMaxBudget: jest.fn(() => Promise.resolve())
        };
        let onFocus: () => void = () => {};
        await render(
            <AddOrEditNWCConnection
                ref={ref}
                navigation={
                    {
                        addListener: jest.fn((_: string, cb: () => void) => {
                            onFocus = cb;
                            return jest.fn();
                        })
                    } as any
                }
                route={{ params: {} } as any}
                NostrWalletConnectStore={NostrWalletConnectStore as any}
                ModalStore={{} as any}
            />
        );
        await act(async () => onFocus());
        return ref;
    };

    it.each([
        [0, 500, 'cashu'],
        [800, 500, 'lightning'],
        [0, 0, 'lightning']
    ])(
        'defaults with %i Lightning and %i Cashu sats to %s',
        async (lightning, cashu, expected) => {
            const ref = await renderNew(lightning, cashu);

            expect(ref.current.state.paymentSource).toBe(expected);
        }
    );

    it('limits the budget to the picked source and saves it', async () => {
        const ref = await renderNew(800, 500);
        await act(async () => ref.current.handleBudgetValueChange(700));

        await act(async () => ref.current.selectPaymentSource('cashu'));

        expect(ref.current.state.maxBudgetLimit).toBe(500);
        expect(ref.current.state.budgetValue).toBe(500);
        const params = await ref.current.buildConnectionParams(false);
        expect(params.paymentSource).toBe('cashu');
    });

    it('keeps the source of an ecash connection and saves a move back to Lightning', async () => {
        const { ref } = await renderScreen(
            NostrConnectUtils.getReadOnlyPermissions(),
            'wss://relay.example',
            { paymentSource: 'cashu' }
        );

        expect(ref.current.state.paymentSource).toBe('cashu');
        const kept = await ref.current.buildConnectionParams(true, 'id');
        expect(kept.paymentSource).toBe('cashu');

        await act(async () => ref.current.selectPaymentSource('lightning'));
        const moved = await ref.current.buildConnectionParams(true, 'id');
        expect(moved.paymentSource).toBe('lightning');
    });
});
