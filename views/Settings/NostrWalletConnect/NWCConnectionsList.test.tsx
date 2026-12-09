import React from 'react';
import { StyleSheet } from 'react-native';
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
    Icon: () => null,
    SearchBar: (props: any) => {
        const { TextInput } = require('react-native');
        return (
            <TextInput
                testID="search"
                value={props.value}
                onChangeText={props.onChangeText}
            />
        );
    },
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
        LimitExceed: 'LimitExceed',
        LowBudget: 'LowBudget',
        Lightning: 'Lightning',
        Cashu: 'Cashu'
    },
    ExpirationStatus: { Expired: 'Expired', LSPDiscretion: 'Warning' }
}));
jest.mock('../../../assets/images/SVG/Add.svg', () => () => null);
jest.mock('../../../assets/images/SVG/Gear.svg', () => () => null);
jest.mock('../../../assets/images/SVG/nwc-logo.svg', () => () => null);

import NWCConnectionsList from './NWCConnectionsList';

const LOW_BUDGET = 'tag:LowBudget';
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
    connecting = false,
    isCashuAvailable = false
) => {
    const NostrWalletConnectStore = {
        isCashuAvailable,
        connections: Array.isArray(connection) ? connection : [connection],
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

    it('lets a list taller than the screen scroll', async () => {
        await renderList(
            [
                buildConnection({ id: 'a', name: 'Alpha' }),
                buildConnection({ id: 'b', name: 'Beta' })
            ],
            async () => undefined
        );
        // the scroll view is the node with the refresh control
        const find = (node: any): any =>
            !node || typeof node !== 'object'
                ? undefined
                : node.props?.refreshControl
                ? node
                : (node.children || []).map(find).find(Boolean);
        const scrollView = find(screen.toJSON());
        const content = StyleSheet.flatten(
            scrollView.props.contentContainerStyle
        );
        // a fixed height keeps the content to the screen, so it can't scroll
        expect(content.height).toBeUndefined();
        expect(content.flexGrow).toBe(1);
    });

    it('says when no connection matches the search', async () => {
        await renderList(
            [
                buildConnection({ id: 'a', name: 'Alpha' }),
                buildConnection({ id: 'b', name: 'Beta' })
            ],
            async () => undefined
        );
        await act(async () => {
            fireEvent.changeText(screen.getByTestId('search'), 'alp');
        });
        expect(screen.getByText('Alpha')).toBeOnTheScreen();
        expect(screen.queryByText('Beta')).not.toBeOnTheScreen();

        await act(async () => {
            fireEvent.changeText(screen.getByTestId('search'), 'zzz');
        });
        expect(screen.queryByText('Alpha')).not.toBeOnTheScreen();
        expect(
            screen.getByText(
                'views.Settings.NostrWalletConnect.noConnectionsFound'
            )
        ).toBeOnTheScreen();
        // not the first-time empty state: there are connections
        expect(
            screen.queryByText('views.Settings.NostrWalletConnect.emptyTitle')
        ).not.toBeOnTheScreen();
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

    it('tags a budget that is almost spent as Low budget, with the share used', async () => {
        await renderList(
            buildConnection({
                maxAmountSats: 10000,
                hasBudgetLimit: true,
                remainingBudget: 1500,
                totalSpendSats: 8500,
                effectiveSpendSats: 8500,
                budgetUsagePercentage: 85,
                budgetLimitReached: false,
                budgetRenewal: 'weekly',
                hasPaymentPermissions: () => true,
                hasPermission: () => true,
                isInvoiceOnly: () => false
            }),
            async () => undefined
        );
        expect(screen.getByText(LOW_BUDGET)).toBeOnTheScreen();
        expect(screen.getByText('85%')).toBeOnTheScreen();
    });

    it('does not tag a budget below 80% used, or one already used up, as Low budget', async () => {
        await renderList(
            buildConnection({
                ...{
                    maxAmountSats: 10000,
                    hasBudgetLimit: true,
                    remainingBudget: 1500,
                    totalSpendSats: 8500,
                    effectiveSpendSats: 8500,
                    budgetUsagePercentage: 85,
                    budgetLimitReached: false,
                    budgetRenewal: 'weekly',
                    hasPaymentPermissions: () => true,
                    hasPermission: () => true,
                    isInvoiceOnly: () => false
                },
                budgetUsagePercentage: 79
            }),
            async () => undefined
        );
        expect(screen.queryByText(LOW_BUDGET)).not.toBeOnTheScreen();

        await renderList(
            buildConnection({
                ...{
                    maxAmountSats: 10000,
                    hasBudgetLimit: true,
                    remainingBudget: 1500,
                    totalSpendSats: 8500,
                    effectiveSpendSats: 8500,
                    budgetUsagePercentage: 85,
                    budgetLimitReached: false,
                    budgetRenewal: 'weekly',
                    hasPaymentPermissions: () => true,
                    hasPermission: () => true,
                    isInvoiceOnly: () => false
                },
                budgetUsagePercentage: 100,
                budgetLimitReached: true
            }),
            async () => undefined
        );
        expect(screen.queryByText(LOW_BUDGET)).not.toBeOnTheScreen();
    });

    it('says when an expired connection expired instead of when it was used', async () => {
        await renderList(
            buildConnection({
                isExpired: true,
                isActive: false,
                expiresAt: new Date('2026-12-10T00:00:00Z'),
                lastUsed: new Date('2026-12-01T00:00:00Z')
            }),
            async () => undefined
        );
        expect(
            screen.getByText('views.Settings.NostrWalletConnect.expiredOn')
        ).toBeOnTheScreen();
        expect(
            screen.queryByText(
                'views.Settings.NostrWalletConnect.lastUsed date'
            )
        ).not.toBeOnTheScreen();
    });

    it('shows a first-time empty state with Learn more as a link', async () => {
        const { goToUrl } = require('../../../utils/UrlUtils');
        await renderList([], async () => undefined);

        expect(
            screen.getByRole('header', {
                name: 'views.Settings.NostrWalletConnect.emptyTitle'
            })
        ).toBeOnTheScreen();
        expect(
            screen.getByText('views.Settings.NostrWalletConnect.emptySubtitle')
        ).toBeOnTheScreen();
        // the one main action stays the button at the bottom
        expect(
            screen.getByLabelText(
                'views.Settings.NostrWalletConnect.addConnection'
            )
        ).toBeOnTheScreen();

        await act(async () => {
            fireEvent.press(
                screen.getByRole('link', {
                    name: 'views.Settings.NostrWalletConnect.learnMore'
                })
            );
        });
        expect(goToUrl).toHaveBeenCalledWith(
            'https://docs.zeusln.com/nostr-wallet-connect'
        );
    });

    it('shows no payment source badge when ecash is not available', async () => {
        await renderList(buildConnection(), async () => undefined);

        expect(screen.queryByText('tag:Lightning')).not.toBeOnTheScreen();
        expect(screen.queryByText('tag:Cashu')).not.toBeOnTheScreen();
    });

    it('badges Lightning and Cashu connections once ecash is available', async () => {
        await renderList(
            [
                buildConnection({ paymentSource: 'lightning' }),
                buildConnection({ id: 'conn-2', paymentSource: 'cashu' })
            ],
            async () => undefined,
            false,
            true
        );
        expect(screen.getAllByText('tag:Lightning')).toHaveLength(1);
        expect(screen.getAllByText('tag:Cashu')).toHaveLength(1);
    });

    it('keeps the Cashu badge on an ecash connection when ecash is unavailable', async () => {
        await renderList(
            buildConnection({ paymentSource: 'cashu' }),
            async () => undefined
        );
        expect(screen.getByText('tag:Cashu')).toBeOnTheScreen();
    });
});
