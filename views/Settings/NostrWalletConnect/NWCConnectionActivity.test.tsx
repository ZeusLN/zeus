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
jest.mock('../../../components/Amount', () => () => null);
jest.mock('../../../components/LoadingIndicator', () => () => null);
jest.mock('../../../assets/images/SVG/Filter On.svg', () => 'Filter');
jest.mock('../../../assets/images/SVG/Nostrich.svg', () => 'NostrichIcon');
jest.mock('@rneui/themed', () => {
    const { Text, TouchableOpacity, View } = require('react-native');
    const ListItem: any = ({ children, onPress }: any) => (
        <TouchableOpacity onPress={onPress}>{children}</TouchableOpacity>
    );
    ListItem.Content = ({ children }: any) => <View>{children}</View>;
    ListItem.Title = ({ children }: any) => <Text>{children}</Text>;
    ListItem.Subtitle = ({ children }: any) => <Text>{children}</Text>;
    return { Button: () => null, ListItem };
});
jest.mock('../../../models/Invoice', () => class Invoice {});
jest.mock('../../../models/CashuInvoice', () => class CashuInvoice {});
jest.mock('../../../utils/ThemeUtils', () => ({
    themeColor: jest.fn(() => '#000')
}));
jest.mock('../../../utils/LocaleUtils');
jest.mock('../../../utils/PrivacyUtils', () => ({
    sensitiveValue: ({ input }: any) => input
}));
jest.mock('../../../utils/DateTimeUtils', () => ({
    listFormattedDateShort: () => 'date'
}));
jest.mock('../../../utils/NostrConnectUtils', () => ({
    canReleasePayInvoiceHold: jest.fn()
}));

import { ConnectionActivityStatus } from '../../../models/ConnectionActivityStatus';
import NostrConnectUtils from '../../../utils/NostrConnectUtils';
import NWCConnectionActivity from './NWCConnectionActivity';

const IN_TRANSIT = 'views.Payment.inTransitPayment';
const RELEASE = 'views.Settings.NostrWalletConnect.releaseHold.button';
const RELEASED = 'views.Settings.NostrWalletConnect.releaseHold.released';

const canRelease = NostrConnectUtils.canReleasePayInvoiceHold as jest.Mock;

const renderActivity = async (activity: any[]) => {
    let onFocus: () => Promise<void> = async () => undefined;
    const navigation = {
        addListener: jest.fn((_event: string, callback: any) => {
            onFocus = callback;
            return jest.fn();
        }),
        navigate: jest.fn(),
        setParams: jest.fn()
    };
    const NostrWalletConnectStore = {
        getActivities: jest.fn(async () => ({ name: 'App', activity })),
        releasePayInvoiceHold: jest.fn((_connectionId: string, id: string) => {
            const row = activity.find((a) => a.id === id);
            row.isHoldReleased = true;
            return true;
        })
    };
    const ModalStore = { toggleInfoModal: jest.fn() };

    await render(
        <NWCConnectionActivity
            navigation={navigation as any}
            route={{ params: { connectionId: 'conn-1' } } as any}
            NostrWalletConnectStore={NostrWalletConnectStore as any}
            SettingsStore={{} as any}
            ModalStore={ModalStore as any}
        />
    );
    await act(async () => onFocus());

    return { navigation, NostrWalletConnectStore, ModalStore, onFocus };
};

const stuckPayment = () => ({
    id: 'lnbc1stuck',
    type: 'pay_invoice',
    payment_source: 'lightning',
    status: ConnectionActivityStatus.Pending,
    satAmount: 1000,
    paymentHash: 'ab'.repeat(32),
    createdAt: new Date(Date.now() - 2 * 60 * 60 * 1000)
});

describe('NWCConnectionActivity pay_invoice hold release', () => {
    beforeEach(() => {
        canRelease.mockReset();
    });

    it('offers to release the hold of a stuck payment and releases it', async () => {
        canRelease.mockReturnValue(true);
        const { NostrWalletConnectStore, ModalStore, navigation } =
            await renderActivity([stuckPayment()]);
        expect(screen.queryByText(RELEASED)).not.toBeOnTheScreen();

        await fireEvent.press(screen.getByText(IN_TRANSIT));

        expect(navigation.navigate).not.toHaveBeenCalled();
        const { buttons } = ModalStore.toggleInfoModal.mock.calls[0][0];
        // no payment details to open yet
        expect(buttons.map((b: any) => b.title)).toEqual([RELEASE]);

        await act(async () => buttons[0].callback());

        expect(
            NostrWalletConnectStore.releasePayInvoiceHold
        ).toHaveBeenCalledWith('conn-1', 'lnbc1stuck', 'ab'.repeat(32));
        expect(screen.getByText(RELEASED)).toBeOnTheScreen();
    });

    it('offers the payment details next to the release for a listed payment', async () => {
        canRelease.mockReturnValue(true);
        const payment = { getAmount: 1000 };
        const { ModalStore, navigation } = await renderActivity([
            { ...stuckPayment(), payment }
        ]);

        await fireEvent.press(screen.getByText(IN_TRANSIT));

        const { buttons } = ModalStore.toggleInfoModal.mock.calls[0][0];
        expect(buttons.map((b: any) => b.title)).toEqual([
            RELEASE,
            'views.Payment.title'
        ]);

        await act(async () => buttons[1].callback());

        expect(navigation.navigate).toHaveBeenCalledWith('Payment', {
            payment
        });
    });

    it('does not say the hold is released once the payment has settled', async () => {
        canRelease.mockReturnValue(false);
        await renderActivity([
            {
                ...stuckPayment(),
                status: ConnectionActivityStatus.Success,
                isHoldReleased: true,
                isBudgetDebited: true
            }
        ]);

        expect(screen.queryByText(RELEASED)).not.toBeOnTheScreen();
    });

    it('does not open the payment screen for a released hold the node never listed', async () => {
        canRelease.mockReturnValue(false);
        const { ModalStore, navigation } = await renderActivity([
            { ...stuckPayment(), isHoldReleased: true }
        ]);
        expect(screen.getByText(RELEASED)).toBeOnTheScreen();

        await fireEvent.press(screen.getByText(IN_TRANSIT));

        expect(navigation.navigate).not.toHaveBeenCalled();
        expect(ModalStore.toggleInfoModal).not.toHaveBeenCalled();
    });

    it('opens the payment of a pending payment whose hold cannot be released', async () => {
        canRelease.mockReturnValue(false);
        const payment = { getAmount: 1000 };
        const { ModalStore, navigation } = await renderActivity([
            { ...stuckPayment(), payment }
        ]);

        await fireEvent.press(screen.getByText(IN_TRANSIT));

        expect(ModalStore.toggleInfoModal).not.toHaveBeenCalled();
        expect(navigation.navigate).toHaveBeenCalledWith('Payment', {
            payment
        });
    });
});

describe('NWCConnectionActivity make_invoice subtitle', () => {
    const nostrichIcons = () =>
        screen.container.queryAll((n) => n.type === 'NostrichIcon');
    const madeInvoice = (status: ConnectionActivityStatus, isZap: boolean) => ({
        id: 'lnbc1zap',
        type: 'make_invoice',
        payment_source: 'lightning',
        status,
        satAmount: 22,
        createdAt: new Date(),
        invoice: { isZap, getMemo: 'Great post' }
    });

    it('shows a paid zap invoice as a zap, with the Nostrich icon', async () => {
        await renderActivity([
            madeInvoice(ConnectionActivityStatus.Success, true)
        ]);

        expect(screen.getByText('general.zap: Great post')).toBeOnTheScreen();
        expect(nostrichIcons()).toHaveLength(1);
    });

    it('shows other paid invoices as Lightning', async () => {
        await renderActivity([
            madeInvoice(ConnectionActivityStatus.Success, false)
        ]);

        expect(
            screen.getByText('general.lightning: Great post')
        ).toBeOnTheScreen();
        expect(nostrichIcons()).toHaveLength(0);
    });

    it('shows a pending zap invoice as a zap, with the Nostrich icon', async () => {
        await renderActivity([
            madeInvoice(ConnectionActivityStatus.Pending, true)
        ]);

        expect(screen.getByText('general.zap: Great post')).toBeOnTheScreen();
        expect(nostrichIcons()).toHaveLength(1);
    });
});

describe('NWC activity refresh ordering', () => {
    it.each(['success', 'failure'])(
        'ignores a late %s from an earlier focus',
        async (outcome) => {
            const { onFocus, NostrWalletConnectStore } = await renderActivity(
                []
            );
            const { getActivities } = NostrWalletConnectStore;
            let finish!: () => void;
            getActivities
                .mockImplementationOnce(
                    () =>
                        new Promise((resolve, reject) => {
                            finish = () => {
                                if (outcome === 'failure')
                                    reject(new Error('Earlier refresh failed'));
                                else resolve({ name: 'App', activity: [] });
                            };
                        })
                )
                .mockResolvedValueOnce({
                    name: 'App',
                    activity: [stuckPayment()]
                });

            await act(async () => {
                onFocus();
            });
            await act(async () => {
                onFocus();
            });
            expect(screen.getByText(IN_TRANSIT)).toBeOnTheScreen();
            await act(async () => finish());
            expect(screen.getByText(IN_TRANSIT)).toBeOnTheScreen();
        }
    );
});
