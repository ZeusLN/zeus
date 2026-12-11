jest.mock('mobx-react', () => ({
    inject: () => (component: any) => component,
    observer: (component: any) => component
}));
// the pay screens render PaymentInFlightNotice, which reads screen focus
jest.mock('@react-navigation/native', () => ({ useIsFocused: () => true }));
jest.mock('../stores/Stores');
jest.mock('../utils/LocaleUtils');
jest.mock('react-native-blob-util', () => ({}));
jest.mock('../utils/BackendUtils', () => ({
    supportsLightningSends: () => true,
    supportsMPP: () => false,
    supportsAMP: () => false,
    supportsCustomFeeLimit: () => true,
    supportsHopPicking: () => false
}));
jest.mock('../utils/DonationUtils', () => ({
    calculateDonationAmount: (amount: number, percentage: number) =>
        (amount * percentage) / 100,
    findDonationPercentageIndex: (percentage: number, options: number[]) =>
        options.indexOf(percentage)
}));
jest.mock('../utils/LinkingUtils', () => ({}));
jest.mock('../utils/GraphSyncUtils', () => ({
    clearPendingPaymentData: jest.fn(() => Promise.resolve())
}));
jest.mock('../components/AmountInput', () => {
    const { View } = require('react-native');
    // exposes onAmountChange so tests can enter an amount
    return (props: any) => <View testID="AmountInput" {...props} />;
});
jest.mock('../components/Amount', () => 'Amount');
jest.mock('../components/Button', () => {
    const { Pressable, Text } = require('react-native');
    return ({ title, onPress, disabled }: any) => (
        <Pressable role="button" onPress={onPress} disabled={disabled}>
            <Text>{title}</Text>
        </Pressable>
    );
});
jest.mock('../components/SwipeButton', () => 'SwipeButton');
jest.mock('../components/Conversion', () => 'Conversion');
jest.mock('../components/Accordion', () => 'Accordion');
jest.mock('../components/Header', () => 'Header');
jest.mock('../components/HopPicker', () => 'HopPicker');
jest.mock('../components/KeyValue', () => 'KeyValue');
jest.mock('../components/LoadingIndicator', () => 'LoadingIndicator');
jest.mock('../components/Screen', () => {
    const { View } = require('react-native');
    return ({ children }: any) => <View>{children}</View>;
});
jest.mock('../components/Switch', () => 'Switch');
jest.mock('../components/Text', () => {
    const { Text } = require('react-native');
    return ({ children }: any) => <Text>{children}</Text>;
});
jest.mock('../components/TextInput', () => 'TextInput');
jest.mock('../components/layout/Row', () => ({ Row: 'Row' }));
jest.mock('../components/SuccessErrorMessage', () => ({
    ErrorMessage: 'ErrorMessage',
    WarningMessage: 'WarningMessage'
}));
jest.mock('@rneui/themed', () => ({ ButtonGroup: 'ButtonGroup' }));
jest.mock('../utils/SleepUtils', () => ({
    // yield to the macrotask queue so the polling loop can't starve the test
    sleep: jest.fn(() => new Promise((resolve) => setImmediate(resolve)))
}));

import * as React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { PaymentRequestView } from './PaymentRequest';

// PaymentRequest with the real FeeLimit. FeeLimit reads the fee mode once,
// when it mounts, so the invoice (and FeeLimit with it) must only render
// once the mode derived from the invoice amount is in state. These tests
// pin that order through to the fee limit that is sent.

const PAY = 'views.PaymentRequest.payInvoice';

const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((res) => (resolve = res));
    return { promise, resolve };
};

const flush = async (times = 3) => {
    for (let i = 0; i < times; i++) {
        await act(async () => {
            await new Promise((resolve) => setImmediate(resolve));
        });
    }
};

type Order = 'together' | 'settings last' | 'decode last';

// pays an invoice for `amount` sats with a 20 sat / 0.5% default fee limit
// on CLNRest and returns what was sent
const pay = async (amount: number, order: Order = 'together') => {
    const settingsLoaded = deferred();
    const decoded = deferred();
    if (order === 'together') {
        settingsLoaded.resolve();
        decoded.resolve();
    }
    const sendPayment = jest.fn();
    const props: any = {
        navigation: {
            addListener: jest.fn(() => jest.fn()),
            navigate: jest.fn()
        },
        route: { params: { paymentRequest: 'lnbc1example' } },
        BalanceStore: {
            lightningBalance: 50000,
            getLightningBalance: jest.fn()
        },
        SettingsStore: {
            implementation: 'cln-rest',
            settings: { payments: {} },
            getSettings: jest.fn(async () => {
                await settingsLoaded.promise;
                return {
                    payments: {
                        defaultFeeFixed: '20',
                        defaultFeePercentage: '0.5'
                    }
                };
            })
        },
        InvoicesStore: {
            getPayReq: jest.fn(async (paymentRequest: string) => {
                await decoded.promise;
                return {
                    getRequestAmount: amount,
                    determineFormattedOriginalTimeUntilExpiry: jest.fn(),
                    isExpiredNow: () => false,
                    formattedOriginalTimeUntilExpiry: '1 hour',
                    payment_hash: 'ab'.repeat(32),
                    destination: '02' + 'cd'.repeat(32),
                    paymentRequest
                };
            }),
            getRouteEstimate: jest.fn(async () => ({
                feeEstimate: null,
                successProbability: null
            }))
        },
        NodeInfoStore: { nodeInfo: {}, isLightningReadyToSend: jest.fn() },
        TransactionsStore: { paymentInFlight: false, sendPayment },
        LnurlPayStore: {},
        UnitsStore: {},
        ChannelsStore: {}
    };

    await render(<PaymentRequestView {...props} />);
    await flush();
    if (order === 'settings last') {
        await act(async () => decoded.resolve());
        await flush();
        await act(async () => settingsLoaded.resolve());
    } else if (order === 'decode last') {
        await act(async () => settingsLoaded.resolve());
        await flush();
        await act(async () => decoded.resolve());
    }
    await flush(5);

    await fireEvent.press(screen.getByRole('button', { name: PAY }));
    expect(sendPayment).toHaveBeenCalledTimes(1);
    return sendPayment.mock.calls[0][0];
};

describe('PaymentRequest fee limit mode with FeeLimit', () => {
    it.each<Order>(['together', 'settings last', 'decode last'])(
        'sends the percent limit for an invoice over 1000 sats (%s)',
        async (order) => {
            // 0.5% of 100,000 sats, not the 20 sat fixed limit
            expect(await pay(100_000, order)).toMatchObject({
                fee_limit_sat: '500',
                max_fee_percent: '0.5'
            });
        }
    );

    it('sends the fixed limit for an invoice of 1000 sats', async () => {
        const sent = await pay(1000);
        expect(sent).toMatchObject({ fee_limit_sat: '20' });
        expect(sent.max_fee_percent).toBeUndefined();
    });
});
