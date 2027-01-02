jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../../stores/Stores', () => ({}));
jest.mock('@react-native-community/slider', () => 'Slider');
jest.mock('../../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        createInvoice: jest.fn(),
        payLightningInvoice: jest.fn()
    }
}));
jest.mock('../../utils/LocaleUtils', () => ({
    localeString: (s: string) => s
}));
jest.mock('../../utils/ThemeUtils', () => ({ themeColor: () => '#000000' }));
jest.mock('../../utils/FontUtils', () => ({ font: () => 'Roboto-Regular' }));
jest.mock('../../utils/UnitsUtils', () => ({
    numberWithCommas: (n: number) => String(n)
}));
jest.mock('../../components/Screen', () => 'Screen');
jest.mock('../../components/Header', () => 'Header');
jest.mock('../../components/Accordion', () => 'Accordion');
jest.mock('../../components/HopPicker', () => 'HopPicker');
jest.mock('../../components/TextInput', () => 'TextInput');
jest.mock('../../components/Text', () => {
    const { Text } = require('react-native');
    return (props: any) => <Text {...props} />;
});
jest.mock('../../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../../components/Channels/ChannelItem', () => ({
    ChannelItem: 'ChannelItem'
}));
jest.mock('../../assets/images/SVG/Sync.svg', () => 'SyncIcon');
jest.mock('../../assets/images/SVG/Close.svg', () => 'CloseIcon');
jest.mock('../../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return (props: any) => (
        <Pressable onPress={props.onPress} disabled={props.disabled}>
            <Text>{props.title}</Text>
        </Pressable>
    );
});

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';

import Rebalance from './Rebalance';
import BackendUtils from '../../utils/BackendUtils';
import { REBALANCE_CONSTANTS } from '../../utils/RebalanceUtils';

const createInvoice = BackendUtils.createInvoice as jest.Mock;
const payLightningInvoice = BackendUtils.payLightningInvoice as jest.Mock;

const flushMicrotasks = async () => {
    await act(async () => {
        for (let i = 0; i < 6; i++) {
            await Promise.resolve();
        }
    });
};

const makeChannel = (id: string, pubkeyByte: string) =>
    ({
        channelId: id,
        short_channel_id: `800000x${id}x0`,
        remotePubkey: '02' + pubkeyByte.repeat(32),
        displayName: `Peer ${id}`,
        isActive: true,
        pendingOpen: false,
        pendingClose: false,
        closing: false,
        localBalance: '500000',
        remoteBalance: '300000',
        sendingCapacity: '400000',
        receivingCapacity: '250000',
        localReserveBalance: '10000',
        remoteReserveBalance: '10000',
        isBelowReserve: false
    } as any);

const makeNavigation = () => ({
    navigate: jest.fn(),
    setParams: jest.fn(),
    addListener: jest.fn(() => jest.fn())
});

const renderRebalance = ({
    transactionsStore,
    navigation,
    restoreRebalanceState
}: {
    transactionsStore: any;
    navigation: any;
    restoreRebalanceState?: any;
}) => {
    const src = makeChannel('1', 'aa');
    const dst = makeChannel('2', 'bb');
    return render(
        <Rebalance
            {...({
                navigation,
                route: {
                    params: restoreRebalanceState
                        ? {
                              restoreRebalanceState: {
                                  selectedSourceChannel: src,
                                  selectedDestinationChannel: dst,
                                  rebalanceAmount: 50000,
                                  ...restoreRebalanceState
                              }
                          }
                        : {}
                },
                ChannelsStore: {
                    channels: [src, dst],
                    getChannels: jest.fn()
                },
                TransactionsStore: transactionsStore,
                SettingsStore: { implementation: 'lnd' },
                UnitsStore: {},
                NodeInfoStore: {
                    nodeInfo: { identity_pubkey: '02' + 'cc'.repeat(32) }
                }
            } as any)}
        />
    );
};

describe('Rebalance unmount lifecycle', () => {
    beforeEach(() => {
        jest.useFakeTimers();
        createInvoice.mockReset();
        payLightningInvoice.mockReset();
    });

    afterEach(() => {
        jest.useRealTimers();
    });

    it('navigates with fallback result after delay while still mounted', async () => {
        createInvoice.mockResolvedValue({
            payment_request: 'lnbc500u1test',
            payment_hash: 'hash0'
        });
        payLightningInvoice.mockResolvedValue({});

        const transactionsStore = {
            loading: false,
            payment_error: null,
            payment_preimage: 'aabbcc'
        };
        const navigation = makeNavigation();

        await renderRebalance({
            transactionsStore,
            navigation,
            restoreRebalanceState: {}
        });

        await fireEvent.press(
            screen.getByText('views.Rebalance.executeRebalance')
        );
        await flushMicrotasks();

        expect(transactionsStore.loading).toBe(true);
        navigation.navigate.mockClear();

        await act(async () => {
            jest.advanceTimersByTime(REBALANCE_CONSTANTS.PAYMENT_CHECK_DELAY);
        });

        expect(transactionsStore.loading).toBe(false);
        expect(navigation.navigate).toHaveBeenCalledWith(
            'RebalancingChannels',
            expect.objectContaining({
                rebalanceData: expect.objectContaining({
                    success: true,
                    paymentPreimage: 'aabbcc'
                })
            })
        );
    });

    it('clears fallback timer and resets loading when unmounted before timer fires', async () => {
        createInvoice.mockResolvedValue({
            payment_request: 'lnbc500u1test',
            payment_hash: 'hash1'
        });
        payLightningInvoice.mockResolvedValue({});

        const transactionsStore = {
            loading: false,
            payment_error: null,
            payment_preimage: null
        };
        const navigation = makeNavigation();

        const { unmount } = await renderRebalance({
            transactionsStore,
            navigation,
            restoreRebalanceState: {}
        });

        await fireEvent.press(
            screen.getByText('views.Rebalance.executeRebalance')
        );
        await flushMicrotasks();

        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(transactionsStore.loading).toBe(true);

        navigation.navigate.mockClear();

        await unmount();

        expect(transactionsStore.loading).toBe(false);

        await act(async () => {
            jest.advanceTimersByTime(
                REBALANCE_CONSTANTS.PAYMENT_CHECK_DELAY + 100
            );
        });

        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('does not arm fallback timer or navigate when payment finishes after unmount', async () => {
        let resolvePayment: (value: any) => void = () => undefined;
        createInvoice.mockResolvedValue({
            payment_request: 'lnbc500u1test',
            payment_hash: 'hash2'
        });
        payLightningInvoice.mockReturnValue(
            new Promise((resolve) => {
                resolvePayment = resolve;
            })
        );

        const transactionsStore = {
            loading: false,
            payment_error: null,
            payment_preimage: null
        };
        const navigation = makeNavigation();

        const { unmount } = await renderRebalance({
            transactionsStore,
            navigation,
            restoreRebalanceState: {}
        });

        await fireEvent.press(
            screen.getByText('views.Rebalance.executeRebalance')
        );
        await flushMicrotasks();

        expect(payLightningInvoice).toHaveBeenCalledTimes(1);
        expect(transactionsStore.loading).toBe(true);

        navigation.navigate.mockClear();

        await unmount();

        resolvePayment({});
        await flushMicrotasks();

        expect(transactionsStore.loading).toBe(false);

        await act(async () => {
            jest.advanceTimersByTime(
                REBALANCE_CONSTANTS.PAYMENT_CHECK_DELAY + 100
            );
        });

        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('resets loading and skips navigation when direct payment settles after unmount', async () => {
        let resolvePayment: (value: any) => void = () => undefined;
        createInvoice.mockResolvedValue({
            payment_request: 'lnbc500u1test',
            payment_hash: 'hash3'
        });
        payLightningInvoice.mockReturnValue(
            new Promise((resolve) => {
                resolvePayment = resolve;
            })
        );

        const transactionsStore = {
            loading: false,
            payment_preimage: null,
            payment_hash: null,
            payment_route: null,
            status: null
        };
        const navigation = makeNavigation();

        const { unmount } = await renderRebalance({
            transactionsStore,
            navigation,
            restoreRebalanceState: {}
        });

        await fireEvent.press(
            screen.getByText('views.Rebalance.executeRebalance')
        );
        await flushMicrotasks();

        navigation.navigate.mockClear();

        await unmount();

        resolvePayment({
            result: {
                status: 'SUCCEEDED',
                payment_preimage: 'deadbeef',
                payment_hash: 'hash3'
            }
        });
        await flushMicrotasks();

        expect(transactionsStore.loading).toBe(false);
        expect(navigation.navigate).not.toHaveBeenCalled();
    });

    it('does not reset unrelated TransactionsStore.loading when unmounted without a timer', async () => {
        const transactionsStore = { loading: true };
        const navigation = makeNavigation();

        const { unmount } = await renderRebalance({
            transactionsStore,
            navigation
        });

        await unmount();

        expect(transactionsStore.loading).toBe(true);
    });
});
