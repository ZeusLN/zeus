import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

// mobx-react's main entry needs react-dom; the stores arrive as props here
jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
// The header actions arrive as its right component
jest.mock('../../../components/Header', () => {
    const { View } = require('react-native');
    return ({ rightComponent }: any) => <View>{rightComponent}</View>;
});
jest.mock('../../../components/Button', () => {
    const { Text: RNText, TouchableOpacity } = require('react-native');
    return ({ title, onPress }: any) => (
        <TouchableOpacity onPress={onPress}>
            <RNText>{title}</RNText>
        </TouchableOpacity>
    );
});
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/SuccessErrorMessage', () => ({
    ErrorMessage: () => null
}));
jest.mock('../../../components/KeyValue', () => {
    const { View, Text: RNText } = require('react-native');
    return ({ keyValue, value }: any) => (
        <View>
            <RNText>{keyValue}</RNText>
            {typeof value === 'string' ? <RNText>{value}</RNText> : value}
        </View>
    );
});
// the accordion animates with reanimated; here it is a labelled group whose
// rows show only while open
jest.mock('../../../components/Accordion', () => {
    const React = require('react');
    const { Pressable, Text: RNText, View } = require('react-native');
    return ({ title, children }: any) => {
        const [open, setOpen] = React.useState(false);
        return (
            <View>
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={title}
                    onPress={() => setOpen(!open)}
                >
                    <RNText>{title}</RNText>
                </Pressable>
                {open && children}
            </View>
        );
    };
});
jest.mock('../../../components/Amount', () => {
    const { Text: RNText } = require('react-native');
    return ({ sats }: any) => <RNText>{`amount:${sats}`}</RNText>;
});
jest.mock('../../../components/text/Body', () => ({ Body: () => null }));
jest.mock('./BudgetDonut', () => {
    const { Text: RNText } = require('react-native');
    return (props: any) => (
        <RNText>
            {`donut:${props.limitSats}/${props.spentSats}/${props.pendingSats}/${props.remainingSats}/${props.renewal}`}
        </RNText>
    );
});
jest.mock('../../../stores/ModalStore', () => ({}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/DateTimeUtils', () => ({
    listFormattedDateShort: jest.fn(() => 'date'),
    formatDate: jest.fn(() => 'date')
}));
jest.mock('../../../utils/ActionUtils', () => ({ confirmAction: jest.fn() }));
jest.mock('../../../utils/NavigationUtils', () => ({
    reAuthNavigation: jest.fn()
}));
jest.mock('../../../utils/NostrConnectUtils', () => ({
    __esModule: true,
    default: {
        getAvailablePermissions: jest.fn(() => []),
        getPermissionDetail: jest.fn(
            (key: string, { hasBudget }: { hasBudget: boolean }) =>
                `detail:${key}:${hasBudget ? 'budget' : 'none'}`
        ),
        getPermissionShortDescription: jest.fn(() => ''),
        getPaymentSourceTitle: jest.fn(
            (source?: string) => `general.${source || 'lightning'}`
        ),
        getBudgetRenewalOptions: jest.fn(() => [
            { key: 'never', title: 'never' },
            { key: 'monthly', title: 'renewal:monthly' }
        ])
    }
}));
jest.mock('../../../models/NWCConnection', () => ({
    __esModule: true,
    default: class {}
}));
jest.mock('../../../assets/images/SVG/Edit.svg', () => {
    const { Text: RNText } = require('react-native');
    return () => <RNText>edit-icon</RNText>;
});
jest.mock('../../../assets/images/SVG/Checkmark.svg', () => () => null);
jest.mock('@rneui/themed', () => ({ Icon: () => null }));
jest.mock('../../../assets/images/SVG/Clock.svg', () => {
    const { Text: RNText } = require('react-native');
    return () => <RNText>activity-icon</RNText>;
});

import { confirmAction } from '../../../utils/ActionUtils';
import NostrConnectUtils from '../../../utils/NostrConnectUtils';
import NWCConnectionDetails from './NWCConnectionDetails';

const TOTAL_RECEIVED = 'views.Settings.NostrWalletConnect.totalReceived';
const ACTIVITY_BUTTON = 'activity-icon';

const buildConnection = (
    permissions: string[],
    overrides: Record<string, unknown> = {}
) => ({
    id: 'conn-1',
    name: 'Tip jar',
    pubkey: 'pubkey',
    relayUrl: 'wss://relay.example',
    description: undefined,
    createdAt: new Date(1_700_000_000_000),
    lastUsed: undefined,
    expiresAt: undefined,
    isExpired: false,
    hasWarnings: false,
    permissions,
    maxAmountSats: undefined,
    // as the model works it out
    hasBudgetLimit: !!overrides.maxAmountSats,
    budgetRenewal: 'never',
    totalSpendSats: 0,
    totalReceivedActivitySats: 2100,
    remainingBudget: 0,
    hasPaymentPermissions: () =>
        ['pay_invoice', 'multi_pay_invoice'].some((p) =>
            permissions.includes(p)
        ),
    hasPermission: (permission: string) => permissions.includes(permission),
    ...overrides
});

const renderDetails = async (
    connection: any,
    storeOverrides: Record<string, unknown> = {}
) => {
    const ModalStore = { toggleInfoModal: jest.fn() };
    const NostrWalletConnectStore = {
        loading: false,
        waitingForInFlightHandlers: false,
        getConnection: jest.fn(() => ({ connection })),
        getActivities: jest.fn(() => Promise.resolve()),
        ...storeOverrides
    };
    await render(
        <NWCConnectionDetails
            navigation={
                {
                    // the initial focus event loads the connection
                    addListener: jest.fn(
                        (event: string, callback: () => void) => {
                            if (event === 'focus') callback();
                            return jest.fn();
                        }
                    ),
                    navigate: jest.fn()
                } as any
            }
            route={{ params: { connectionId: connection.id } } as any}
            NostrWalletConnectStore={NostrWalletConnectStore as any}
            ModalStore={ModalStore as any}
        />
    );
    // the connection is read from the store after the focus event
    await screen.findByText('general.status');
    return { NostrWalletConnectStore, ModalStore };
};

describe('NWCConnectionDetails', () => {
    it('shows Total Received and the activity button for an invoice-only connection without a budget', async () => {
        await renderDetails(buildConnection(['make_invoice']));

        expect(screen.getAllByText(TOTAL_RECEIVED)).toHaveLength(1);
        expect(screen.getByText('amount:2100')).toBeTruthy();
        expect(screen.getByText(ACTIVITY_BUTTON)).toBeTruthy();
    });

    it('shows neither Total Received nor the activity button for a read-only connection', async () => {
        await renderDetails(buildConnection(['get_info', 'get_balance']));

        expect(screen.queryByText(TOTAL_RECEIVED)).toBeNull();
        expect(screen.queryByText(ACTIVITY_BUTTON)).toBeNull();
    });

    it('shows exactly one Total Received row for a budgeted connection that can make invoices', async () => {
        await renderDetails(
            buildConnection(['pay_invoice', 'make_invoice'], {
                maxAmountSats: 10_000,
                totalSpendSats: 500,
                pendingSpendSats: 200,
                remainingBudget: 9_300
            })
        );

        expect(screen.getAllByText(TOTAL_RECEIVED)).toHaveLength(1);
        expect(screen.getByText('donut:10000/500/200/9300/never')).toBeTruthy();
        expect(screen.getByText(ACTIVITY_BUTTON)).toBeTruthy();
    });

    it('keeps the activity button for a connection that can pay but not make invoices', async () => {
        await renderDetails(buildConnection(['pay_invoice']));

        expect(screen.getByText(ACTIVITY_BUTTON)).toBeTruthy();
        expect(screen.queryByText(TOTAL_RECEIVED)).toBeNull();
    });
    it('passes the stored expiry option to Regenerate', async () => {
        const DAY = 24 * 60 * 60 * 1000;
        const createConnection = jest.fn(async () => 'nostr+walletconnect://');
        await renderDetails(
            buildConnection(['pay_invoice'], {
                createdAt: new Date(Date.now() - 30 * DAY),
                expiresAt: new Date(Date.now() + 7 * DAY),
                expiryPreset: 'week'
            }),
            {
                deleteConnection: jest.fn(async () => true),
                createConnection,
                connections: [{ id: 'conn-2' }]
            }
        );

        await fireEvent.press(screen.getByText('general.regenerate'));
        const [, , regenerate] = (confirmAction as jest.Mock).mock.calls[0];
        await act(async () => regenerate.onPress());

        expect(createConnection).toHaveBeenCalledWith(
            expect.objectContaining({ expiryPreset: 'week' })
        );
    });

    it('keeps the technical details under Advanced, closed at first', async () => {
        await renderDetails(buildConnection(['get_info']));
        const ID = 'views.Settings.NostrWalletConnect.connectionId';
        expect(screen.queryByText(ID)).toBeNull();
        expect(screen.queryByText('wss://relay.example')).toBeNull();

        await fireEvent.press(screen.getByLabelText('general.advanced'));
        expect(screen.getByText(ID)).toBeTruthy();
        expect(screen.getByText('pubkey')).toBeTruthy();
        expect(screen.getByText('wss://relay.example')).toBeTruthy();
    });

    it('shows the budget as a chart, with its renewal', async () => {
        await renderDetails(
            buildConnection(['pay_invoice'], {
                maxAmountSats: 10000,
                budgetRenewal: 'monthly'
            })
        );
        expect(screen.getByText(/^donut:10000\/.*\/monthly$/)).toBeTruthy();
    });

    it('explains a tapped permission, and whether this connection has it', async () => {
        (
            NostrConnectUtils.getAvailablePermissions as jest.Mock
        ).mockReturnValue([
            { key: 'get_balance', title: 'Get Balance', description: '' },
            { key: 'pay_invoice', title: 'Pay Invoice', description: '' }
        ]);
        const { ModalStore } = await renderDetails(
            buildConnection(['get_balance'], { hasBudgetLimit: true })
        );

        await fireEvent.press(screen.getByLabelText('Pay Invoice'));
        expect(ModalStore.toggleInfoModal).toHaveBeenLastCalledWith({
            title: 'Pay Invoice',
            text: [
                'views.Settings.NostrWalletConnect.permissions.notAllowed',
                'detail:pay_invoice:budget'
            ]
        });

        await fireEvent.press(screen.getByLabelText('Get Balance'));
        expect(ModalStore.toggleInfoModal).toHaveBeenLastCalledWith({
            title: 'Get Balance',
            text: [
                'views.Settings.NostrWalletConnect.permissions.allowed',
                'detail:get_balance:budget'
            ]
        });
        (
            NostrConnectUtils.getAvailablePermissions as jest.Mock
        ).mockReturnValue([]);
    });

    describe('payment source row', () => {
        const PAYMENT_SOURCE =
            'views.Settings.NostrWalletConnect.paymentSource';

        it('is hidden for a Lightning connection while ecash is not available', async () => {
            await renderDetails(
                buildConnection(['get_balance'], {
                    paymentSource: 'lightning'
                }),
                { isCashuAvailable: false }
            );

            expect(screen.queryByText(PAYMENT_SOURCE)).toBeNull();
        });

        it('shows once ecash is available', async () => {
            await renderDetails(
                buildConnection(['get_balance'], {
                    paymentSource: 'lightning'
                }),
                { isCashuAvailable: true }
            );

            expect(screen.getByText(PAYMENT_SOURCE)).toBeTruthy();
        });

        it('shows for a Cashu connection even when ecash is no longer available', async () => {
            await renderDetails(
                buildConnection(['get_balance'], { paymentSource: 'cashu' }),
                { isCashuAvailable: false }
            );

            expect(screen.getByText(PAYMENT_SOURCE)).toBeTruthy();
        });
    });
});
