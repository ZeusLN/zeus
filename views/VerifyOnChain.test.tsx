jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
jest.mock('../stores/Stores', () => ({
    settingsStore: {
        settings: {
            privacy: {
                lurkerMode: false
            }
        }
    }
}));
jest.mock('react-native-blob-util', () => ({}));
jest.mock('react-native-randombytes', () => ({
    randomBytes: (n: number) => jest.requireActual('crypto').randomBytes(n)
}));
jest.mock('../utils/BackendUtils', () => ({
    __esModule: true,
    default: {
        isLNDBased: () => false,
        supportsOnchainSendMax: () => true,
        supportsOnchainFeeEstimation: jest.fn(() => false),
        estimateOnchainFee: jest.fn(),
        sendCoins: jest.fn()
    }
}));
jest.mock('../utils/LocaleUtils', () => ({ localeString: (s: string) => s }));
jest.mock('../utils/ThemeUtils', () => ({ themeColor: () => '#000000' }));
jest.mock('../utils/UrlUtils', () => ({ __esModule: true, default: {} }));
jest.mock('../utils/GraphSyncUtils', () => ({
    checkGraphSyncBeforePayment: () => true
}));
jest.mock('../assets/images/SVG/QR.svg', () => 'QR');
jest.mock('../components/Screen', () => 'Screen');
jest.mock('../components/Header', () => 'Header');
jest.mock('../components/KeyValue', () => {
    const { View, Text } = require('react-native');
    return ({ keyValue, value }: any) => (
        <View testID={`kv-${keyValue}`}>
            <Text>{keyValue}</Text>
            {typeof value === 'object' ? value : <Text>{String(value)}</Text>}
        </View>
    );
});
jest.mock('../components/Amount', () => {
    const { Text } = require('react-native');
    const PrivacyUtils = require('../utils/PrivacyUtils').default;
    return ({ sats, sensitive, fixedUnits }: any) => {
        const display = sensitive
            ? PrivacyUtils.sensitiveValue({
                  input: String(sats),
                  fixedLength: 4,
                  numberSet: true
              })
            : sats;
        return <Text>{`${display} ${fixedUnits || 'sats'}`}</Text>;
    };
});
jest.mock('../components/LoadingIndicator', () => {
    const { Text } = require('react-native');
    return () => <Text>LoadingIndicator</Text>;
});
jest.mock('../components/Text', () => 'Text');
// keeps the props so a test can fire onSwipeSuccess on a disabled swipe,
// as a swipe finishing in the same frame the guard was taken would
const mockSwipeProps: { current: any } = { current: null };
jest.mock('../components/SwipeButton', () => (props: any) => {
    mockSwipeProps.current = props;
    return null;
});
jest.mock('../components/OnchainSendInFlightNotice', () => {
    const { Text } = require('react-native');
    return ({ TransactionsStore }: any) =>
        TransactionsStore.onchainSendInFlight ? (
            <Text>OnchainSendInFlightNotice</Text>
        ) : null;
});
jest.mock('../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});

import * as React from 'react';
import {
    act,
    fireEvent,
    render,
    screen,
    within
} from '@testing-library/react-native';

import VerifyOnChain from './VerifyOnChain';
import TransactionsStore from '../stores/TransactionsStore';
import { settingsStore } from '../stores/Stores';
import BackendUtils from '../utils/BackendUtils';
import PrivacyUtils from '../utils/PrivacyUtils';

const sendCoins = BackendUtils.sendCoins as jest.Mock;
const supportsOnchainFeeEstimation =
    BackendUtils.supportsOnchainFeeEstimation as jest.Mock;
const estimateOnchainFee = BackendUtils.estimateOnchainFee as jest.Mock;

const newStore = () =>
    new TransactionsStore(
        { implementation: 'lnd', settings: {} } as any,
        { nodeInfo: { currentBlockHeight: 800000 } } as any,
        { resetOpenChannel: jest.fn() } as any,
        { getCombinedBalance: jest.fn() } as any,
        {} as any
    );

const focusListeners: Array<() => void> = [];
const navigation = {
    navigate: jest.fn(),
    addListener: jest.fn((event: string, listener: () => void) => {
        if (event === 'focus') focusListeners.push(listener);
        return jest.fn();
    })
};
const focus = () => focusListeners.forEach((listener) => listener());

const renderConfirm = (
    store: TransactionsStore,
    amount = 5000,
    paramsOverrides: Record<string, any> = {},
    unitsStore: { units: string; changeUnits: jest.Mock } = {
        units: 'sats',
        changeUnits: jest.fn()
    }
) =>
    render(
        <VerifyOnChain
            {...({
                navigation,
                route: {
                    params: {
                        destination: 'bc1qrecipient',
                        amount: String(amount),
                        satAmount: amount,
                        fee: '2',
                        utxos: [],
                        account: 'default',
                        additionalOutputs: [],
                        fundMax: false,
                        ...paramsOverrides
                    }
                },
                TransactionsStore: store,
                SettingsStore: {
                    implementation: 'lnd',
                    getSettings: async () => ({
                        payments: { slideToPayThreshold: 10000 }
                    })
                },
                UnitsStore: unitsStore
            } as any)}
        />
    );

describe('VerifyOnChain', () => {
    beforeEach(() => {
        sendCoins.mockReset();
        supportsOnchainFeeEstimation.mockReset();
        supportsOnchainFeeEstimation.mockReturnValue(false);
        estimateOnchainFee.mockReset();
        navigation.navigate.mockReset();
        focusListeners.length = 0;
        mockSwipeProps.current = null;
        (settingsStore as any).settings.privacy.lurkerMode = false;
        (PrivacyUtils as any).memoizedValues.clear();
    });

    it('sends once when the first send answers before the second press', async () => {
        // a local node can answer before SendingOnChain covers the screen
        sendCoins.mockResolvedValue({ txid: 'txid1' });
        const store = newStore();
        await renderConfirm(store);

        const button = screen.getByText('views.Send.sendCoins');
        await fireEvent.press(button);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(store.onchainSendInFlight).toBe(false);
        await fireEvent.press(button);

        expect(sendCoins).toHaveBeenCalledTimes(1);
    });

    it('sends again after coming back to the screen (Try Again)', async () => {
        sendCoins.mockRejectedValueOnce(new Error('insufficient funds'));
        sendCoins.mockResolvedValueOnce({ txid: 'txid2' });
        const store = newStore();
        await renderConfirm(store);

        const button = screen.getByText('views.Send.sendCoins');
        await fireEvent.press(button);
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(store.error).toBe(true);

        focus();
        await fireEvent.press(button);

        expect(sendCoins).toHaveBeenCalledTimes(2);
    });

    it('sends once when Send Coins is pressed twice', async () => {
        sendCoins.mockReturnValue(new Promise(() => undefined));
        const store = newStore();
        await renderConfirm(store);

        const button = screen.getByText('views.Send.sendCoins');
        await fireEvent.press(button);
        await fireEvent.press(button);

        expect(sendCoins).toHaveBeenCalledTimes(1);
    });

    it('disables Send Coins while a send is in flight', async () => {
        const store = newStore();
        store.onchainSendInFlight = true;
        await renderConfirm(store);

        expect(
            screen.getByRole('button', { name: 'views.Send.sendCoins' })
        ).toBeDisabled();
    });

    it('explains why Send Coins is disabled while a send is in flight', async () => {
        const store = newStore();
        store.onchainSendInFlight = true;
        await renderConfirm(store);

        expect(screen.getByText('OnchainSendInFlightNotice')).toBeTruthy();
    });

    describe('slide to pay', () => {
        // at or above slideToPayThreshold (10000 here)
        const swipeAmount = 20000;
        const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

        it('disables the swipe while a send is in flight', async () => {
            const store = newStore();
            store.onchainSendInFlight = true;
            await renderConfirm(store, swipeAmount);
            await flush();

            expect(mockSwipeProps.current.disabled).toBe(true);
        });

        it('sends once when the swipe fires twice', async () => {
            sendCoins.mockReturnValue(new Promise(() => undefined));
            const store = newStore();
            await renderConfirm(store, swipeAmount);
            await flush();

            mockSwipeProps.current.onSwipeSuccess();
            mockSwipeProps.current.onSwipeSuccess();

            expect(sendCoins).toHaveBeenCalledTimes(1);
            expect(navigation.navigate).toHaveBeenCalledTimes(1);
        });

        // Android back leaves SendingOnChain while a send is loading. A new
        // send started then would be refused by the store, and SendingOnChain
        // would show the earlier send's success and txid as this one's
        it('stays on the screen while an earlier send is in flight', async () => {
            let resolveEarlier: (value: any) => void = () => undefined;
            sendCoins.mockReturnValueOnce(
                new Promise((resolve) => (resolveEarlier = resolve))
            );
            const store = newStore();
            store.sendCoins({
                addr: 'bc1qearlier',
                amount: '5000',
                sat_per_vbyte: '2',
                account: 'default'
            } as any);
            await renderConfirm(store, swipeAmount);
            await flush();

            mockSwipeProps.current.onSwipeSuccess();

            expect(sendCoins).toHaveBeenCalledTimes(1);
            expect(navigation.navigate).not.toHaveBeenCalled();

            // the earlier send settles and the screen can send
            resolveEarlier({ txid: 'txid-earlier' });
            await flush();
            sendCoins.mockReturnValueOnce(new Promise(() => undefined));
            mockSwipeProps.current.onSwipeSuccess();

            expect(sendCoins).toHaveBeenCalledTimes(2);
            expect(sendCoins.mock.calls[1][0].addr).toBe('bc1qrecipient');
            expect(navigation.navigate).toHaveBeenCalledWith('SendingOnChain');
        });
    });

    describe('fee estimate', () => {
        const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

        beforeEach(() => {
            supportsOnchainFeeEstimation.mockReturnValue(true);
        });

        it('rescales the node estimate to the selected fee rate and shows rows only after a valid response', async () => {
            let resolveEstimate: (value: any) => void = () => undefined;
            estimateOnchainFee.mockReturnValueOnce(
                new Promise((resolve) => (resolveEstimate = resolve))
            );
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '3' });
            await flush();

            expect(estimateOnchainFee).toHaveBeenCalledWith({
                addr_to_amount: { bc1qrecipient: '5000' },
                target_conf: 6,
                spend_unconfirmed: true
            });
            expect(screen.getByText('LoadingIndicator')).toBeTruthy();
            expect(
                screen.queryByTestId('kv-views.PaymentRequest.feeEstimate')
            ).toBeNull();
            expect(screen.queryByTestId('kv-general.totalAmount')).toBeNull();

            // (281 / 2) * 3 = 421.5 -> ceil = 422
            await act(async () => {
                resolveEstimate({ fee_sat: '281', sat_per_vbyte: '2' });
                await flush();
            });

            expect(screen.queryByText('LoadingIndicator')).toBeNull();
            expect(
                within(
                    screen.getByTestId('kv-views.PaymentRequest.feeEstimate')
                ).getByText('422 sats')
            ).toBeTruthy();
            expect(
                within(screen.getByTestId('kv-general.totalAmount')).getByText(
                    '5422 sats'
                )
            ).toBeTruthy();
        });

        it('aggregates repeated destination addresses before requesting an estimate', async () => {
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '400',
                sat_per_vbyte: '4'
            });
            const store = newStore();
            await renderConfirm(store, 5000, {
                fee: '2',
                additionalOutputs: [
                    { address: 'bc1qrecipient', satAmount: 2500 },
                    { address: 'bc1qother', satAmount: 1500 },
                    { address: 'bc1qother', amount: '500' }
                ]
            });
            await flush();

            expect(estimateOnchainFee).toHaveBeenCalledWith({
                addr_to_amount: {
                    bc1qrecipient: '7500',
                    bc1qother: '2000'
                },
                target_conf: 6,
                spend_unconfirmed: true
            });
            // (400 / 4) * 2 = 200; total = 9500 + 200 = 9700
            expect(
                within(
                    screen.getByTestId('kv-views.PaymentRequest.feeEstimate')
                ).getByText('200 sats')
            ).toBeTruthy();
            expect(
                within(screen.getByTestId('kv-general.totalAmount')).getByText(
                    '9700 sats'
                )
            ).toBeTruthy();
        });

        it('skips estimation for Send Max', async () => {
            const store = newStore();
            await renderConfirm(store, 5000, { fundMax: true });
            await flush();

            expect(estimateOnchainFee).not.toHaveBeenCalled();
            expect(
                screen.queryByTestId('kv-views.PaymentRequest.feeEstimate')
            ).toBeNull();
            expect(screen.queryByTestId('kv-general.totalAmount')).toBeNull();
        });

        it('skips estimation for manually selected UTXOs', async () => {
            const store = newStore();
            await renderConfirm(store, 5000, { utxos: ['txid1:0'] });
            await flush();

            expect(estimateOnchainFee).not.toHaveBeenCalled();
            expect(
                screen.queryByTestId('kv-views.PaymentRequest.feeEstimate')
            ).toBeNull();
            expect(screen.queryByTestId('kv-general.totalAmount')).toBeNull();
        });

        it('skips estimation for non-default accounts', async () => {
            const store = newStore();
            await renderConfirm(store, 5000, { account: 'savings' });
            await flush();

            expect(estimateOnchainFee).not.toHaveBeenCalled();
            expect(
                screen.queryByTestId('kv-views.PaymentRequest.feeEstimate')
            ).toBeNull();
            expect(screen.queryByTestId('kv-general.totalAmount')).toBeNull();
        });

        it('hides fee estimate and total amount when the request fails', async () => {
            estimateOnchainFee.mockRejectedValueOnce(
                new Error('insufficient funds')
            );
            const store = newStore();
            await renderConfirm(store, 5000);
            await flush();

            expect(estimateOnchainFee).toHaveBeenCalledTimes(1);
            expect(screen.queryByText('LoadingIndicator')).toBeNull();
            expect(
                screen.queryByTestId('kv-views.PaymentRequest.feeEstimate')
            ).toBeNull();
            expect(screen.queryByTestId('kv-general.totalAmount')).toBeNull();
        });

        it('hides fee estimate and total amount when the node returns a zero fee rate', async () => {
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '280',
                sat_per_vbyte: '0'
            });
            const store = newStore();
            await renderConfirm(store, 5000);
            await flush();

            expect(estimateOnchainFee).toHaveBeenCalledTimes(1);
            expect(screen.queryByText('LoadingIndicator')).toBeNull();
            expect(
                screen.queryByTestId('kv-views.PaymentRequest.feeEstimate')
            ).toBeNull();
            expect(screen.queryByTestId('kv-general.totalAmount')).toBeNull();
        });

        it('masks fee estimate and total amount when lurker mode is enabled', async () => {
            (settingsStore as any).settings.privacy.lurkerMode = true;
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '281',
                sat_per_vbyte: '2'
            });
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '3' });
            await flush();

            const maskedFee = PrivacyUtils.sensitiveValue({
                input: '422',
                fixedLength: 4,
                numberSet: true
            });
            const maskedTotal = PrivacyUtils.sensitiveValue({
                input: '5422',
                fixedLength: 4,
                numberSet: true
            });

            const feeRow = screen.getByTestId(
                'kv-views.PaymentRequest.feeEstimate'
            );
            const totalRow = screen.getByTestId('kv-general.totalAmount');

            expect(within(feeRow).queryByText('422 sats')).toBeNull();
            expect(within(feeRow).getByText(`${maskedFee} sats`)).toBeTruthy();
            expect(within(totalRow).queryByText('5422 sats')).toBeNull();
            expect(
                within(totalRow).getByText(`${maskedTotal} sats`)
            ).toBeTruthy();
        });

        it('shows unmasked fee estimate and total amount when lurker mode is disabled', async () => {
            (settingsStore as any).settings.privacy.lurkerMode = false;
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '281',
                sat_per_vbyte: '2'
            });
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '3' });
            await flush();

            expect(
                within(
                    screen.getByTestId('kv-views.PaymentRequest.feeEstimate')
                ).getByText('422 sats')
            ).toBeTruthy();
            expect(
                within(screen.getByTestId('kv-general.totalAmount')).getByText(
                    '5422 sats'
                )
            ).toBeTruthy();
        });

        it.each(['1.5', '2.0', '0.5'])(
            'skips estimation for unsupported non-whole or sub-1 fee rate %p',
            async (fee) => {
                const store = newStore();
                await renderConfirm(store, 5000, { fee });
                await flush();

                expect(estimateOnchainFee).not.toHaveBeenCalled();
                expect(
                    screen.queryByTestId('kv-views.PaymentRequest.feeEstimate')
                ).toBeNull();
                expect(
                    screen.queryByTestId('kv-general.totalAmount')
                ).toBeNull();
            }
        );

        it('toggles fee estimate and total amount locally on first tap when global units are fiat', async () => {
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '281',
                sat_per_vbyte: '2'
            });
            const unitsStore = { units: 'fiat', changeUnits: jest.fn() };
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '3' }, unitsStore);
            await flush();

            const feeRow = screen.getByTestId(
                'kv-views.PaymentRequest.feeEstimate'
            );
            const totalRow = screen.getByTestId('kv-general.totalAmount');

            expect(within(feeRow).getByText('422 sats')).toBeTruthy();
            expect(within(totalRow).getByText('5422 sats')).toBeTruthy();

            await fireEvent.press(totalRow);

            expect(unitsStore.changeUnits).not.toHaveBeenCalled();
            expect(unitsStore.units).toBe('fiat');
            expect(within(feeRow).getByText('422 BTC')).toBeTruthy();
            expect(within(totalRow).getByText('5422 BTC')).toBeTruthy();

            await fireEvent.press(feeRow);

            expect(unitsStore.changeUnits).not.toHaveBeenCalled();
            expect(unitsStore.units).toBe('fiat');
            expect(within(feeRow).getByText('422 sats')).toBeTruthy();
            expect(within(totalRow).getByText('5422 sats')).toBeTruthy();
        });

        it('preserves exact estimate without floating-point overshoot when selected rate matches node rate', async () => {
            // (984 / 7) * 7 = 984.0000000000001 -> Math.ceil would overshoot to 985
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '984',
                sat_per_vbyte: '7'
            });
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '7' });
            await flush();

            expect(
                within(
                    screen.getByTestId('kv-views.PaymentRequest.feeEstimate')
                ).getByText('984 sats')
            ).toBeTruthy();
            expect(
                within(screen.getByTestId('kv-general.totalAmount')).getByText(
                    '5984 sats'
                )
            ).toBeTruthy();
        });

        it('uses exact sat_per_kw when LND truncates a fractional node fee rate', async () => {
            // 1.9 sat/vB = 475 sat/kw, which LND floors to sat_per_vbyte = 1.
            // 141 vB at 1.9 sat/vB -> fee_sat = 267; at 3 sat/vB, dividing by
            // truncated 1 gives 801, while dividing by 475 sat/kw gives 422.
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '267',
                sat_per_vbyte: '1',
                sat_per_kw: '475'
            });
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '3' });
            await flush();

            expect(
                within(
                    screen.getByTestId('kv-views.PaymentRequest.feeEstimate')
                ).getByText('422 sats')
            ).toBeTruthy();
            expect(
                within(screen.getByTestId('kv-general.totalAmount')).getByText(
                    '5422 sats'
                )
            ).toBeTruthy();
        });

        it('uses sat_per_kw when a sub-1 sat/vB node rate floors sat_per_vbyte to 0', async () => {
            // 0.5 sat/vB = 125 sat/kw, which LND floors to sat_per_vbyte = 0
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '71',
                sat_per_vbyte: '0',
                sat_per_kw: '125'
            });
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '3' });
            await flush();

            // Math.ceil((71 * 3 * 1000) / (125 * 4)) = Math.ceil(426) = 426
            expect(
                within(
                    screen.getByTestId('kv-views.PaymentRequest.feeEstimate')
                ).getByText('426 sats')
            ).toBeTruthy();
        });

        it('falls back to sat_per_vbyte when sat_per_kw disagrees with sat_per_vbyte', async () => {
            // 1000 sat/kw = 4 sat/vB != sat_per_vbyte (2) -> estimator ticked between calls
            estimateOnchainFee.mockResolvedValueOnce({
                fee_sat: '280',
                sat_per_vbyte: '2',
                sat_per_kw: '1000'
            });
            const store = newStore();
            await renderConfirm(store, 5000, { fee: '3' });
            await flush();

            expect(
                within(
                    screen.getByTestId('kv-views.PaymentRequest.feeEstimate')
                ).getByText('420 sats')
            ).toBeTruthy();
        });
    });
});
