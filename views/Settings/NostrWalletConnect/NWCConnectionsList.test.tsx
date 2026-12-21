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
jest.mock('../../../components/Header', () => () => null);
jest.mock('../../../components/Button', () => {
    const { Pressable } = require('react-native');
    return ({ title, onPress }: any) => (
        <Pressable accessibilityLabel={title} onPress={onPress} />
    );
});
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../components/SuccessErrorMessage', () => ({
    ErrorMessage: () => null
}));
jest.mock('../../../components/Amount', () => {
    const { Text: RNText } = require('react-native');
    return ({ sats }: any) => <RNText>{`amount:${sats}`}</RNText>;
});
jest.mock('../../../components/Channels/Tag', () => {
    const { Text: RNText } = require('react-native');
    return { Tag: ({ status }: any) => <RNText>{`tag:${status}`}</RNText> };
});
jest.mock('@rneui/themed', () => ({
    Divider: () => null,
    SearchBar: () => null,
    ButtonGroup: () => null
}));
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000'),
    placeholderColor: jest.fn(() => '#000')
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/DateTimeUtils', () => ({
    listFormattedDateShort: jest.fn(() => 'date')
}));
jest.mock('../../../utils/UrlUtils', () => ({ goToUrl: jest.fn() }));
jest.mock('../../../utils/NostrConnectUtils', () => ({
    __esModule: true,
    default: {
        getBudgetRenewalOptions: () => [
            { key: 'never', title: 'never' },
            { key: 'monthly', title: 'renewal:monthly' }
        ]
    }
}));
jest.mock('../../../models/NWCConnection', () => ({
    __esModule: true,
    default: class {},
    ConnectionWarningType: { BudgetLimitReached: 'budget_limit_reached' }
}));
jest.mock('../../../models/Status', () => ({
    Status: {
        Active: 'Active',
        ReadOnly: 'ReadOnly',
        InvoiceOnly: 'InvoiceOnly',
        LimitExceed: 'LimitExceed'
    },
    ExpirationStatus: { Expired: 'Expired', LSPDiscretion: 'Warning' }
}));
jest.mock('../../../assets/images/SVG/Add.svg', () => () => null);
jest.mock('../../../assets/images/SVG/Gear.svg', () => () => null);
jest.mock('../../../assets/images/SVG/nwc-logo.svg', () => () => null);

import NWCConnectionsList from './NWCConnectionsList';

const RECENTLY_RECEIVED = 'views.Settings.NostrWalletConnect.recentlyReceived:';

const buildConnection = (overrides: Record<string, unknown> = {}) => ({
    id: 'conn-1',
    name: 'Tip jar',
    permissions: ['make_invoice', 'lookup_invoice'],
    maxAmountSats: undefined,
    isExpired: false,
    isActive: true,
    hasWarnings: false,
    lastUsed: undefined,
    lastReceivedActivitySats: 0,
    hasPaymentPermissions: () => false,
    hasPermission: (permission: string) => permission === 'make_invoice',
    isInvoiceOnly: () => true,
    ...overrides
});

// The pull-to-refresh handler: the list gives its scroll view a refresh
// control element
const findOnRefresh = (node: any): (() => void) => {
    const search = (current: any): any => {
        if (!current || typeof current !== 'object') return undefined;
        const onRefresh = current.props?.refreshControl?.props?.onRefresh;
        if (typeof onRefresh === 'function') return onRefresh;
        return (current.children || []).map(search).find(Boolean);
    };
    const found = search(node);
    expect(found).toBeDefined();
    return found;
};

// the navigation of the last list rendered
let navigation: { navigate: jest.Mock };

const renderList = async (
    connection: any,
    refresh: () => Promise<void>,
    connecting = false
) => {
    const NostrWalletConnectStore = {
        connections: [connection],
        loadMaxBudget: jest.fn(() => Promise.resolve()),
        loadConnections: jest.fn(() => Promise.resolve()),
        refreshPendingMakeInvoices: jest.fn(refresh)
    };
    navigation = { navigate: jest.fn() };
    await render(
        <NWCConnectionsList
            navigation={
                {
                    ...navigation,
                    // the initial focus event loads the list
                    addListener: jest.fn(
                        (event: string, callback: () => void) => {
                            if (event === 'focus') callback();
                        }
                    ),
                    removeListener: jest.fn()
                } as any
            }
            SettingsStore={{ connecting } as any}
            NostrWalletConnectStore={NostrWalletConnectStore as any}
        />
    );
    return NostrWalletConnectStore;
};

describe('NWCConnectionsList', () => {
    it('adds a connection from the button at the bottom', async () => {
        await renderList(buildConnection(), () => Promise.resolve());
        await act(async () => {
            fireEvent.press(
                screen.getByLabelText(
                    'views.Settings.NostrWalletConnect.addConnection'
                )
            );
        });
        expect(navigation.navigate).toHaveBeenCalledWith(
            'AddOrEditNWCConnection'
        );
    });

    it('re-renders a row when a refresh promotes an invoice in place', async () => {
        const connection = buildConnection();
        let finishRefresh: () => void = () => undefined;
        const refreshGate = new Promise<void>((resolve) => {
            finishRefresh = resolve;
        });
        const NostrWalletConnectStore = await renderList(
            connection,
            () => refreshGate
        );

        // list is on screen with the pre-refresh value while lookups run
        expect(
            NostrWalletConnectStore.refreshPendingMakeInvoices
        ).toHaveBeenCalledWith({ force: false });
        expect(screen.getByText('tag:InvoiceOnly')).toBeOnTheScreen();
        expect(screen.queryByText(RECENTLY_RECEIVED)).not.toBeOnTheScreen();

        await act(async () => {
            // same object, mutated in place, as the store does
            connection.lastReceivedActivitySats = 1000;
            finishRefresh();
            await refreshGate;
        });

        expect(screen.getByText(RECENTLY_RECEIVED)).toBeOnTheScreen();
        expect(screen.getByText('amount:1000')).toBeOnTheScreen();
    });

    it('does not look up pending invoices while the node is connecting', async () => {
        const NostrWalletConnectStore = await renderList(
            buildConnection(),
            async () => undefined,
            true
        );

        expect(NostrWalletConnectStore.loadConnections).toHaveBeenCalled();
        expect(
            NostrWalletConnectStore.refreshPendingMakeInvoices
        ).not.toHaveBeenCalled();
    });

    it('forces the lookup on pull to refresh', async () => {
        const NostrWalletConnectStore = await renderList(
            buildConnection(),
            async () => undefined
        );
        NostrWalletConnectStore.refreshPendingMakeInvoices.mockClear();

        await act(async () => {
            findOnRefresh(screen.toJSON())();
        });

        expect(
            NostrWalletConnectStore.refreshPendingMakeInvoices
        ).toHaveBeenCalledWith({ force: true });
    });

    it('shows the Invoice Only tag and hides the amount before anything is received', async () => {
        await renderList(buildConnection(), async () => undefined);

        expect(screen.getByText('tag:InvoiceOnly')).toBeOnTheScreen();
        expect(screen.queryByText(RECENTLY_RECEIVED)).not.toBeOnTheScreen();
    });

    it('does not tag a Custom connection that can create invoices as Read Only', async () => {
        await renderList(
            buildConnection({ isInvoiceOnly: () => false }),
            async () => undefined
        );

        expect(screen.queryByText('tag:ReadOnly')).not.toBeOnTheScreen();
        expect(screen.queryByText('tag:InvoiceOnly')).not.toBeOnTheScreen();
    });

    it('tags a connection without make_invoice as Read Only', async () => {
        await renderList(
            buildConnection({
                isInvoiceOnly: () => false,
                hasPermission: () => false
            }),
            async () => undefined
        );

        expect(screen.getByText('tag:ReadOnly')).toBeOnTheScreen();
    });

    it('does not tag a Read Only connection that can sign messages as Read Only', async () => {
        await renderList(
            buildConnection({
                isInvoiceOnly: () => false,
                hasPermission: (permission: string) =>
                    permission === 'sign_message'
            }),
            async () => undefined
        );

        expect(screen.queryByText('tag:ReadOnly')).not.toBeOnTheScreen();
        expect(screen.queryByText('tag:InvoiceOnly')).not.toBeOnTheScreen();
    });

    it('does not tag an Invoice Only connection that can sign messages as Invoice Only', async () => {
        await renderList(
            buildConnection({
                hasPermission: (permission: string) =>
                    permission === 'make_invoice' ||
                    permission === 'sign_message'
            }),
            async () => undefined
        );

        expect(screen.queryByText('tag:InvoiceOnly')).not.toBeOnTheScreen();
    });

    it('shows when a paying connection without a budget was last used, and that it has no limit', async () => {
        await renderList(
            buildConnection({
                maxAmountSats: undefined,
                hasBudgetLimit: false,
                lastUsed: new Date('2026-12-01T00:00:00Z'),
                hasPaymentPermissions: () => true,
                hasPermission: () => true,
                isInvoiceOnly: () => false
            }),
            async () => undefined
        );

        expect(
            screen.getByText('views.Settings.NostrWalletConnect.lastUsed date')
        ).toBeOnTheScreen();
        expect(
            screen.getByText(
                'views.Settings.NostrWalletConnect.noSpendingLimit'
            )
        ).toBeOnTheScreen();
        expect(screen.queryByRole('progressbar')).not.toBeOnTheScreen();
    });

    it('tags only an expired connection, not an active one', async () => {
        await renderList(buildConnection(), async () => undefined);
        expect(screen.queryByText('tag:Active')).not.toBeOnTheScreen();
        expect(screen.queryByText('tag:Expired')).not.toBeOnTheScreen();

        await renderList(
            buildConnection({ isExpired: true, isActive: false }),
            async () => undefined
        );
        expect(screen.getByText('tag:Expired')).toBeOnTheScreen();
    });

    it('shows the budget renewal period translated', async () => {
        await renderList(
            buildConnection({
                maxAmountSats: 10000,
                hasBudgetLimit: true,
                remainingBudget: 4000,
                totalSpendSats: 5000,
                // spent counts the pending payment too
                effectiveSpendSats: 6000,
                budgetUsagePercentage: 60,
                budgetRenewal: 'monthly',
                hasPaymentPermissions: () => true
            }),
            async () => undefined
        );
        expect(screen.getByText('· renewal:monthly')).toBeOnTheScreen();
        expect(screen.getByText('amount:6000')).toBeOnTheScreen();
        expect(
            screen.getByRole('progressbar').props.accessibilityValue
        ).toEqual({ min: 0, max: 100, now: 60 });
    });

    it('shows no renewal for a budget saved without one', async () => {
        await renderList(
            buildConnection({
                maxAmountSats: 10000,
                hasBudgetLimit: true,
                remainingBudget: 10000,
                totalSpendSats: 0,
                effectiveSpendSats: 0,
                budgetUsagePercentage: 0,
                budgetRenewal: undefined,
                hasPaymentPermissions: () => true
            }),
            async () => undefined
        );
        expect(screen.getByText('amount:0')).toBeOnTheScreen();
        expect(screen.queryByText(/^· /)).toBeNull();
    });
});
